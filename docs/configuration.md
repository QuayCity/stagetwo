# Configuration files

A project has two files, both [TOML](https://toml.io): `stagetwo.toml`, which you write (or let
`init`, `add-repo` and the app write), and `todo.toml`, which StageTwo writes when you tick items
off. Commit both, so your team shares the plan, the names and the progress.

## stagetwo.toml

```toml
# A StageTwo migration project: the repositories to move, and the names chosen for the new platform.

[project]
name = "shop-migration"
# The platform to convert to: github, azure-devops or gitlab.
to = "github"

# The repositories, as folders on this computer: relative to this file, or absolute.
[[repos]]
path = "../shop"

[[repos]]
path = "../billing"
name = "billing-legacy"

[[repos]]
path = "servers/jenkins-example-com"

# Secret names on the new platform, by the Jenkins credential or the TeamCity parameter.
[secrets]
"shop-db-url" = "SHOP_DATABASE_URL"
"shop-sql-user" = "SHOP_DB_USER"
"shop-sql-password" = "SHOP_DB_PASSWORD"

# Runners on the new platform, by Jenkins label or TeamCity agent name.
[runners.windows]
github = "windows-2025"
azure-devops = "windows-latest"
gitlab = "saas-windows-medium-amd64"

[runners.dotnet]
github = "ubuntu-latest"
```

### [project]

| key | | |
| --- | --- | --- |
| `name` | text | The project's name. Default: the folder's name. Shown in the app. |
| `to` | `github`, `azure-devops` or `gitlab` | The platform you move to: the default for `convert` and `todo`. `plan` still shows all three unless you pass `--to`. |

### [[repos]]

One table per repository. Their order is the order of `plan`, `convert` and the to-do list.

| key | | |
| --- | --- | --- |
| `path` | text, required | The repository's folder: relative to `stagetwo.toml`, or absolute. Use forward slashes. |
| `name` | text | Its name in the project, in the output and in `--repo`. Default: the folder's name. When two folders have the same name, the second is called `<name>-2`. |
| `library` | text | For a Jenkins shared library: the name Jenkinsfiles load it by (`@Library('shop-steps')`). Default: the name a fetched server loads it by, when the library's address ends in the repository's name (`…/pipeline-library.git`); else the repository's name. |

Relative paths make the project work on every computer where the repositories are cloned in the
same place, relative to the project. A typical layout:

```text
src/
  shop-migration/      the project
  shop/                [[repos]] path = "../shop"
  billing/             [[repos]] path = "../billing"
```

A repository whose folder is not there is listed as `(not found)` and skipped.

### [secrets]

Secrets on the new platform, by their name in the old one. Without an entry, StageTwo names the
secret itself:

| in the old pipeline | key in `[secrets]` | name StageTwo gives it |
| --- | --- | --- |
| Jenkins `credentials('shop-db-url')`, or a secret text or file credential | `shop-db-url` | `SHOP_DB_URL` |
| Jenkins user name and password credential `shop-sql` | `shop-sql-user` and `shop-sql-password` | `SHOP_SQL_USER` and `SHOP_SQL_PASSWORD` |
| Jenkins SSH key credential `deploy` | `deploy-key` | `DEPLOY_KEY` |
| TeamCity password parameter `env.DB_PASSWORD` | `env.DB_PASSWORD` | `DB_PASSWORD` |
| TeamCity password parameter `nuget.key` | `nuget.key` | `NUGET_KEY` |

StageTwo's own names are upper case, with every run of characters other than letters and digits
as one `_`: a name every platform accepts. Choose your own when your team has a naming scheme, or
when two migrations should share a secret.

Keys with dots or dashes need quotes in TOML: `"shop-db-url" = "…"`. The value is used as is, so
make it a name the platform accepts: GitHub and GitLab want letters, digits and `_`.

The to-do list asks you to create each secret once per pipeline that uses it. The Mappings screen
in the app lists every secret the pipelines use, with the name StageTwo would give it.

