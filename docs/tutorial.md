# Tutorial: your first migration

This tutorial takes you through a whole migration, from a Jenkins server to GitHub Actions. You
start a practice Jenkins on your own computer, move its jobs and repositories into a StageTwo
project, write the new workflows, and work through what is left to do by hand.

It takes about an hour. Everything runs on your machine; nothing is pushed anywhere.

You will learn to:

1. read one repository's pipeline and see how far it converts,
2. set up a migration project for several repositories,
3. fetch the jobs that only exist on the Jenkins server,
4. give secrets and runners their names on the new platform,
5. write the new pipeline files without overwriting anything,
6. work through the to-do list, with help for each item.

The output below is what StageTwo really prints for the practice server. Paths are shortened.

## What you need

- **StageTwo.** The `stagetwo` command, [installed](../README.md#quick-start) from the Releases
  page, or run from a clone of this repository with Node.js 24:

  ```sh
  cd packages/stagetwo && npm ci
  alias stagetwo="node $PWD/src/cli/main.ts"
  ```

- **Docker**, with about 3 GB of free memory, for the practice server.
- **git.**

Converting to Azure DevOps or GitLab works the same: pass `--to azure-devops` or `--to gitlab`
where this tutorial says `--to github`.

## 1. Start the practice server

The repository has a testbed: Jenkins, a git server (Gitea) and SQL Server in containers, with C#
projects set up the way teams really have them, legacy jobs included.

```sh
cd testbed
./up.sh jenkins
```

The first start builds the images and takes a few minutes. At the end it prints:

```text
Jenkins:  http://localhost:18080  (admin / stagetwo)
Gitea:    http://localhost:3000  (stagetwo / stagetwo)
SQL:      localhost,14330  (sa)

Fetch the jobs into a StageTwo project:
  STAGETWO_TOKEN=115f…98 stagetwo fetch http://localhost:18080 --user admin
```

Open http://localhost:18080 and look around: the jobs are in the folders `apps`, `orders`, `shop`
and `legacy`, and the first builds have run. [testbed/README.md](../testbed/README.md) says what
each job is.

## 2. One repository

Some pipelines live in their repository, as a `Jenkinsfile`. Clone two of them, next to each other
in a working folder:

```sh
mkdir migration-work && cd migration-work
git clone http://localhost:3000/stagetwo/hello-api.git
git clone http://localhost:3000/stagetwo/shop-db.git
```

`shop-db` is an ASP.NET application with an EF Core database: its pipeline builds, makes a
migrations bundle, migrates SQL Server and deploys. Ask StageTwo what it finds:

```sh
cd shop-db
stagetwo scan
```

```text
Found 1 pipeline

Jenkinsfile   Jenkins (declarative)            4 stages
```

`scan` only finds and counts. `plan` reads the pipeline and says how far it converts, for every
platform StageTwo writes for:

```sh
stagetwo plan
```

```text
Pipeline      GitHub Actions     Azure DevOps Pipelines   GitLab CI/CD
Jenkinsfile   partly converted   partly converted         partly converted

To do by hand: 7
  In the written files
    Jenkinsfile line 10: The option disableConcurrentBuilds() is not carried over.
    Jenkinsfile line 14: A script uses Groovy expressions inside ${…}: fill them in by hand.
    Jenkinsfile line 32: The condition 'expression { params.MIGRATE }' could not be carried over: the steps run as if it were true.
    Jenkinsfile line 43: The condition 'expression { params.ENVIRONMENT == 'test' }' could not be carried over: the steps run as if it were true.
  On the new platform
    Jenkinsfile: Triggers set on the Jenkins job itself (not in the Jenkinsfile) are not in the file: check the job configuration and add them.
    Jenkinsfile: Create the secret SHOP_SQL_PASSWORD: the password of the Jenkins credential 'shop-sql'.
    Jenkinsfile: Create the secret SHOP_SQL_USER: the user name of the Jenkins credential 'shop-sql'.
```

How to read this:

- **converted**: nothing to do by hand in the file. **partly converted**: the file works, but some
  things need a look. **by hand**: StageTwo could not convert a single step.
- **In the written files**: things to fix in the converted file. They have a line number in the
  original, so you can compare.
- **On the new platform**: things to set up there, such as secrets. The file is fine, but it will
  not run until they exist.

`plan` writes nothing. Add `--to github` and you also see what is particular to that platform:

```sh
stagetwo plan --to github
```

```text
  ...
  On the new platform
    ...
    Jenkinsfile line 3: Make a runner available for the Jenkins label 'dotnet'.
```

The Jenkinsfile says `agent { label 'dotnet' }`: it ran on a Jenkins agent with that label. On
GitHub the job asks for a self-hosted runner with the same label, unless you choose another
runner. You will do that in step 5.

You could convert this one repository now with `stagetwo convert --to github`. A real migration
has more than one, so first make a project.

## 3. A migration project

A project is one folder for the whole migration: which repositories, which platform, and the names
you choose there. You commit it, so the team shares it.

```sh
cd ..
stagetwo init shop-migration --to github
cd shop-migration
stagetwo add-repo ../hello-api
stagetwo add-repo ../shop-db
stagetwo repos
```

```text
shop-migration
  hello-api   …/migration-work/hello-api
  shop-db     …/migration-work/shop-db
```

`init` wrote `stagetwo.toml`. Open it: it explains itself in comments. The repositories are
written relative to the project, so the project works on a colleague's computer when they clone
the repositories next to it too.

## 4. Jobs that live on the server

Many Jenkins jobs are not in any repository: freestyle jobs, and pipeline jobs with their script
typed into Jenkins. `fetch` reads them through the Jenkins API.

You need an API token. `up.sh` made one for you, in `testbed/.jenkins-token`. On a real server you
make one on your user page in Jenkins: *your name, Security, API Token, Add new token*.

StageTwo reads the token from the environment, so it stays out of your shell history:

```sh
export STAGETWO_TOKEN=$(cat ../../testbed/.jenkins-token)
stagetwo fetch http://localhost:18080 --user admin
```

```text
  apps/hello-api
  legacy/archive/old-installer
  legacy/billing
  legacy/billing-matrix
  legacy/nightly-scripted
  orders/build
  orders/deploy
  orders/test
  shop/reporting-db
  shop/shop-db
Saved 7 jobs from Jenkins in …/shop-migration/servers/localhost-18080, and added it to the project

These jobs take their Jenkinsfile from a repository: clone it and add it with stagetwo add-repo
  apps/hello-api   http://gitea:3000/stagetwo/hello-api.git (Jenkinsfile)
  shop/shop-db   http://gitea:3000/stagetwo/shop-db.git (Jenkinsfile)

Not converted: StageTwo does not read these kinds of jobs
  legacy/billing-matrix   (matrix-project)

Next: stagetwo plan
```

What happened:

- **7 jobs saved.** Each job's `config.xml` is now a file under `servers/localhost-18080/jobs/`,
  the same layout as `JENKINS_HOME/jobs` on the server. That folder became a repository of the
  project. From now on StageTwo works from these files; it does not need the server again.
- **2 jobs take their Jenkinsfile from a repository.** Those are the two you cloned in step 2, so
  you have them already. (The addresses say `gitea:3000`: that is how Jenkins reaches Gitea inside
  Docker. From your computer it is `localhost:3000`.)
- **1 job skipped.** StageTwo does not convert matrix jobs. Do that one by hand.

`fetch` only reads. It never sees the values of secrets: Jenkins does not give them out.

## 5. Plan the whole project

```sh
stagetwo plan
```

```text
Pipeline                                                                  GitHub Actions     Azure DevOps Pipelines   GitLab CI/CD
hello-api: Jenkinsfile                                                    partly converted   partly converted         partly converted
shop-db: Jenkinsfile                                                      partly converted   partly converted         partly converted
localhost-18080: jobs/legacy/jobs/archive/jobs/old-installer/config.xml   converted          converted                partly converted
localhost-18080: jobs/legacy/jobs/billing/config.xml                      partly converted   partly converted         partly converted
localhost-18080: jobs/legacy/jobs/nightly-scripted/config.xml             by hand            by hand                  by hand
localhost-18080: jobs/orders/jobs/build/config.xml                        partly converted   partly converted         partly converted
localhost-18080: jobs/orders/jobs/deploy/config.xml                       partly converted   partly converted         partly converted
localhost-18080: jobs/orders/jobs/test/config.xml                         partly converted   partly converted         partly converted
localhost-18080: jobs/shop/jobs/reporting-db/config.xml                   partly converted   partly converted         partly converted

To do by hand: 29
  ...
```

Nine pipelines. A few worth a closer look:

- `legacy/nightly-scripted` is **by hand**: a scripted pipeline that does its work through a
  shared library and Groovy code. StageTwo keeps every step in the file, marked, so you can see
  what to write.
- `orders/build`, `orders/test` and `orders/deploy` start each other on Jenkins. They will on
  GitHub too: `orders-test` waits for `orders-build`, and `orders-deploy` for `orders-test`.
  `orders/deploy` also asks for an approval and fetches the files of the last build; StageTwo
  converts both. See [How it works](how-it-works.md#test-results-approvals-files-from-another-pipeline-time-limits).
- `legacy/billing` is a .NET Framework build with the MSBuild plugin, for a Windows machine.

### Give secrets and runners their names

The to-do list asks for runners for the label `dotnet`, and for the secrets `SHOP_SQL_USER` and
`SHOP_SQL_PASSWORD`. StageTwo makes those names from the Jenkins credential `shop-sql`. Your
team may want other names, or GitHub's own runners instead of your own. Say so in
`stagetwo.toml`:

```toml
[secrets]
"shop-sql-user" = "SHOP_DB_USER"
"shop-sql-password" = "SHOP_DB_PASSWORD"

[runners.dotnet]
github = "ubuntu-latest"
```

The keys under `[secrets]` are the credential's id, with `-user` or `-password` for the two halves
of a user name and password. [Configuration](configuration.md#secrets) has the full rules. In the
desktop app, the **Mappings** screen lists every secret and label, so you do not have to work them
out.

Plan again: the secrets have the new names, and the runner to-dos for `dotnet` are gone, because
the jobs now run on `ubuntu-latest`.

```text
    shop-db: Jenkinsfile: Create the secret SHOP_DB_PASSWORD: the password of the Jenkins credential 'shop-sql'.
    shop-db: Jenkinsfile: Create the secret SHOP_DB_USER: the user name of the Jenkins credential 'shop-sql'.
```

## 6. Write the new files

First, write them somewhere else, to look before anything changes in the repositories:

```sh
stagetwo convert --output-dir ../preview
```

```text
Wrote 9 files
  hello-api: .github/workflows/hello-api.yml   (…/preview/hello-api/.github/workflows/hello-api.yml)
  shop-db: .github/workflows/shop-db.yml   (…/preview/shop-db/.github/workflows/shop-db.yml)
  localhost-18080: .github/workflows/orders-build.yml   (…)
  ...
```

Open `../preview/shop-db/.github/workflows/shop-db.yml`. Part of it:

```yaml
# Converted from Jenkinsfile.
name: shop-db
on:
  push:
  pull_request:
  workflow_dispatch:
    inputs:
      ENVIRONMENT:
        description: Where to deploy
        type: choice
        default: test
        options:
          - test
          - production
      MIGRATE:
        description: Run the database migrations
        type: boolean
        default: true
jobs:
  build:
    name: Build
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - name: Build
        run: dotnet build shop-db.sln -c Release
      ...
      - name: Migrate database
        if: 'true'
        env:
          DB_USER: ${{ secrets.SHOP_DB_USER }}
          DB_PASSWORD: ${{ secrets.SHOP_DB_PASSWORD }}
        run: ./out/efbundle --connection "Server=mssql;Database=$DB_NAME;User Id=$DB_USER;Password=$DB_PASSWORD;TrustServerCertificate=True"
```

The parameters became workflow inputs, the stages became named steps, and the credentials became
secrets in the step's environment. `if: 'true'` is where the condition `params.MIGRATE` was: the
to-do list has it, with its line.

When the files look right, write them into the repositories:

```sh
stagetwo convert
```

Each file goes into its own repository: `hello-api/.github/workflows/hello-api.yml` and so on. The
jobs fetched from the server go into `servers/localhost-18080/.github/workflows/`; the to-do list
says which repository each of them belongs in.

Run `convert` again and it refuses, because the files are there now:

```text
error: these files are there already: hello-api: .github/workflows/hello-api.yml, …; use --force to overwrite them
```

It exits with code 21. StageTwo never overwrites a file unless you say `--force`. You may have
edited it.

## 7. Work through the to-do list

```sh
stagetwo todo
```

```text
To do by hand for GitHub Actions: 32 of 32 left
  [ ]  1  hello-api: Jenkinsfile line 6: The option buildDiscarder(logRotator(numToKeepStr: '20')) is not carried over.
  [ ]  2  hello-api: Jenkinsfile line 10: The trigger is not carried over: cron(env.BRANCH_NAME == 'main' ? 'H 3 * * *' : '')
  ...
  [ ] 27  localhost-18080: jobs/orders/jobs/deploy/config.xml line 61: Create the environment 'approve' with required reviewers (Settings, Environments): the job Build waits for their approval.
  ...

How to do one: stagetwo todo --explain N
```

The list is for the project's platform. Each item has a number. Ask how to do one:

```sh
stagetwo todo --explain 27
```

```text
27. Create the environment 'approve' with required reviewers (Settings, Environments): the job Build waits for their approval.
   jobs/orders/jobs/deploy/config.xml line 61

Ask for approval, on GitHub Actions
  The converted job already asks for the environment 'approve'. An approval is an environment with required reviewers: the job waits until one of them approves.

  1. Settings, Environments, New environment: approve.
  2. Tick Required reviewers and add the people or teams.

  Deployment environments: https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments

When it is done: stagetwo todo --done 27
```

On Jenkins, `orders/deploy` stopped at an `input` step and waited for someone to click *Proceed*.
StageTwo wrote `environment: approve` on the job; the environment itself, with who may approve,
you create on GitHub.

Every item has help like this, for the platform you move to: what it means there, the steps, a
snippet to start from, a command with the names filled in, and the documentation. For a secret,
the command is ready to run (`gh secret set SHOP_DB_USER`).

Do it, then tick it off:

```sh
stagetwo todo --done 27
```

The tick goes into `todo.toml`, next to `stagetwo.toml`, with who and when. Commit it, and your
team sees what is done. Made a mistake? `stagetwo todo --undo 27`.

A good order to work in:

1. **On the new platform** first: secrets, runners, environments. The files cannot run without
   them, and they are quick.
2. **Steps that need converting by hand.** The converted file has them as a step that fails on
   purpose, with the original in a comment above it. Search the file for `Not converted`.
3. **Conditions and triggers.** Read the original line, and write the platform's `if:` or `on:`.
4. **Options and settings** last. Many can simply be left out.

To see where you stand, per repository and per folder of the server:

```sh
stagetwo overview
```

It counts what is left to **rewrite by hand** (Groovy code, plugin steps) apart from what is quick
to **set up**, and how much of it is done. `stagetwo overview --html overview.html` writes the same
as one page you can open or send to someone.

## 8. The same in the desktop app

Everything above works in the desktop app too:

![The Pipelines screen: every pipeline with its source, stages, database tools and a status per platform](images/pipelines.png)

1. **Open…** the `shop-migration` folder.
2. **Repositories** lists the three repositories. **Fetch from server…** does step 4.
3. **Pipelines** shows each pipeline's status. Open one to see the source next to the converted
   file: click a marked line in the converted file to jump to the line it came from.
4. **Mappings** lists every secret and runner label, with the name StageTwo would use. Type your
   own and **Save**: that writes `stagetwo.toml`.
5. **To do** groups the items by sort, so six secrets are one group, and **How to fix** shows the
   same help as `todo --explain`, with copy buttons for the snippets and commands.
6. **Write** shows the files `convert` would write and which are there already, with a comparison.

See [The desktop app](desktop-app.md).

## 9. Try the result, and clean up

Commit the new files in each repository, push them to a test repository on GitHub, and watch the
runs. Fix what fails, and tick off what you did.

Stop the practice server when you are done:

```sh
cd testbed
./down.sh             # stop; the data stays
./down.sh --volumes   # stop and delete everything, for a fresh start next time
```

## Your own migration

The steps are the same with your real servers:

1. **List your repositories** with pipelines and clone them next to each other.
2. **`stagetwo init`** a project, with `--to` for your new platform, and **`add-repo`** each one.
3. **`stagetwo fetch`** each Jenkins or TeamCity server, with a token of a user that can read the
   jobs. No token? Copy `JENKINS_HOME/jobs` (the `config.xml` files are enough) or the TeamCity
   project settings to a folder, and `add-repo` that folder.
4. **`plan`**, and decide the names in `stagetwo.toml` with your team.
5. **`convert --output-dir`** to look, then **`convert`**.
6. **`todo`**, one item at a time, and commit `todo.toml` as you go.

Start with one repository that matters but is not your most complicated, and move it all the way
before you do the rest. You learn what your team's pipelines need, and the mappings you choose then
help every repository after it.
