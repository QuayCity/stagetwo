# The desktop app

The desktop app does what the command line does, with the source and the converted file side by
side, and the to-do list as a checklist with help. It runs the same code as the command line, so
both give the same files and the same to-dos. Use whichever you like, or both on the same project.

## Getting it

Download it from the [Releases page](https://github.com/QuayCity/stagetwo/releases):

| system | file | |
| --- | --- | --- |
| Windows (x64) | `StageTwo-Setup-<version>.exe` | Installs for you only, without administrator rights, and puts the `stagetwo` command on your PATH. Remove it under **Settings > Apps**. |
| Linux (x64) | `StageTwo-<version>-x86_64.AppImage` | `chmod +x` it and run it. |

The setup is not code-signed yet, so Windows SmartScreen can warn the first time: check the file
against `SHA256SUMS` on the same page, then choose **More info > Run anyway**. There is no desktop
app for macOS; the command line works there.

Or run the app from a clone of this repository, with Node.js 24:

```sh
cd apps/desktop
npm ci
npm start
```

`npm run dist` builds an installer for the computer you run it on, into `apps/desktop/release`.

## Start

![The start screen, with New project and Open](images/start.png)

The first screen offers:

- **New project…**: choose a folder and a name. The folder can be empty, or the folder of a
  repository, which then becomes the project's first repository. StageTwo writes
  `stagetwo.toml` there.
- **Open…**: a project folder (with `stagetwo.toml`) or any repository. A repository without a
  project works on its own; you can make it a project later.
- **Recent**: the projects and repositories you opened before.

Several projects can be open at once, as tabs along the top. **+** opens another.

## The sidebar

| | |
| --- | --- |
| **Overview** | how much work each repository is, and how much of it is done |
| **Repositories** | the repositories of the project; the number of them, in a project with several |
| **Pipelines** | every pipeline, and how far it converts |
| **To do** | what is left to do by hand; the number left |
| **Write** | the files to write, and writing them |
| **Mappings** | the names for secrets and runners on the new platform |

The button at the bottom makes the sidebar wide (names and icons) or narrow (icons only). The
app remembers your choice. The bar at the bottom shows the project's folder and the platform you
convert to.

The theme follows your computer's light or dark setting; you can choose one in the corner of the
top bar.

## Overview

![The Overview: per repository, its pipelines, what to rewrite by hand, what to set up, and how much is done](images/overview.png)

How much work each migration is and how far along it is, for the chosen platform: the same
numbers as `stagetwo overview`. One row per repository, with:

- **Pipelines**: how many.
- **Rewrite by hand**: the real work, Groovy code and plugin steps StageTwo did not convert, as
  *3 (2 Groovy, 1 plugin)*.
- **Set up**: everything else on the to-do list, such as secrets, runners and options: quick to do.
- **Done**: how many to-dos are ticked off, *2 of 21*, with a bar.

Jobs read from a Jenkins or TeamCity server get a row each, under their folder (TeamCity: their
project), and each folder has its own totals. Click a folder to fold it.

Click a row to open **To do** with only that repository's items, or only that job's. **Show all**
there shows everything again.

**Export** saves the overview as one HTML page: it opens in any browser, also from an e-mail, and
loads nothing from the web.

## Repositories

![The Repositories screen: the folders of the project, with Fetch from server and Add repository](images/repositories.png)

The folders of the project, each with how many pipelines StageTwo found in it. A folder that is
not on this computer shows as not found.

- **Add repository…** chooses a folder and adds it to `stagetwo.toml`.
- The bin icon on a row takes a repository out of the project. Its folder stays as it is.
- **Fetch from server…** reads the jobs of a Jenkins or TeamCity server, as
  [`stagetwo fetch`](commands.md#fetch) does:
  - **Server**: the address you open it on, such as `https://jenkins.example.com`.
  - **User**: for Jenkins, the user the API token belongs to. Leave it empty for TeamCity.
  - **API token**: used for this fetch only. The app does not keep it.

  The result says how many jobs were saved, which jobs take their Jenkinsfile from a repository
  (add those repositories), and which kinds of job were skipped.

A repository opened on its own has a button to make it a project, so you can add more
repositories and share the to-do list.

## Pipelines

![The Pipelines screen: every pipeline with its source, stages, database tools and a status per platform](images/pipelines.png)

Every pipeline of every repository, with its format, its stages or builds, the database tools it
calls, and its status for each platform: **converted**, **partly converted** or **by hand**.
[How it works](how-it-works.md#step-3-judging-plan) explains them.

Click a pipeline to open it.

**Diagram**, at the top, shows the same pipelines as a picture: a card per pipeline with its jobs
(each after the ones it waits for), and arrows from a pipeline to the ones that run after it
(solid) or take its files (dashed). Pipelines linked to none are in a grid below. `stagetwo graph`
gives the same picture as Mermaid, for a README or a wiki.

![The Pipelines screen as a diagram: a card per pipeline with its jobs](images/diagram.png)

## A pipeline

![A pipeline: the Jenkinsfile on the left, the GitHub Actions workflow on the right, its to-dos below](images/pipeline.png)

The original on the left, the converted file on the right, for the platform chosen at the top.
Change the platform there to see the same pipeline for another one. The choice holds for the whole
project: the To do and Write screens use it too.

Lines that need a hand are marked on both sides. Click a marked line in the converted file and the
original scrolls to the line it came from. Below the files, the pipeline's to-do list, with **How
to fix** for each item.

## To do

![To do by hand: grouped items with checkboxes, each with its pipeline, its line and How to fix](images/todo.png)

Everything left to do by hand, over all repositories, for the chosen platform. As on the command
line, it is split in two:

- **In the written files**: things to fix in the converted files.
- **On the new platform**: things to set up there, such as secrets and runners.

Items of the same sort are one group: six secrets to create are one group, *Create the secrets,
6 of 6 left*, with a checkbox for each.

**How to fix** (or **How to fix these**, for a group) opens the help for the platform:

- what it means on that platform,
- the steps, in order,
- a snippet to start from,
- the commands, with the real names filled in: for six secrets, all six `gh secret set` lines,
- a link to the platform's documentation, which opens in your browser.

The copy buttons copy a snippet or the commands. The copy button on a secret copies its name.

Each item shows its pipeline and the line it came from: click the line to open the pipeline there.

Opened from a row of the **Overview**, the list shows only that repository or job, and says so
under the title; **Show all** shows the whole list again.

Tick an item off when it is done. In a project the tick goes into `todo.toml`, with who and when,
so the team sees it once you commit. A repository opened on its own keeps its ticks on this
computer only, and says so.

## Write

![The Write screen: the files to write per repository, and Write 7 files](images/write.png)

The files `convert` would write for the chosen platform, per repository: new, or there already.

- **Compare** shows what writing would change in a file that is there already.
- **Write N files** writes them into the repositories. If some are there already, the button stays
  off until you tick **Overwrite them with the converted version**.

Nothing is committed: look at the files in your editor, then commit them yourself.

## Mappings

![Mappings: the name of each secret and runner on the new platform](images/mappings.png)

Every secret, runner label and shared library the project's pipelines use, with the name StageTwo
gives it on the new platform. Type another name to change it, and **Save**: that writes the `[secrets]`,
`[runners]` and `[libraries]` tables of `stagetwo.toml`, and every file and to-do follows.

- **Secrets**: one row per credential or password parameter. Empty means StageTwo's own name,
  shown in grey.
- **Runners**: one row per label, with a column per platform. Empty means a runner with the label
  itself. A hosted runner's name, such as `ubuntu-latest`, runs the job there.
- **Libraries**: one row per shared library, with a column per platform for where the converted
  library lives (`owner/repository` on GitHub, `project/repository` on Azure DevOps,
  `group/project` on GitLab). Empty means the files say `OWNER/<library>` and a to-do asks for it.

Mappings belong to a project. A repository opened on its own asks you to make it a project first.

## Keyboard and screen readers

Everything works with the keyboard: Tab moves between controls, the arrow keys move within the
platform picker, Enter and Space press buttons and tick items. Every control has a label for
screen readers, and the app is tested with an accessibility checker on each screen.