### [runners.<label>]

The runner to use for a Jenkins label or TeamCity agent name, per platform. Without an entry, the
job asks for a runner with the label itself, and the to-do list asks you to make one available.

| key | used as |
| --- | --- |
| `github` | `runs-on:`. A GitHub-hosted runner (`ubuntu-latest`, `windows-latest`, `windows-2025`, `macos-latest`) or a label of your own runners. |
| `azure-devops` | A value that starts with `ubuntu-`, `windows-` or `macos-` is a Microsoft-hosted image (`pool: vmImage:`); anything else is the name of an agent pool (`pool: name:`). |
| `gitlab` | The job's runner tag (`tags:`), such as `saas-linux-small-amd64` for GitLab's own runners. |

A label with characters TOML does not allow in a bare key needs quotes: `[runners."build server 2"]`.

Leave a platform out and that platform gets the default: a runner with the label.

### [libraries.<name>]

Where a Jenkins shared library lives on the new platform, per platform. The folder that holds the
library's `vars/` is a `[[repos]]` entry; `<name>` is its `library` key, else its name.

| key | used as |
| --- | --- |
| `github` | The repository that holds the converted steps, as `owner/name`. |
| `azure-devops` | The repository that holds the converted steps. |
| `gitlab` | The project that holds the converted steps. |

```toml
[libraries.shop-steps]
github = "quaycity/shop-steps"
```

Leave a platform out and the to-do list asks you to choose where the converted steps go.
Only `github`, `azure-devops` and `gitlab` are allowed as keys.

### Changing the file

`add-repo`, `remove-repo`, `init`, `fetch` and the app's Repositories and Mappings screens write
`stagetwo.toml` for you. They keep every value, but rewrite the file in a plain layout, so
comments you added may move or go. Edit it by hand as much as you like; StageTwo reads it fresh
for every command.

A mistake in the file (a `to` that is not a platform, a repository without `path`, a runner for a
platform that does not exist) stops every command with exit code 11 and a message that says
which value.

## todo.toml

StageTwo writes this file when you tick an item off, with `stagetwo todo --done N` or in the
app. You do not need to edit it.

```toml
# What has been done by hand, written by StageTwo.

[[done]]
repo = "shop-db"
pipeline = "Jenkinsfile"
note = "Create the secret SHOP_DB_USER: the user name of the Jenkins credential 'shop-sql'."
by = "ana"
on = "2026-10-16"
```

| key | |
| --- | --- |
| `repo` | The repository's name in the project. |
| `pipeline` | The pipeline's path in the repository. |
| `note` | The to-do's sentence, exactly. |
| `by` | Who ticked it off: the user name on that computer. |
| `on` | The date. |

An item counts as done while a `[[done]]` entry matches its repository, pipeline and sentence.
When a pipeline changes so that the sentence changes, the old entry no longer matches and the item
is open again: on purpose, because it is a different thing to do. Old entries do no harm.

When two people tick items off on different branches, both add `[[done]]` tables; a merge
conflict there is resolved by keeping both.

## servers/<host>/stagetwo-server.json

`fetch` writes this next to the jobs it saves:

```json
{
  "server": "jenkins",
  "url": "https://jenkins.example.com",
  "fetched": "2026-10-16T08:12:44.120Z"
}
```

It tells StageTwo that the folder is a copy it may replace. `fetch` refuses to write into a
folder with files that has no such marker, so it never overwrites a folder of yours.

## Files StageTwo writes into your repositories

Only these, and only when you run `convert` (or Write in the app):

| platform | files |
| --- | --- |
| GitHub Actions | `.github/workflows/<pipeline>.yml` |
| Azure DevOps Pipelines | `.azure-pipelines/<pipeline>.yml` |
| GitLab CI/CD | `.gitlab-ci.yml`, and with several pipelines `.gitlab/ci/<pipeline>.yml` |

Each starts with a comment that says which file it was converted from. StageTwo never changes your
old pipeline files, and never overwrites a file without `--force`.
