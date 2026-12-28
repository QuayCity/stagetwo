# Command reference

```text
stagetwo [OPTIONS] <COMMAND> [ARGUMENT] [COMMAND OPTIONS]
```

| command | what it does |
| --- | --- |
| [`init`](#init) | Start a migration project: writes `stagetwo.toml` |
| [`repos`](#repos) | List the repositories of the project |
| [`add-repo`](#add-repo) | Add a repository (a folder) to the project |
| [`remove-repo`](#remove-repo) | Take a repository out of the project |
| [`fetch`](#fetch) | Save the jobs of a Jenkins or TeamCity server in the project |
| [`scan`](#scan) | Find the pipelines in a folder |
| [`plan`](#plan) | Say how far each pipeline converts, and what is left to do; writes nothing |
| [`graph`](#graph) | Draw the pipelines and how they hang together, as a Mermaid flowchart |
| [`convert`](#convert) | Write the pipelines for the new platform |
| [`todo`](#todo) | The to-do list: list, explain, tick off |
| [`overview`](#overview) | How much work each repository is, and how much is done; as text or an HTML page |
| [`targets`](#targets) | List the platforms StageTwo writes for |

`stagetwo --help` lists the commands, `stagetwo <command> --help` shows one, and
`stagetwo --version` prints the version.

## Options for every command

| option | what it does |
| --- | --- |
| `-C`, `--project-dir <DIR>` | The project folder (with `stagetwo.toml`), or a repository. Default: the current folder. |
| `--output-type <TYPE>` | `text` (default) or `json`. See [JSON output](#json-output). |
| `-h`, `--help` | Show help. |
| `-V`, `--version` | Show the version. |

Commands that take a folder as their argument (`scan`, `plan`, `convert`, `init`) use it instead
of `--project-dir`. These are the same:

```sh
stagetwo plan ../shop-migration
stagetwo -C ../shop-migration plan
cd ../shop-migration && stagetwo plan
```

## Platforms

Where a command takes `--to <TARGET>`, the platform is one of:

| `TARGET` | platform | writes |
| --- | --- | --- |
| `github` | GitHub Actions | `.github/workflows/<pipeline>.yml` |
| `azure-devops` | Azure DevOps Pipelines | `.azure-pipelines/<pipeline>.yml` |
| `gitlab` | GitLab CI/CD | `.gitlab-ci.yml` (with several: `.gitlab/ci/<pipeline>.yml`) |

In a project, the platform in `stagetwo.toml` (`project.to`) is the default for `convert` and
`todo`.

---

## init

Start a migration project in a folder: writes `stagetwo.toml`.

```text
stagetwo init [DIR] [--name <NAME>] [--to <TARGET>]
```

| | |
| --- | --- |
| `DIR` | The folder for the project. It is made when it is not there. Default: the current folder. |
| `--name <NAME>` | The project's name. Default: the folder's name. |
| `--to <TARGET>` | The platform to convert to. Default: `github`. |

If the folder holds pipelines itself (it is a repository), it becomes the project's first
repository. Otherwise the project starts empty, and you add repositories with `add-repo`.

`init` refuses a folder that has a `stagetwo.toml` already (exit code 21).

```sh
stagetwo init shop-migration --to azure-devops
```

```text
Wrote …/shop-migration/stagetwo.toml
  no repositories yet

Next: stagetwo add-repo <folder>, then stagetwo plan
```

**JSON result**: the project, as [`repos`](#repos) gives it.

---

## repos

List the repositories of the project, and whether each folder is there.

```text
stagetwo repos
```

```text
shop-migration
  hello-api         …/migration-work/hello-api
  shop-db           …/migration-work/shop-db
  localhost-18080   …/shop-migration/servers/localhost-18080
```

A folder that is not on this computer (not cloned yet, or moved) is marked `(not found)`.
`plan` and `convert` skip it, and say so.

**JSON result**:

| field | |
| --- | --- |
| `root` | the project folder |
| `file` | whether `stagetwo.toml` exists (`false`: a folder opened as a project of itself) |
| `name`, `to` | the project's name and platform |
| `repos[]` | `name`, `path` (absolute), `written` (as in `stagetwo.toml`), `exists` |
| `secrets` | the `[secrets]` table |
| `runners` | the `[runners]` tables |

---

## add-repo

Add a repository to the project.

```text
stagetwo add-repo <FOLDER> [--name <NAME>]
```

| | |
| --- | --- |
| `FOLDER` | The repository's folder: relative to the project folder, or absolute. It must exist. |
| `--name <NAME>` | Its name in the project. Default: the folder's name. Names must be unique. |

The folder is written into `stagetwo.toml` relative to the project when it is near (at most two
folders up), so the project works on another computer with the same layout; otherwise absolute.

```sh
stagetwo add-repo ../billing
stagetwo add-repo /src/legacy/billing --name billing-legacy
```

Errors: the folder does not exist (10); it is in the project already, or the name is taken, or the
folder has no `stagetwo.toml` (11).

**JSON result**: the project, as [`repos`](#repos) gives it.

---

## remove-repo

Take a repository out of the project. Its folder and files stay as they are.

```text
stagetwo remove-repo <NAME>
```

`NAME` is the repository's name, as `stagetwo repos` lists it. A name that is not in the project
is exit code 11.

**JSON result**: the project, as [`repos`](#repos) gives it.

---

## fetch

Read the jobs of a Jenkins or TeamCity server through its API, and save them in the project as
files that `plan` and `convert` read like any repository.

```text
STAGETWO_TOKEN=<token> stagetwo fetch <URL> [--user <USER>] [--folder <DIR>]
```

| | |
| --- | --- |
| `URL` | The server, as you open it in a browser: `https://jenkins.example.com`, or with a path when the server runs under one. |
| `--user <USER>` | Jenkins: the user the API token belongs to. Default: `STAGETWO_USER`. TeamCity needs only the token: leave it out. |
| `--folder <DIR>` | Where in the project to save the jobs. Default: `servers/<host>`. |

| environment variable | |
| --- | --- |
| `STAGETWO_TOKEN` | The token. Jenkins: an API token of the user (*your name, Security, API Token*). TeamCity: an access token (*your profile, Access Tokens*). Used for this fetch only. |
| `STAGETWO_USER` | The Jenkins user, if you do not pass `--user`. |

The token is read from the environment so that it is not in your shell history or in the list of
running processes.

What it saves:

- **Jenkins**: every job in every folder, as `servers/<host>/jobs/<folder>/jobs/<job>/config.xml`.
- **TeamCity**: every build configuration, as `servers/<host>/.teamcity/<project>/buildTypes/<id>.xml`.
- `servers/<host>/stagetwo-server.json`: which server, when, and the shared libraries set on its folders (`libraries`, with their default versions: a call without `@<version>` uses it instead of `main`).

The folder is added to the project as a repository, if it is not one already. Fetching again
replaces the copy. `fetch` refuses to write into a folder that has files it did not make.

```sh
export STAGETWO_TOKEN=11a2b3…
stagetwo fetch https://jenkins.example.com --user ana
```

```text
  apps/hello-api
  orders/build
  ...
Saved 7 jobs from Jenkins in …/servers/jenkins-example-com, and added it to the project

These jobs take their Jenkinsfile from a repository: clone it and add it with stagetwo add-repo
  apps/hello-api   https://git.example.com/shop/hello-api.git (Jenkinsfile)

These shared libraries are set on folders: clone them and add them with stagetwo add-repo
  shop-steps   https://git.example.com/shop/shop-steps.git (main)

Global libraries are not in the API: add their repositories with stagetwo add-repo (company-steps)

Not converted: StageTwo does not read these kinds of jobs
  legacy/billing-matrix   (matrix-project)

Next: stagetwo plan
```

`fetch` only reads, and never sees the values of secrets. It needs a project (`stagetwo.toml`) to
add the folder to; in a folder without one it still saves the jobs.

Errors: the address is not a web address, the server cannot be reached, refuses the user or the
token, or is not a Jenkins or TeamCity server (12); the folder holds files StageTwo did not make
(11).

**JSON result**:

| field | |
| --- | --- |
| `server` | `jenkins` or `teamcity` |
| `url` | the server's address |
| `folder` | where the jobs were saved (absolute) |
| `saved[]` | the files StageTwo converts, relative to the folder |
| `elsewhere[]` | jobs that take their Jenkinsfile from a repository: `job`, `url`, `script` |
| `libraries[]` | Jenkins: the shared libraries set on folders: `name`, `url`, `version`, `folder` |
| `undefinedLibraries[]` | Jenkins: library names the saved scripts load that no folder defines (global libraries, which the API does not show) |
| `unreadFolders[]` | Jenkins: folders whose settings the server refused (no permission), so their shared libraries are not listed |
| `skipped[]` | jobs of a kind StageTwo does not convert: `job`, `type` |
| `added` | whether the folder was added to `stagetwo.toml` |

---

## scan

Find the pipelines in a folder. Lists each with its format, its stages or builds, and the
database tools it calls.

```text
stagetwo scan [DIR]
```

`DIR` is the folder to scan; default the project folder. `scan` looks at that one folder, not at
the project's repositories: use `plan` for those. [How it works](how-it-works.md#step-1-finding-pipelines-scan)
lists the files it reads.

```text
Found 3 pipelines

.teamcity/settings.kts   TeamCity (Kotlin DSL)            2 builds     database steps: sqlpackage
Jenkinsfile              Jenkins (declarative)            4 stages     database steps: flyway
ci/Jenkinsfile.release   Jenkins (scripted)               2 stages
```

**JSON result**: `root`, and `pipelines[]` with `path`, `source` (`jenkins`, `teamcity`), `format`
(`declarative`, `scripted`, `freestyle`, `kotlin-dsl`, `xml`, `unknown`), `unit` (`stage` or
`build`), `units[]` (their names) and `database[]` (`flyway`, `liftoff`, `sqlpackage`, `sqlcmd`).

---

## plan

Read every pipeline of the project and say how far it converts, for every platform or one. Writes
nothing. Lists what is left to do by hand.

```text
stagetwo plan [DIR] [--to <TARGET>] [--repo <NAME>]… [--pipeline <PATH>]…
```

| | |
| --- | --- |
| `DIR` | The project or repository. Default: the project folder. |
| `--to <TARGET>` | Only this platform, and with what is particular to it (runners for labels, schedules to create on GitLab, pipelines to create on Azure DevOps). |
| `--repo <NAME>` | Only this repository of the project. Repeat it for several. |
| `--pipeline <PATH>` | Only this pipeline, by its path as `scan` lists it. Repeat it for several. |

```text
Pipeline      GitHub Actions     Azure DevOps Pipelines   GitLab CI/CD
Jenkinsfile   partly converted   partly converted         partly converted

To do by hand: 7
  In the written files
    Jenkinsfile line 10: The option disableConcurrentBuilds() is not carried over.
    ...
  On the new platform
    Jenkinsfile: Create the secret SHOP_SQL_PASSWORD: the password of the Jenkins credential 'shop-sql'.
    ...
```

The statuses are **converted**, **partly converted** and **by hand**; see
[How it works](how-it-works.md#step-3-judging-plan). A file that could not be read shows why.

Errors: a `--repo` that is not in the project, or a `--pipeline` that is not in the chosen
repositories (10).

**JSON result**:

| field | |
| --- | --- |
| `root` | the project folder |
| `project` | `name`, `file`, `to` |
| `targets[]` | the platforms in this plan |
| `repos[]` | `name`, `path`, `exists`, `pipelines` (how many), `problem` |
| `done[]` | the items ticked off in `todo.toml`: `repo`, `pipeline`, `note`, `by`, `on` |
| `pipelines[]` | see below |

Each pipeline:

| field | |
| --- | --- |
| `repo`, `path` | where it is |
| `source`, `format`, `unit`, `units[]`, `database[]` | as `scan` gives them |
| `name` | the name of the file it is written to |
| `status` | per platform: `converted`, `partial`, `manual`, or `unsupported` when it could not be read |
| `files` | per platform: the file it is written to, relative to the repository |
| `notes[]` | what is left to do on every platform |
| `target_notes` | per platform: what is left to do on that platform in particular |
| `problem` | why it could not be read |

Each note has `kind` (`secret`, `runner`, `trigger`, `plugin`, `condition`, `shared-library`,
`other`), `topic` (what its help is about, such as `secret` or `jenkins-step:slackSend`), `where`
(`file`: fix it in the written file; `server`: set it up on the platform), `what` (the sentence),
and `line` and `subject` (the credential or label it is about) when it has them.

Each pipeline also has `jobs[]` (`id`, `name`, `needs[]`: the jobs it waits for) and `links[]`
(`kind`: `after` or `download`, `pipeline`: the name of the pipeline it runs after or takes files
from).

---

## graph

Draw the pipelines of the project as a [Mermaid](https://mermaid.js.org/) flowchart: a box per
pipeline, the jobs inside it when it has several (with an arrow to each from the jobs it waits
for), a solid arrow to a pipeline that runs after another and a dotted one to a pipeline that
takes its files. A pipeline named by another but not in the project gets a rounded, dashed box.
Writes nothing.

```text
stagetwo graph [DIR] [--to <TARGET>] [--repo <NAME>]… [--pipeline <PATH>]…
```

| | |
| --- | --- |
| `DIR` | The project or repository. Default: the project folder. |
| `--to <TARGET>` | Outline each pipeline by its status for this platform: green converted, amber partly, red by hand. |
| `--repo <NAME>` | Only this repository of the project. Repeat it for several. |
| `--pipeline <PATH>` | Only this pipeline, by its path as `scan` lists it. Repeat it for several. |

```text
flowchart LR
  p1["jobs/nightly-backup/config.xml"]
  p2["jobs/platform/jobs/build/config.xml"]
  p3["jobs/platform/jobs/deploy/config.xml"]
  p2 --> p3
```

Put it in a markdown file between ` ```mermaid ` and ` ``` `: GitHub, Azure DevOps wikis and
GitLab draw it. The desktop app shows the same picture under **Diagram** on the Pipelines screen.

**JSON result**: `root`, `edges[]` (`from`, `to`: `<repo>|<path>`, or the name of a pipeline
outside the project; `kind`: `after` or `download`), `outside[]` (those names) and `mermaid` (the
text).

---

## convert

Write the pipelines for the new platform, into each repository.

```text
stagetwo convert [DIR] [--to <TARGET>] [--repo <NAME>]… [--pipeline <PATH>]… [--output-dir <DIR>] [--force]
```

| | |
| --- | --- |
| `DIR` | The project or repository. Default: the project folder. |
| `--to <TARGET>` | The platform. Default: the project's (`project.to`). Required without a project. |
| `--repo <NAME>` | Only this repository. Repeatable. |
| `--pipeline <PATH>` | Only this pipeline. Repeatable. |
| `--output-dir <DIR>` | Write the files under this folder instead, to look at them first. With several repositories, each gets a folder of its own there, by its name. |
| `--force` | Overwrite files that are there already. |

`convert` never overwrites a file without `--force`. If any file it would write is there, it
writes none of them and exits with code 21, listing them. Run it with `--output-dir` first, read
the files, then run it for real.

```sh
stagetwo convert --output-dir ../preview    # look first
stagetwo convert                            # into each repository
stagetwo convert --repo shop-db --force     # again, for one repository, over the last version
```

```text
Wrote 2 files
  hello-api: .github/workflows/hello-api.yml   (…/hello-api/.github/workflows/hello-api.yml)
  shop-db: .github/workflows/shop-db.yml   (…/shop-db/.github/workflows/shop-db.yml)

To do by hand: 14
  ...
```

A folder without pipelines: `Nothing to write`, exit code 0.

**JSON result**: `root`; `written[]` with `repo`, `path` (in the repository) and `file` (where it
went); `skipped[]` with `repo`, `path` and `problem` (pipelines that could not be read, folders
that are missing); `notes[]`, the notes as in `plan`, each with its `repo` and `pipeline`.

---

## todo

The to-do list for the project's platform: list it, explain an item, tick items off.

```text
stagetwo todo [--to <TARGET>] [--explain <N>] [--done <N>]… [--undo <N>]…
```

| | |
| --- | --- |
| `--to <TARGET>` | The platform. Default: the project's. |
| `--explain <N>` | How to do item N on the platform. |
| `--done <N>` | Mark item N done. Repeatable. |
| `--undo <N>` | Mark item N not done. Repeatable. |

```text
To do by hand for GitHub Actions: 40 of 40 left
  [ ]  1  hello-api: Jenkinsfile line 6: The option buildDiscarder(logRotator(numToKeepStr: '20')) is not carried over.
  [x]  2  hello-api: Jenkinsfile line 7: The option timeout(time: 20, unit: 'MINUTES') is not carried over.   (ana, 2026-10-16)
  ...

How to do one: stagetwo todo --explain N
```

The numbers follow the order of `plan`. They change when pipelines change, so look them up again
before you tick one off later.

### --explain

```text
$ stagetwo todo --explain 12
12. Create the secret SHOP_SQL_PASSWORD: the password of the Jenkins credential 'shop-sql'.
   Jenkinsfile

Create the secrets, on GitHub Actions
  The workflow reads it as ${{ secrets.SHOP_SQL_PASSWORD }}. To give it another name, map the credential under [secrets] in stagetwo.toml, or on the Mappings screen, and convert again.

  1. Open the repository on GitHub: Settings, Secrets and variables, Actions.
  2. New repository secret: name SHOP_SQL_PASSWORD, and the value from the old server.

  Command:
    gh secret set SHOP_SQL_PASSWORD

  Using secrets in GitHub Actions: https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets

When it is done: stagetwo todo --done 12
```

The help is for the platform: the same item explained with `--to gitlab` tells you about GitLab's
CI/CD variables and `glab variable set`.

### --done and --undo

Ticks go into `todo.toml` next to `stagetwo.toml`, with your user name and the date; commit it to
share them. `--done` needs a project (exit code 11 without one). A number that is not on the list
is a usage mistake (exit code 2). `--done` and `--undo` print the list again.

**JSON result**: `target`, and `items[]` with `n`, `repo`, `pipeline`, `note` (the sentence),
`where`, `topic`, `line`, and `done` (`by`, `on`) when it is ticked off. With `--explain`: `target`,
`item` (one of those), and `help` with `title`, `text`, `steps[]`, `snippet` (`label`, `code`),
`command` and `docs` (`label`, `url`), each when the help has it.

---

## overview

How much work each migration is, and how far along it is: per repository, the pipelines, what to
rewrite by hand, what to set up and how much of it is done. A copy of a Jenkins or TeamCity server
(from `fetch`) gets a row per job, grouped by folder (TeamCity: by project), each folder with its
own totals. Writes nothing, unless you ask for the HTML page.

```text
stagetwo overview [DIR] [--to <TARGET>] [--repo <NAME>]… [--html <FILE>]
```

| | |
| --- | --- |
| `DIR` | The project or repository. Default: the project folder. |
| `--to <TARGET>` | The platform. Default: the project's. |
| `--repo <NAME>` | Only this repository of the project. Repeat it for several. |
| `--html <FILE>` | Also write the overview as one HTML page: no scripts, nothing loaded from the web, so it opens from disk or as an e-mail attachment. Light or dark as the reader's computer is set. |

```text
Overview for GitHub Actions: 3 repositories, 7 pipelines, 25 to-dos, 0 done

Repository      Pipelines   Rewrite by hand          Set up   Done
shop            4           0                        5        0 of 5
shop-teamcity   2           1 (0 Groovy, 1 plugin)   11       0 of 12
full            1           3 (2 Groovy, 1 plugin)   5        0 of 8
```

The numbers are the items of [`todo`](#todo) for the platform, and **Done** counts the ones ticked
off in `todo.toml`. **Rewrite by hand** is the real work: Groovy code (and shared libraries, and
conditions that could not be carried over) and plugin steps StageTwo did not convert. Everything
else, such as secrets, runners, triggers and options, is **Set up**: quick to do. There is no size
or hours estimate on purpose: the two counts say it without a guess.

A server copy, with a job's status in place of its number of pipelines:

```text
Repository         Pipelines          Rewrite by hand          Set up   Done
jenkins-server     3                  4 (1 Groovy, 3 plugin)   8        0 of 12
  nightly-backup   partly converted   2 (0 Groovy, 2 plugin)   5        0 of 7
  platform/        2                  2 (1 Groovy, 1 plugin)   3        0 of 5
    build          converted          0                        1        0 of 1
    deploy         partly converted   2 (1 Groovy, 1 plugin)   2        0 of 4
```

Errors: no platform given and none in `stagetwo.toml` (2); the page cannot be written (10); and
those of `plan`.

**JSON result**: `project`, `target`, `date`, `repos` (how many), `counts` and `items[]`. `counts`
has `pipelines`, `groovy`, `plugin`, `setup`, `done` and `total` (all to-dos). An item is a
repository (`label`, `repo`, `counts`, and `unreadable`: how many of its pipelines could not be
read, when any) or a server copy: a group with `label`, `repo`, `counts`,
`rows[]` (jobs: `label`, `repo`, `pipeline`, `status`, `counts`) and `groups[]` (its folders, the
same shape). With `--html`: `html`, the page's path.

---

## targets

List the platforms StageTwo writes for.

```text
stagetwo targets
```

```text
github         GitHub Actions           .github/workflows/<pipeline>.yml
azure-devops   Azure DevOps Pipelines   .azure-pipelines/<pipeline>.yml
gitlab         GitLab CI/CD             .gitlab-ci.yml (with several: .gitlab/ci/<pipeline>.yml)
```

**JSON result**: a list of `id`, `name`, `writes` and `ready`.

---

## JSON output

With `--output-type json`, every command writes exactly one line to standard output: a JSON
object. Progress and messages go to standard error. Nothing asks a question.

On success:

```json
{ "ok": true, "result": { … } }
```

On failure:

```json
{ "ok": false, "error": { "code": "STAGETWO_IO", "exit_code": 10, "message": "/src/nope does not exist" } }
```

The `result` of each command is described with the command above. A usage mistake (exit code 2)
prints its message on standard error only.

```sh
# The pipelines that are not fully converted to GitHub Actions
stagetwo plan --to github --output-type json | jq -r '.result.pipelines[] | select(.status.github != "converted") | "\(.repo): \(.path)"'
```

## Exit codes

| code | error code | meaning |
| --- | --- | --- |
| 0 | | Done. |
| 1 | `STAGETWO_INTERNAL` | Something went wrong in StageTwo itself. Please report it, with the message. |
| 2 | | A usage mistake: an unknown command or option, a missing argument, `--to` that is not a platform, an item number that is not on the list. |
| 10 | `STAGETWO_IO` | A folder or file that is not there, or cannot be read: the project, a repository, a `--repo` or `--pipeline` that does not exist. |
| 11 | `STAGETWO_CONFIG` | Something wrong with the project: `stagetwo.toml` cannot be read or has a wrong value, a repository is in it twice, a name is not in it, or a command needs a project and there is none. |
| 12 | `STAGETWO_SERVER` | `fetch`: the server cannot be reached, refuses the user or token, or is not Jenkins or TeamCity. |
| 21 | `STAGETWO_EXISTS` | A file is there already: `convert` without `--force`, `init` in a project. |

The codes do not change between versions, so scripts can rely on them.

## Using StageTwo in a pipeline

The program is one file without anything else to install, so it runs on any CI runner:

```yaml
# GitHub Actions: fail when a pipeline no longer converts fully
- run: |
    curl -fsSLo stagetwo https://github.com/QuayCity/stagetwo/releases/latest/download/stagetwo-linux-x64
    chmod +x stagetwo
    ./stagetwo plan --to github --output-type json > plan.json
    jq -e '[.result.pipelines[] | select(.status.github != "converted")] | length == 0' plan.json
```

The files on the [Releases page](https://github.com/QuayCity/stagetwo/releases) are
`stagetwo-linux-x64`, `stagetwo-win-x64.exe` and `stagetwo-macos-arm64`, the desktop app for
Windows and Linux, and `SHA256SUMS` with the checksum of each.
