# How StageTwo works

This page explains what StageTwo does with your pipelines, step by step, and why. Read it once
before a real migration: it tells you what to trust, what to check, and where your files go.

## The idea in one picture

```text
  Jenkinsfile              ┐                      ┌  .github/workflows/*.yml     GitHub Actions
  Jenkins job config.xml   ├─ read ─▶  pipeline  ─┼  .azure-pipelines/*.yml     Azure DevOps Pipelines
  TeamCity Kotlin DSL      │           model      └  .gitlab-ci.yml (+ children) GitLab CI/CD
  TeamCity XML settings    ┘             │
                                         └──▶  notes: what is left to do by hand
```

StageTwo reads each pipeline into one shared **model**: triggers, parameters, environment
variables, the machine it runs on, jobs, groups of steps, steps and what runs afterwards. Then a
**writer** for each platform turns that model into the platform's own file. Whatever cannot be
carried over becomes a **note**: a to-do, with the line it came from.

Because every source is read into the same model, every source converts to every target. A
Jenkinsfile and a TeamCity build both become GitHub Actions, Azure DevOps or GitLab, with the same
care.

StageTwo works on files on your computer. It does not change your old server, does not push to
your new platform, and does not commit. You review and commit.

## Repositories and projects

A **repository** is a folder on your computer: usually a git clone. StageTwo looks for pipelines
in it and writes the new files into it.

A **project** is a folder with a `stagetwo.toml` file. It lists the repositories of one
migration, the platform you move to, and the names you choose there for secrets and runners. A
project also keeps `todo.toml`: what has been done by hand, by whom and when.

```text
shop-migration/            the project: commit it
  stagetwo.toml
  todo.toml
  servers/jenkins-example-com/   jobs fetched from a server (a repository too)
../shop/                   a repository
../billing/                a repository
```

You do not need a project for a single repository. A folder without `stagetwo.toml` works as a
project of one repository: itself. Every command works in it, except those that change the project
file (`add-repo`, `remove-repo`, `todo --done`).

## Step 1: finding pipelines (`scan`)

StageTwo walks the repository and picks out these files:

| file | read as |
| --- | --- |
| `Jenkinsfile`, `Jenkinsfile.*`, `*.jenkinsfile` | a Jenkins pipeline, declarative or scripted |
| `jobs/**/config.xml` | a job on a Jenkins server: a copy of `JENKINS_HOME/jobs`, or what `fetch` saved |
| `.teamcity/settings.kts` and other `.kts` files under `.teamcity/` | TeamCity Kotlin DSL |
| `.teamcity/**/buildTypes/*.xml` | TeamCity XML settings |

It skips folders that hold build output or tools, never pipelines: `.git`, `node_modules`,
`build`, `dist`, `target`, `bin`, `obj`, `.venv`, and a Jenkins job's `builds` history. Inside a
Jenkins `jobs` folder every folder is a job, so there a job called `build` or `dist` is read.

For each pipeline, `scan` reports its format, its stages (Jenkins) or builds (TeamCity), and the
**database tools** it calls: Flyway, LiftOff, SqlPackage and DACPACs, and sqlcmd (or
Invoke-Sqlcmd). Database steps stay recognisable in the converted file, with a comment.

A Jenkins job whose `config.xml` says it takes its Jenkinsfile from a repository (a multibranch
job, or a pipeline job "from SCM") is not converted from the job: its pipeline is that
repository's Jenkinsfile. Add the repository instead.

## Step 2: reading a pipeline

### Jenkins, declarative

A declarative Jenkinsfile (`pipeline { … }`) is read section by section:

- `agent`: a label becomes the runner to ask for; `docker { image … }` becomes a container image;
  `any` and `none` run anywhere.
- `parameters`: `string`, `text`, `booleanParam`, `choice` and `password` become the platform's
  inputs. A password parameter becomes a plain input, with a to-do to make it a secret.
