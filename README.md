<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo/logo-wordmark-on-dark.png">
    <img src="assets/logo/logo-wordmark.png" alt="StageTwo" width="420">
  </picture>
</p>

# StageTwo

**Move your pipelines off Jenkins and TeamCity, to GitHub Actions, Azure DevOps or GitLab.**

Years of build configuration live on your Jenkins or TeamCity server: stages, triggers, parameters,
secrets and the database deployments in between. StageTwo reads it, shows what it found and
writes the same pipelines for your new platform. One file to install, nothing else to set up.
Free and open source (MIT).

> StageTwo is at the start. Today it converts Jenkinsfiles, Jenkins jobs and TeamCity settings
> to GitHub Actions, Azure DevOps and GitLab, one repository or a whole migration project at a
> time, and reads jobs straight from a Jenkins or TeamCity server. See the [roadmap](#roadmap).
>
> **New here? Start with the [tutorial](docs/tutorial.md).**

## Why StageTwo

- **Migrating by hand is slow and easy to get wrong.** Every Jenkinsfile and every TeamCity build
  configuration has to be read, understood and written again, with its triggers, parameters and
  credentials. StageTwo does the reading and the writing; you review the result.
- **More than one destination.** GitHub's own importer only goes to GitHub Actions. StageTwo writes
  for GitHub Actions, Azure DevOps Pipelines and GitLab CI/CD from the same scan.
- **Database pipelines are pipelines too.** Steps that deploy a database (Flyway, LiftOff,
  SqlPackage and DACPACs, sqlcmd) are recognised and carried over as database steps, not as
  anonymous shell scripts.
- **Shared libraries come along.** A Jenkins shared library in `vars/` becomes composite actions,
  templates or included files, and the calls to it are rewritten to match.
- **Setup should be one step.** One program, on a laptop or a CI runner.

## Quick start

Get StageTwo from the [Releases page](https://github.com/QuayCity/stagetwo/releases):

| | Windows (x64) | Linux (x64) | macOS (Apple silicon) |
| --- | --- | --- | --- |
| Desktop app, with the `stagetwo` command | `StageTwo-Setup-<version>.exe` | `StageTwo-<version>-x86_64.AppImage` | |
| Command line only, one file | `stagetwo-win-x64.exe` | `stagetwo-linux-x64` | `stagetwo-macos-arm64` |

The command line needs no installation: rename the file to `stagetwo` (`stagetwo.exe` on Windows)
and put it in a folder on your PATH; on Linux and macOS, `chmod +x` it first. Then, in a repository:

```sh
stagetwo scan
```

```text
Found 3 pipelines

.teamcity/settings.kts   TeamCity (Kotlin DSL)            2 builds     database steps: sqlpackage
Jenkinsfile              Jenkins (declarative)            4 stages     database steps: flyway
ci/Jenkinsfile.release   Jenkins (scripted)               2 stages
```

See how far each pipeline converts, and what is left to do by hand:

```sh
stagetwo plan
```

```text
Pipeline                                     GitHub Actions     Azure DevOps Pipelines   GitLab CI/CD
.teamcity/Shop/buildTypes/Shop_Nightly.xml   converted          converted                partly converted
.teamcity/settings.kts                       converted          converted                partly converted
Jenkinsfile                                  converted          converted                partly converted
ci/Jenkinsfile.release                       converted          converted                partly converted

To do by hand: 6
  On the new platform
    .teamcity/Shop/buildTypes/Shop_Nightly.xml: Settings made in the TeamCity UI and not in these files (agent pools, VCS roots, triggers on other projects) are not carried over: check the project there.
    .teamcity/settings.kts: Settings made in the TeamCity UI and not in these files (agent pools, VCS roots, triggers on other projects) are not carried over: check the project there.
    Jenkinsfile: Triggers set on the Jenkins job itself (not in the Jenkinsfile) are not in the file: check the job configuration and add them.
    Jenkinsfile: Create the secret SHOP_DB_URL: the Jenkins credential 'shop-db-url'.
    ci/Jenkinsfile.release line 1: Make a runner available for the Jenkins label 'windows'.
    ci/Jenkinsfile.release: Triggers set on the Jenkins job itself (not in the Jenkinsfile) are not in the file: check the job configuration and add them.

Add --to <target> for what is left to set up on that platform.
```

`stagetwo plan --to gitlab` adds what that platform needs on top, such as a pipeline schedule to
create or an image to choose. Then write the files, look at them, and commit them yourself:

```sh
stagetwo convert --to github          # .github/workflows/<pipeline>.yml
stagetwo convert --to azure-devops    # .azure-pipelines/<pipeline>.yml
stagetwo convert --to gitlab          # .gitlab-ci.yml; with several pipelines, each a child pipeline
```

`convert` never overwrites a file without `--force`; `--output-dir` writes the files somewhere else
first. A step StageTwo cannot convert stays in the workflow as a marked step, with the original
in a comment above it, that fails until you have done it by hand: a pipeline never quietly skips a
step.

`--output-type json` gives one JSON object on stdout, for scripts and pipelines.
`stagetwo targets` lists the platforms StageTwo writes for.

## A migration project: many repositories

Most teams move more than one repository. A project is one folder for the whole migration:

```text
shop-migration/
  stagetwo.toml   the repositories, the platform, the names chosen for secrets and runners
  todo.toml        what has been done by hand, by whom and when (StageTwo writes it)
```

```sh
stagetwo init shop-migration --to github
cd shop-migration
stagetwo add-repo ../shop
stagetwo add-repo ../billing
stagetwo plan          # every pipeline of every repository
stagetwo convert       # into each repository, for the project's platform
stagetwo todo          # what is left, numbered; stagetwo todo --done 3 ticks one off
stagetwo todo --explain 3   # how to do item 3 on the platform: steps, a snippet, a command
stagetwo overview      # how much work each repository is, and how much is done; --html for a page
```

The repositories are folders on your computer, already cloned; StageTwo writes the new files into
each of them and leaves committing to you. In `stagetwo.toml` you give secrets and runners their
names on the new platform, and every file and to-do follows:

```toml
[secrets]
"shop-db-url" = "SHOP_DATABASE_URL"   # Jenkins credential or TeamCity parameter -> secret

[runners.windows]                     # Jenkins label or TeamCity agent -> runner, per platform
github = "windows-2025"
gitlab = "saas-windows-medium-amd64"
```

Commit the project folder, and the team shares the plan, the names and the to-do list. A
repository without `stagetwo.toml` still works on its own, as above.

## Jobs that live on the server

Freestyle jobs, and pipeline jobs with their script typed into Jenkins, are not in any repository.
`stagetwo fetch` reads them through the server's API and saves them in the project, as files:

```sh
export STAGETWO_TOKEN=…            # a Jenkins API token, or a TeamCity access token
stagetwo fetch https://jenkins.example.com --user ana
stagetwo plan
```

The jobs land in `servers/<host>/`, which becomes a repository of the project: one `config.xml`
per Jenkins job, one settings file per TeamCity build configuration. From then on StageTwo works
from those files, offline. Fetching again replaces the copy. It only reads, and never sees the
values of secrets. Jobs that take their Jenkinsfile from a repository are listed instead, so you
can clone that repository and add it.

No token to hand? A copy of `JENKINS_HOME/jobs` (the `config.xml` files are enough) or of a
TeamCity project's settings works the same: add its folder with `stagetwo add-repo`.

## The desktop app

The same, with the source and the converted file side by side: click a marked step to see the
line it came from. Create or open a project, add and remove its repositories, fill in the names
for secrets and runners, fetch the jobs of a Jenkins or TeamCity server, and tick the to-do list
off as you go.
`apps/desktop` (Electron); `npm run dev` there shows the screens in a browser with sample data.

![A pipeline in the desktop app: the Jenkinsfile on the left, the GitHub Actions workflow on the right, its to-dos below](docs/images/pipeline.png)

Every screen, with a picture of each: [The desktop app](docs/desktop-app.md).

## What it reads

| source | what | where |
| --- | --- | --- |
| Jenkins | declarative and scripted pipelines | `Jenkinsfile`, `Jenkinsfile.*`, `*.jenkinsfile` |
| Jenkins | freestyle jobs, pipeline jobs with their script in the job | `jobs/**/config.xml` (a copy of `JENKINS_HOME/jobs`, or `stagetwo fetch`) |
| TeamCity | Kotlin DSL | `.teamcity/settings.kts` and other `.kts` files under `.teamcity/` |
| TeamCity | XML settings | `.teamcity/**/buildTypes/*.xml` |

## Roadmap

1. **Scan** a repository and report its pipelines, stages and database steps. *(done)*
2. **Plan**: map every stage, trigger, parameter and credential to the target platform, and list
   what cannot be carried over automatically. *(done)*
3. **Write** the pipeline files for GitHub Actions, Azure DevOps and GitLab. *(done)*
4. **Projects**: one folder for a migration over many repositories, with the mappings (secret
   names, runners) and the to-do list in files you can commit. *(done)*
5. **Server import**: read job and build configurations straight from a Jenkins or TeamCity server
   over its API, not only from files in a repository. *(done)*
6. **Database steps** as first-class steps on each platform, including LiftOff and Flyway.

## Documentation

- [Tutorial: your first migration](docs/tutorial.md), on a practice Jenkins on your own computer.
- [How StageTwo works](docs/how-it-works.md): what it reads, what it writes, and what becomes a to-do.
- [Command reference](docs/commands.md), with the JSON output and the exit codes.
- [Configuration files](docs/configuration.md): `stagetwo.toml` and `todo.toml`.
- [The desktop app](docs/desktop-app.md).
- [Troubleshooting and limits](docs/troubleshooting.md).
- [Contributing](CONTRIBUTING.md): setting up, running the tests, pull requests.
- [Changes](CHANGELOG.md): what is new in each release.

## Licence

MIT. See [LICENSE](LICENSE).
