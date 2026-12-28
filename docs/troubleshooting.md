# Troubleshooting and limits

## Finding pipelines

**`No Jenkins or TeamCity pipelines found`**

StageTwo looks for files by name: `Jenkinsfile`, `Jenkinsfile.*`, `*.jenkinsfile`,
`jobs/**/config.xml`, and `.teamcity/` settings. A Jenkinsfile with another name (`build.groovy`,
`ci/pipeline`) is not found: rename it, or copy it to a `Jenkinsfile.<name>`.

Folders for build output and tools are skipped: `.git`, `node_modules`, `build`, `dist`, `target`,
`bin`, `obj`, `.venv`. A pipeline inside one of those is not found.

**A job from the server is not in the plan**

Check what `fetch` said about it:

- *takes its Jenkinsfile from a repository*: the job's pipeline is that repository's Jenkinsfile.
  Clone the repository and `add-repo` it.
- *Not converted: StageTwo does not read these kinds of jobs*: matrix jobs, Maven jobs and other
  job types. Move those by hand.
- Folders are walked; a job in a folder you cannot see with that token is not fetched. Use a token
  of a user who can read every job.

**`Could not be read: …`**

The file is broken, or written in a way StageTwo's reader does not follow. The message says
where. If the pipeline runs on your server and StageTwo cannot read it, please open an issue with
the smallest file that shows it.

## Fetching from a server

**`… refused StageTwo (401)` or `(403)`**

The user or the token is wrong, or the user may not read the jobs.

- Jenkins: pass `--user` with the user the token belongs to, and an **API token** of that user
  (not the password, if your Jenkins signs in through another system). The user needs the
  *Overall/Read* and *Job/ExtendedRead* permissions, to read `config.xml`.
- TeamCity: leave `--user` out, and use an **access token**. The user needs to see the projects.

**`could not reach …`**

The address is wrong, the server is not reachable from your computer (VPN, proxy), or something
else answers on that port. Open the address in a browser on the same computer.

A server with a certificate from your company's own authority: tell StageTwo where that
certificate is, with the environment variable `NODE_EXTRA_CA_CERTS=/path/to/company-ca.pem`.

**`… does not look like a Jenkins or TeamCity server`**

Use the address you open the server on, including its path, for example
`https://ci.example.com/jenkins`. StageTwo recognises Jenkins by the `X-Jenkins` header on its
answers, and TeamCity by `/app/rest/server`.

**`… is there already and was not fetched by StageTwo`**

`fetch` writes into `servers/<host>` unless you pass `--folder`, and refuses a folder with files it
did not make. Choose another folder with `--folder`, or move that one away.

## Converting

**`these files are there already: …; use --force to overwrite them`** (exit code 21)

On purpose: StageTwo never overwrites a file you may have edited. Look at the files, then pass
`--force` to overwrite them, or `--output-dir` to write the new version somewhere else and compare.

**A converted step fails with `Not converted from Jenkinsfile line N`**

Also on purpose. StageTwo could not convert that step, so it put the original in a comment above
it and made the step fail until you replace it. A pipeline never succeeds with work missing.
`stagetwo todo --explain N` says how to do it.

**A schedule runs at the wrong hour**

Jenkins and TeamCity run schedules in the server's time zone. GitHub and Azure DevOps run them in
UTC, and StageTwo keeps the hours as they were. Move the hours by the difference; remember
daylight saving time. GitLab schedules have their own time zone setting.

**The run cannot find a secret**

Secrets are not moved: StageTwo never sees their values. Create each one on the platform, with
the name in the to-do list. If you renamed it in `[secrets]`, convert again, so the files use the
new name.

**A job with an approval runs without waiting** (GitHub)

The job asks for an environment, and GitHub only waits when that environment has required
reviewers. In a private repository, those need a paid GitHub plan: on the free plan GitHub refuses
them (*Please ensure the billing plan supports the required reviewers protection rule*) and the job
runs straight away. Use a paid plan, a public repository, or ask for the approval another way.

**A job waits for a runner that never comes**

The job asks for a runner with the old Jenkins label or TeamCity agent name. Make such a runner
available, or map the label to a runner you have in `[runners]` and convert again.

