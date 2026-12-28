# Changes

Every release has a section here, `## <version>`, written before it is tagged: the release
workflow publishes that section as the release notes and refuses a tag without one. Keep each list
item on one line, and use only headings, list items and bold.

## 0.1.0

The first release of StageTwo: it moves your pipelines from Jenkins and TeamCity to GitHub Actions, Azure DevOps Pipelines and GitLab CI/CD.

### What it does
- **Reads what you have**: declarative and scripted Jenkinsfiles, Jenkins jobs (config.xml), Jenkins shared libraries, and TeamCity settings in Kotlin and XML.
- **Reads your server too**: stagetwo fetch saves the jobs of a Jenkins or TeamCity server as files, through its API. It only reads.
- **Writes pipelines for three platforms** from the same source: GitHub Actions, Azure DevOps Pipelines and GitLab CI/CD.
- **Never skips a step quietly**: what it cannot convert stays in the pipeline as a marked step, with the original above it, that fails until you have done it.
- **A to-do list with help**: what each item means on your new platform, the steps, a snippet to start from and the commands with your own names.
- **Migration projects**: many repositories in one folder, with the names for secrets and runners and the progress in files you can commit.
- **An overview** of how much work each migration is and how far it is, also as a web page to send, and a diagram of your pipelines.
- **Database steps are recognised**: LiftOff, Flyway, SqlPackage and DACPACs, and sqlcmd.

### Two ways to use it
- **The desktop app** for Windows and Linux: your old pipeline and the new one side by side, the to-do list, the mappings and the overview. The stagetwo command comes with it.
- **The command line**: one file for Windows, Linux and macOS, with JSON output for scripts.

### Good to know
- The programs are not code-signed yet, so Windows can warn the first time you start them.
- There is no desktop app for macOS; the command line works there.
