#!/usr/bin/env bash
# Starts the testbed, pushes the sample repositories to Gitea and runs the first builds.
#   ./up.sh jenkins
# Then: stagetwo fetch http://localhost:18080 --user admin, with STAGETWO_TOKEN from .jenkins-token
set -euo pipefail
cd "$(dirname "$0")"

server=${1:-jenkins}
case $server in jenkins) ;; *) echo "usage: ./up.sh jenkins" >&2; exit 2 ;; esac

GITEA_PASSWORD=${GITEA_PASSWORD:-stagetwo}
JENKINS_ADMIN_PASSWORD=${JENKINS_ADMIN_PASSWORD:-stagetwo}
compose() { docker compose --profile "$server" "$@"; }

wait_for() { # what, command...
  local what=$1; shift
  for _ in $(seq 120); do "$@" >/dev/null 2>&1 && return 0; sleep 5; done
  echo "$what did not come up in 10 minutes" >&2; exit 1
}

echo "Starting Gitea and SQL Server"
compose up -d --wait gitea mssql
docker compose exec -T -u git gitea gitea admin user create --admin --username stagetwo --password "$GITEA_PASSWORD" \
  --email stagetwo@example.com --must-change-password=false >/dev/null 2>&1 || true

echo "Pushing the sample repositories"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for repo in repos/*/; do
  name=$(basename "$repo")
  cp -r "$repo" "$tmp/$name"
  (
    cd "$tmp/$name"
    git init -q -b main
    git add -A
    git -c user.name=Testbed -c user.email=testbed@example.com commit -qm "$name"
    if [ "$name" = hello-api ]; then # a second branch for the multibranch job
      git checkout -qb feature/shout
      sed -i 's/Hello, /HELLO, /' src/HelloApi/Greeter.cs
      git -c user.name=Testbed -c user.email=testbed@example.com commit -qam "Shout"
      git checkout -q main
    fi
    git push -q --force --all "http://stagetwo:$GITEA_PASSWORD@localhost:3000/stagetwo/$name.git"
  )
  echo "  $name"
done

echo "Starting Jenkins (the first time builds the images, a few minutes)"
compose up -d --build jenkins jenkins-agent
api="http://localhost:18080"
auth=(-u "admin:$JENKINS_ADMIN_PASSWORD")
wait_for Jenkins curl -sf "${auth[@]}" "$api/api/json"
wait_for "The dotnet agent" bash -c "curl -sf -u 'admin:$JENKINS_ADMIN_PASSWORD' '$api/computer/dotnet/api/json?tree=offline' | grep -q '\"offline\":false'"

# An API token, as a user would make one on their profile page.
jar="$tmp/cookies"
crumb=$(curl -sf "${auth[@]}" -c "$jar" "$api/crumbIssuer/api/xml?xpath=concat(//crumbRequestField,%22:%22,//crumb)")
token=$(curl -sf "${auth[@]}" -b "$jar" -H "$crumb" -X POST "$api/me/descriptorByName/jenkins.security.ApiTokenProperty/generateNewToken" \
  --data "newTokenName=stagetwo-$(date +%s)" | sed -n 's/.*"tokenValue":"\([^"]*\)".*/\1/p')
echo "$token" > .jenkins-token

echo "Running the first builds"
for job in apps/job/hello-api orders/job/build legacy/job/nightly-scripted shop/job/shop-db shop/job/reporting-db; do
  # A job with parameters only takes buildWithParameters; a Jenkinsfile adds them on its first run.
  curl -sf -u "admin:$token" -X POST "$api/job/$job/build" -o /dev/null ||
    curl -sf -u "admin:$token" -X POST "$api/job/$job/buildWithParameters" -o /dev/null
done

cat <<EOF

Jenkins:  $api  (admin / $JENKINS_ADMIN_PASSWORD)
Gitea:    http://localhost:3000  (stagetwo / $GITEA_PASSWORD)
SQL:      localhost,14330  (sa)

Fetch the jobs into a StageTwo project:
  STAGETWO_TOKEN=$token stagetwo fetch $api --user admin
EOF