## The to-do list

**An item I ticked off is open again**

Items are matched by their sentence. When a pipeline changes so that the sentence changes (another
line, another name), it is a different item, and the tick no longer applies. Tick it again if it is
still done.

**The numbers changed**

Numbers follow the order of the plan, so they change when pipelines are added, removed or changed.
Run `stagetwo todo` again before you use a number.

**`… has no stagetwo.toml: run stagetwo init there to keep a to-do list`**

Ticks are kept in the project's `todo.toml`. Make the folder a project with `stagetwo init`.

## Shared libraries

**The files say `OWNER/shop-steps`**

StageTwo does not know where the library lives on the new platform. Set it under
`[libraries.shop-steps]` in `stagetwo.toml`, or on the Mappings screen, and convert again.

**A call is a to-do: "move it into a job of its own"**

A job that calls a library step cannot carry everything a job can. Put the call in a job of its own,
or copy the library step's steps in. What blocks a call:

- GitHub: an approval, a time limit, pipeline or stage variables, an input that reads a variable,
  an agent other than the default, or other steps in the job.
- Azure DevOps: a condition or `dependsOn`, another job that waits for it, an approval, a time limit,
  an agent other than the default, stage variables or the pipeline's secrets. A steps call: a
  condition other than the default, or library scripts that read stage variables or secrets.
- GitLab: a condition (rules), an approval, a time limit, a runner or image other than the default,
  stage variables. A steps call mixed with other steps is copied into the job.
- Every platform: a `dir`, `withEnv`, `withCredentials` or `timeout` around the call (or a stage's
  `options { timeout }`). Move what it sets into the library step, or pass it as an input.

**The calls find no version**

Put the tag (or branch) from the to-do list on the commit that holds the converted library, and
push it.

**`fetch` says a library could not be found**

Global libraries (set in Jenkins' system settings) are not in the API. Clone the library, add it
with `stagetwo add-repo`, and say where it lives under `[libraries.<name>]`. If the server refused a
folder's settings, `fetch` lists the folder: its libraries are not known until you add them by hand.

## The practice server (testbed)

**A port is already in use**

The testbed uses 3000 (Gitea), 18080 (Jenkins) and 14330 (SQL Server). If something else on your
computer has one of them, change the left-hand number of that port in `testbed/compose.yml`.

**Jenkins does not start**

`docker compose -f testbed/compose.yml --profile jenkins logs jenkins` shows why. A mistake in
`jenkins/casc.yaml` or `jenkins/jobs.groovy` stops Jenkins at startup with the line.

**The Windows jobs never run**

On purpose: the testbed has only a Linux agent. The Windows jobs are there to be converted.

## What StageTwo does not do (yet)

- **Move secrets.** It never sees their values. It tells you which to create, and the command.
- **Commit, push or create pipelines** on the new platform. You review the files and commit them.
  On Azure DevOps you create a pipeline for each file; the to-do list says how.
- **Convert plugin steps** it does not know, Groovy code, matrix jobs or TeamCity templates. They
  are kept in the file, marked, with help for each.
- **Convert every part of a shared library.** Steps in `vars/` convert (see Shared libraries in
  [How it works](how-it-works.md)); Groovy classes under `src/`, `libraryResource`, a credential ID
  passed in as a parameter and loops or conditions in the Groovy stay to-dos, and so do calls a
  platform cannot make from a job with an approval, a time limit, variables or other steps.
- **Run the converted pipelines.** Try them on the platform, on a branch or a test repository,
  before you switch over.
- **Put a fetched job's file into the repository it builds.** Jobs fetched from a server are written
  into `servers/<host>/`. The to-do list says which repository each belongs in: move the file there.
- **Recognise every database tool.** Flyway, LiftOff, SqlPackage and sqlcmd are recognised as
  database steps. Others, such as Entity Framework migration bundles, convert as ordinary scripts,
  which work just as well but are not labelled.
- **Read TeamCity settings made only in the UI** that are not in the settings files or the REST
  API's build configuration, such as agent pools. The to-do list reminds you to check them.

Missing something your migration needs? Open an issue on
[GitHub](https://github.com/QuayCity/stagetwo/issues).
