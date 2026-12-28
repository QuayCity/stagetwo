#!/bin/sh
# Asks Jenkins for this agent's secret, then connects as the stock inbound agent does.
until JENKINS_SECRET=$(curl -sf -u "$JENKINS_USER:$JENKINS_PASSWORD" "$JENKINS_URL/computer/$JENKINS_AGENT_NAME/jenkins-agent.jnlp" | grep -o '<argument>[0-9a-f]\{64\}</argument>' | head -1 | sed 's/<[^>]*>//g') && [ -n "$JENKINS_SECRET" ]; do
  echo "waiting for Jenkins at $JENKINS_URL"
  sleep 5
done
export JENKINS_SECRET
exec /usr/local/bin/jenkins-agent
