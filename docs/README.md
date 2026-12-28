# StageTwo documentation

StageTwo moves your pipelines from Jenkins and TeamCity to GitHub Actions, Azure DevOps Pipelines
or GitLab CI/CD. It reads what you have, writes the same pipelines for the new platform, and tells
you, item by item, what is left to do by hand and how.

## Start here

- **[Tutorial: your first migration](tutorial.md)**: a whole migration in an hour, on a practice
  Jenkins on your own computer. From one repository to a project with jobs fetched from the server,
  converted files and a worked-through to-do list.

## Understand it

- **[How StageTwo works](how-it-works.md)**: finding, reading, judging and writing pipelines; what
  converts and what becomes a to-do; names for secrets and runners; the to-do list and its help;
  fetching from a server; what keeps your files safe.

## Look it up

- **[Command reference](commands.md)**: every command and option, with examples, the JSON output
  and the exit codes.
- **[Configuration files](configuration.md)**: `stagetwo.toml`, `todo.toml`, and the files
  StageTwo writes.
- **[The desktop app](desktop-app.md)**: every screen.
- **[Troubleshooting and limits](troubleshooting.md)**: when something does not work, and what
  StageTwo does not do (yet).

## The process at a glance

```text
1. init        a project for the migration                     stagetwo init shop-migration --to github
2. add-repo    the repositories, cloned on your computer       stagetwo add-repo ../shop
3. fetch       the jobs that live on the server                 STAGETWO_TOKEN=… stagetwo fetch https://jenkins.example.com --user ana
4. plan        how far each pipeline converts                   stagetwo plan
5. names       secrets and runners on the new platform          stagetwo.toml: [secrets], [runners]
6. convert     write the files: look first, then for real       stagetwo convert --output-dir ../preview; stagetwo convert
7. todo        what is left, with help for each item            stagetwo todo; stagetwo todo --explain 3; stagetwo todo --done 3
8. commit      the files in each repository, and the project    git commit
```

## Also

- [The practice server](../testbed/README.md): Jenkins with C# projects in containers, to try
  StageTwo on.
- [Contributing](../CONTRIBUTING.md): setting up, running the tests, pull requests.
- [Changes](../CHANGELOG.md): what is new in each release.