- `environment`: plain values, and `credentials('id')` as secrets.
- `triggers`: `cron` becomes a schedule and `pollSCM` becomes "on push". Jenkins' `H` (a minute
  Jenkins chooses per job) becomes a fixed number, the same on every run. `upstream` becomes
  "after that pipeline succeeds"; see [Pipelines that start each other](#pipelines-that-start-each-other).
- `stages`: each stage becomes a named group of steps. Nested stages are flattened in order.
  Stages that each have their own `agent` become separate jobs, one after the other, because each
  runs on its own machine.
- `when`: `branch`, `tag`/`buildingTag`, `changeRequest`, and `not`, `allOf` and `anyOf` of those,
  become the platform's conditions. Anything else (`expression { … }`, `environment`, regular
  expressions) gets a to-do, and the steps run as if the condition were true. StageTwo never
  silently skips steps.
- `post`: `always` and `cleanup` run whatever happened, `success` on success, `failure` and
  `unsuccessful` on failure. `changed`, `fixed`, `unstable` and the like get a to-do.
- `options`: `timeout(…)` becomes the time limit of every job. `timestamps()` and `ansiColor()`
  need nothing: every platform has both in its logs. Other options are listed as to-dos.
- `tools`: listed as a to-do.
- `input` on a stage: an approval; see the steps below.

### Jenkins, scripted

A scripted Jenkinsfile (`node { … }`) is Groovy code. StageTwo reads what it can be sure of:
`node('label')` for the runner, `stage('name')` for the groups of steps, and the steps inside.
Code around them (`if`, loops, variables, `try`/`catch`) is kept as a marked step with a to-do. A
scripted pipeline that does all its work in code is **by hand**: every step is kept, marked, but
none could be converted.

### The steps

These Jenkins steps convert, in both kinds of Jenkinsfile:

| Jenkins | becomes |
| --- | --- |
| `sh`, `bat`, `powershell`, `pwsh` | a script step in the same shell |
| `echo 'text'` | a script step that prints it |
| `checkout scm`, `git …` | the platform's own checkout of the repository (another repository gets a to-do) |
| `archiveArtifacts` | upload the files as artifacts of the run |
| `dir('x') { … }` | the steps, run in that folder |
| `withEnv([…]) { … }` | the steps, with those variables |
| `withCredentials([…]) { … }` | the steps, with the secrets as variables: `string`, `file`, `usernamePassword`, `sshUserPrivateKey` |
| `timeout(…) { … }` around steps | the steps, each with that time limit |
| `retry` around steps | the steps, with a to-do for the retry |
| `timestamps`, `ansiColor` around steps | the steps |
| `deleteDir`, `cleanWs` | nothing: every run starts in a clean folder |
| `junit 'reports/*.xml'` | the test results, published as the platform does it |
| `input …` | an approval before the job runs: an environment on the platform |
| `copyArtifacts projectName: …` | the files of the other pipeline's last successful run, downloaded |

Double-quoted Groovy strings are filled in the way Jenkins would: `"${env.X}"`, `"${params.X}"`
and `"$X"` become the environment variable `X` in the script, in the shell's own syntax (`$X`,
`%X%` or `$env:X`). Expressions that are real code (`${a ? b : c}`) are left as they are, with a
to-do.

Jenkins' own variables (`BRANCH_NAME`, `BUILD_NUMBER`, `BUILD_ID`, `BUILD_URL`, `GIT_COMMIT`,
`GIT_BRANCH`, `WORKSPACE`, `JOB_NAME`, `CHANGE_ID`, `TAG_NAME`) are defined with the platform's
values, so scripts that use them keep working.

Any other step (a plugin step such as `slackSend` or `publishHTML`, or a `script { }` block) is
kept in the file as a **marked step**: the original in a comment above it, and a command that
fails on purpose until you replace it. A pipeline never runs with a step quietly missing.

### Test results, approvals, files from another pipeline, time limits

These are in almost every pipeline, so StageTwo converts them, each in the platform's own way:

| | GitHub Actions | Azure DevOps | GitLab CI/CD |
| --- | --- | --- | --- |
| test results (`junit`, *Publish JUnit test result report*) | uploaded with the run as `<pipeline>-test-results`; a test report action can show them | `PublishTestResults@2`: the Tests tab of the run | `artifacts: reports: junit`: shown in the pipeline and merge requests |
| approval (`input`) | `environment:` on the job; you create it with required reviewers | a deployment job to an `environment:`; you add the approvers | a manual job with an `environment:`, which the pipeline waits for |
| files of another pipeline (`copyArtifacts`, *Copy artifacts from another project*) | `gh run download` of its last successful run (same repository) | `DownloadPipelineArtifact@2` from a pipeline resource | a to-do: GitLab needs `needs:project` (Premium) or one pipeline |
| time limit (`timeout`, *Abort the build if it's stuck* with an absolute time) | `timeout-minutes` on the job or step | `timeoutInMinutes` on the job or step | `timeout:` on the job; a limit on single steps gets a to-do |

**An approval moves to the start of its job.** Jenkins asked for it halfway, at the `input`; the
platforms ask before the job starts. The steps before it in that job run after the approval
instead. If the stage with the `input` had a `when`, the to-do says so: the job now always waits.

The environment is named after the stage with the `input` (`Approve` becomes `approve`). Creating
it, with the reviewers, is a to-do on the platform: StageTwo cannot know who may approve.

### Pipelines that start each other

On Jenkins, one job often starts another: `upstream` in a Jenkinsfile, *Build after other
projects are built* on a job, or *Build other projects* on the job that runs first. StageTwo
turns all of them into the same thing: the second pipeline starts when the first succeeds.

| | how |
| --- | --- |
| GitHub Actions | `on: workflow_run` for the first workflow, and the jobs only run when it succeeded. Both must be in the same repository. |
| Azure DevOps | a pipeline resource with `trigger: true`, by the first pipeline's name in Azure DevOps. |
| GitLab CI/CD | both are child pipelines of one `.gitlab-ci.yml`: the second waits for the first with `needs:`. In different repositories it is a to-do. |

Jobs are named the way Jenkins finds them: a plain name (`build`) is next to the job that names
it, a name with a folder (`orders/build`) is the full name. A job that is not in the project keeps
a to-do.

### Shared libraries

A Jenkins shared library is a repository with a `vars/` folder: each `vars/<step>.groovy` is a step
that Jenkinsfiles call after `@Library('shop-steps')`. Add the library's repository to the project
(`add-repo`) next to the repositories that use it, and StageTwo converts both. A step is read in
one of two shapes: **steps** (its body is steps, such as `sh` and `archiveArtifacts`) or **jobs**
(its body runs whole stages or jobs). Each platform writes the step once and calls it where the
Jenkinsfiles do:

| | steps-shape step | jobs-shape step | the call |
| --- | --- | --- | --- |
| GitHub Actions | a composite action, `.github/actions/<step>/action.yml` | a reusable workflow, `.github/workflows/<step>.yml` | `uses:` with `with:` for the inputs; a workflow gets `secrets: inherit` |
| Azure DevOps | a template, `.azure-pipelines/templates/<step>.yml` | the same, with jobs | `template: /.azure-pipelines/templates/<step>.yml@<alias>`, with `parameters:`; the library is a `resources.repositories` entry |
| GitLab CI/CD | a file, `.gitlab/templates/<step>.yml`, with `spec: inputs` | the same | `include:` with `project`, `ref`, `file` and `inputs`; one job per call |

The parameters of the step become its inputs. A credential used inside the step becomes a secret,
named as in Step 5.

**Where it lives.** The call has to say which repository holds the converted library. Set it under
`[libraries.<name>]` in `stagetwo.toml`, or on the Mappings screen in the app. Until then the files
say `OWNER/<name>` and the to-do list asks for it.

**Versions.** `@Library('shop-steps@v2')` calls version `v2`. A call without a version uses the
default version the folder has on the Jenkins server (`fetch` saves it), else `main`. On Azure
DevOps a ref that looks like a version (`v2`, `1.4.0`) is written as `refs/tags/<ref>`, any other as
`refs/heads/<ref>`. The to-do list has one item per version: put that tag (or branch) on the commit
that holds the converted library.

**What stays a to-do.**

- A call that cannot be a call. Move it into a job of its own, or give the library step an input for
  what blocks it.
  - GitHub: a job with an approval, a time limit, pipeline or stage variables, an input that reads
    a variable, an agent other than the default, or other steps.
  - Azure DevOps, a jobs call: a condition or `dependsOn`, another job that waits for it, an
    approval, a time limit, an agent other than the default, stage variables or the pipeline's
    secrets. A steps call: a condition other than the default, or library scripts that read stage
    variables or secrets.
  - GitLab, a jobs call: a condition (rules), an approval, a time limit, a runner or image other
    than the default, stage variables. A steps call mixed with other steps is copied into the job,
    with a to-do saying so.
  - Every platform: a call inside `dir`, `withEnv`, `withCredentials` or `timeout` (or in a stage
    with `options { timeout }`), and a call with positional arguments to a step that takes a `Map`.
- Two inputs that are one upper-case input (`config.dbURL` and `config.dbUrl`): rename one.
- Groovy classes under `src/`, `libraryResource`, loops and conditions in the Groovy of a step.
- A credential ID passed in as a parameter (`credentialsId: config.credId`), and parameter names in
  quotes.
- A time limit on a step of a composite action (GitHub): put it on the jobs that call it.

`fetch` lists the libraries set on Jenkins folders, the folders whose settings the server refused,
and the library names it could not find (global libraries are not in the API).

### Jenkins jobs from a server (`config.xml`)

A job's `config.xml` is read in one of two ways:

- **A pipeline job with its script in the job**: the script is read as a Jenkinsfile, above. Line
  numbers point into `config.xml`.
- **A freestyle job**: the label it is tied to, its parameters, its triggers (cron, SCM polling,
  build after other projects), its bound credentials, its time limit, its build steps (shell,
  batch, PowerShell, Maven, copy artifacts from another project), and its post-build actions
  for archived artifacts, JUnit test results and building other projects. Other build steps,
  build wrappers and post-build actions get a to-do each, by name. The job's checkout says which
  repository the converted file belongs in.

A disabled job gets a to-do asking whether it still needs moving. Matrix jobs, Maven jobs and other
job types are listed as not converted.

### TeamCity

The Kotlin DSL and the XML settings are read into the same shape: a list of **build
configurations** (build types).

- Each build configuration becomes a **job**, because in TeamCity each one is its own build on its
  own agent, with its own checkout.
- **Snapshot dependencies** become the order of the jobs (`needs`). Artifact dependencies get a
  to-do: upload in one job, download in the other.
- **Triggers**: the VCS trigger becomes "on push", with its branch filter where it can be read.
  Schedules become cron. A job only runs for the triggers that start it in TeamCity (its own, or
  those of a build that depends on it), so a deployment started by hand does not start running on
  every push.
- **Steps**: script, command line, PowerShell, Maven, Gradle, .NET and Node.js runners convert to
  scripts. Other runners are kept as marked steps.
- **Parameters**: `env.` parameters become environment variables, prompted ones become inputs,
  password parameters become secrets. `%name%` references in scripts become the shell's variable.
- **Agent requirements**: a requirement on the agent name becomes a runner label; one on the
  operating system chooses Windows or Linux.

Templates, composite builds, subprojects and settings made only in the TeamCity UI get a to-do.

## Step 3: judging (`plan`)

`plan` reads every pipeline of the project and writes nothing. For each pipeline and each
platform it gives a status:

| status | meaning |
| --- | --- |
| **converted** | Nothing to fix in the file. There may still be things to set up on the platform, such as secrets. |
| **partly converted** | The file is written and most of it works, but some steps or settings need a look. |
| **by hand** | Not one step could be converted. The file holds every step, marked, as a starting point. |
| **could not be read** | The file is broken or in a form StageTwo does not know. The reason is shown. |

Then it lists the notes, in two groups:

- **In the written files**: things to fix in the converted file. Each has the line in the original.
- **On the new platform**: things to set up there: secrets, runners, environments, schedules.

Without `--to`, `plan` lists the notes every platform shares. With `--to github` (or another
platform) it adds what that platform needs on top: a runner for a Jenkins label, a GitLab pipeline
schedule, an Azure DevOps pipeline to create.

## Step 4: writing (`convert`)

`convert` writes one file per pipeline, into the repository it came from:

| platform | where |
| --- | --- |
| GitHub Actions | `.github/workflows/<name>.yml` |
| Azure DevOps Pipelines | `.azure-pipelines/<name>.yml`; you then create a pipeline for it in Azure DevOps |
| GitLab CI/CD | `.gitlab-ci.yml`. With several pipelines in one repository: each in `.gitlab/ci/<name>.yml`, and `.gitlab-ci.yml` starts them all as child pipelines |

The **name** comes from the pipeline: a `Jenkinsfile` is named after its folder (or the
repository), `Jenkinsfile.release` is `release`, a job on a server is its full name
(`orders/build` is `orders-build`), and TeamCity's `settings.kts` is `teamcity`. Two pipelines of
one repository with the same name get `-2`, `-3`.

How the model becomes each platform's file:

| model | GitHub Actions | Azure DevOps | GitLab CI/CD |
| --- | --- | --- | --- |
| push / pull request | `on: push` / `pull_request` | `trigger` / `pr` | GitLab runs on both by default; a job that runs for only some gets `rules:` on `$CI_PIPELINE_SOURCE` |
| schedule | `on: schedule` (UTC) | `schedules` (UTC) | a to-do: a pipeline schedule, made in GitLab |
| parameters | `workflow_dispatch` inputs | `parameters` | `variables:` with a description and options, shown on the Run pipeline form |
| job | a job | a job | a job |
| group of steps (stage) | named steps in the job | named steps in the job | one script section per group, its condition a shell `if` |
| condition | `if:` | `condition:` | `rules:` or a shell `if` |
| after the steps (post) | steps with `always()`, `success()`, `failure()` | steps with `always()`, `succeeded()`, `failed()` | `after_script`, checking `$CI_JOB_STATUS` |
| secret | `${{ secrets.NAME }}` | `$(NAME)`, mapped into each step's `env` | the CI/CD variable `$NAME` |
| runner label | `runs-on: [self-hosted, label]` | `pool: name: label` | `tags: [label]` |
| artifacts | `actions/upload-artifact` | `publish` | `artifacts: paths` |
| Windows steps | `windows-latest`, or your runner | `windows-latest`, or your pool | PowerShell on a runner tagged `windows` |

Stages that ran on one Jenkins agent share a workspace, so they stay together in one job, as
named steps. Only stages with their own agent, and TeamCity build configurations, become jobs of
their own.

### Your files are safe

- `convert` **never overwrites** a file. If any file it would write is there already, it writes
  nothing and stops with exit code 21. `--force` overwrites.
- `--output-dir` writes the files somewhere else first, to look at them. With several
  repositories, each gets its own folder there.
- A step StageTwo cannot convert **fails on purpose** until you replace it. A converted pipeline
  never succeeds with work silently left out.
- StageTwo never commits or pushes.

## Step 5: names on the new platform

Three kinds of names change in a migration: secrets, runners and, with shared libraries, where each library lives.

**Secrets.** Jenkins credentials and TeamCity password parameters become secrets. StageTwo
names them after the credential: `shop-db-url` becomes `SHOP_DB_URL`, upper case, with anything
other than letters and digits as `_`. A user name and password credential becomes two secrets,
`…_USER` and `…_PASSWORD`. To use other names, map them under `[secrets]` in `stagetwo.toml`.
Every file and to-do follows.

**Runners.** A Jenkins label or TeamCity agent name becomes a request for a runner with that
label: on GitHub a self-hosted runner, on Azure DevOps an agent pool of that name, on GitLab a
runner tag. To run on another runner, such as one the platform hosts, map the label under
`[runners.<label>]`, per platform:

- **GitHub**: the value is used as `runs-on`, such as `ubuntu-latest` or a label of your runners.
- **Azure DevOps**: a value that starts with `ubuntu-`, `windows-` or `macos-` is a Microsoft-hosted
  image (`vmImage`); anything else is the name of an agent pool.
- **GitLab**: the value is used as the runner tag.

A mapped label needs no runner to-do any more.

**Libraries.** Map where each shared library lives under `[libraries.<name>]`, per platform, as
described in Shared libraries above.

See [Configuration](configuration.md) for the exact format.

## Step 6: the to-do list

Every note becomes an item on the to-do list. `stagetwo todo` numbers them, for the project's
platform, in plan order. In the desktop app, items of the same sort are grouped: six secrets to
create are one group.

### Help for each item

Every note has a **topic**, such as `secret`, `runner-label`, `upstream` or `jenkins-step:slackSend`.
For each topic and each platform StageTwo has help: what it means there, the steps, a snippet to
start from, a command with your names filled in, and a link to the platform's documentation.
`stagetwo todo --explain N` shows it; in the app, **How to fix** does.

Topics without help of their own fall back to their family, so an unknown Jenkins plugin step
still gets "look for an action, task or component that does the same, or write it as a script",
and then to the note's kind. No item is without help.

### Ticking items off

`stagetwo todo --done N` (or the checkbox in the app) writes the item into `todo.toml`, with who
and when. Commit `todo.toml` and the whole team sees what is done.

An item is matched by its repository, its pipeline and its sentence, not by its number. Numbers
change when pipelines change; the sentence stays. If the pipeline changes so that the sentence
changes (another line, another name), the item is open again: it is a different item.

A repository opened in the app without a project keeps its ticks on that computer only. Make it a
project to share them.

## Fetching from a server (`fetch`)

`stagetwo fetch <address>` reads the jobs of a Jenkins or TeamCity server and saves them as
files. It works out which server it is: Jenkins says so in a header on every answer, and TeamCity
answers on `/app/rest/server`.

- **Jenkins**: every job in every folder, as its `config.xml`, under
  `servers/<host>/jobs/…/config.xml`: the same layout as `JENKINS_HOME/jobs`.
- **TeamCity**: every build configuration, through the REST API, written as TeamCity's own XML
  settings under `servers/<host>/.teamcity/<project>/buildTypes/<id>.xml`. The API gives what the
  build really uses, with its template's settings and its projects' parameters filled in.

The folder becomes a repository of the project, and from then on StageTwo works from those
files, offline. Fetching again replaces the copy; StageTwo first saves into a temporary folder,
so a failure halfway leaves the last copy as it was. It marks the folder with
`stagetwo-server.json`, and refuses to fetch into a folder it did not make.

**Signing in.** With `--user`, the user name and the token go as basic authentication (Jenkins:
the token is an API token of that user). Without `--user`, the token goes as a bearer token
(TeamCity: an access token). The token comes from `STAGETWO_TOKEN`, so it is not in your shell
history, and is used for that one fetch only.

**What it never does.** `fetch` only reads. It does not change the server, and it never sees the
values of secrets: neither server gives them out through these APIs.

## The desktop app

The desktop app does everything the command line does, with the source and the converted file
side by side. It calls the same code, so the results are the same. See
[The desktop app](desktop-app.md).

## Command line in pipelines and scripts

Every command takes `--output-type json`: exactly one JSON object on standard output, and
messages on standard error. Exit codes are stable, so a script can tell a missing folder (10) from
a broken project file (11), an unreachable server (12) and a file that is there already (21). See
the [command reference](commands.md#exit-codes).
