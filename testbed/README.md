# Testbed

Build servers in containers, with C# projects set up the way teams really have them, to try
StageTwo on. Everything runs on your machine; nothing here is used in production.

```bash
./up.sh jenkins     # start, push the sample repositories, run the first builds
./down.sh           # stop; ./down.sh --volumes also deletes the data
```

The first start builds the images and takes a few minutes. Running `./up.sh` again is safe: it
pushes the repositories again and starts new builds.

| | address | sign in |
| --- | --- | --- |
| Jenkins | http://localhost:18080 | admin / stagetwo |
| Gitea | http://localhost:3000 | stagetwo / stagetwo |
| SQL Server | localhost,14330 | sa / Testbed!2026 |

The ports are unusual on purpose: 8080 and 1433 are often taken by something else. Set
`GITEA_PASSWORD`, `JENKINS_ADMIN_PASSWORD`, `MSSQL_SA_PASSWORD` or `DEPLOY_TOKEN` to use other
passwords. It uses about 3 GB of memory, more while it builds.

## Try StageTwo on it

`up.sh` makes a Jenkins API token and saves it in `.jenkins-token`.

```bash
stagetwo init my-migration --to github
cd my-migration
STAGETWO_TOKEN=$(cat ../testbed/.jenkins-token) stagetwo fetch http://localhost:18080 --user admin
stagetwo plan
```

The test that does this and checks the result:

```bash
cd packages/stagetwo
STAGETWO_TESTBED=1 node --test test/testbed.test.ts
```

## What is in it

The repositories in `repos/` are pushed to Gitea at every start.

| project | on Jenkins | what it covers |
| --- | --- | --- |
| hello-api | `apps/hello-api`, multibranch | One Jenkinsfile: restore, build, test, publish. The `feature/shout` branch fails its tests on purpose. |
| orders | `orders/build`, `orders/test`, `orders/deploy` | Three jobs with the script in the job, chained by upstream triggers; deploy fetches the build with copyArtifacts and production waits for an approval. |
| orders | `orders/nightly` | A declarative pipeline with the folder's shared library (`orders-steps`, from `pipeline-library`): its steps build, test and tell the team. |
| shop-db | `shop/shop-db` | An application with EF Core migrations: a migrations bundle, run against SQL Server with a stored credential, then deploy. |
| shop-db | `shop/reporting-db` | The older half of the same database: a folder of SQL scripts run by sqlcmd from a freestyle job. |
| legacy-billing | `legacy/billing` | .NET Framework 4.8 with packages.config: a freestyle job with NuGet restore, the MSBuild plugin, a mailer and a downstream job, for a Windows machine that is never online. |
| orders | `legacy/nightly-scripted` | A scripted pipeline with a shared library (`pipeline-library`), stash, parallel and Groovy loops. |
| legacy-billing | `legacy/billing-matrix` | A matrix job, which StageTwo does not convert. |
| | `legacy/archive/old-installer` | A disabled WiX installer job in a nested folder. |

The jobs are defined in [jenkins/jobs.groovy](jenkins/jobs.groovy) (Job DSL) and Jenkins itself
in [jenkins/casc.yaml](jenkins/casc.yaml), so a new start gives the same server.

The agent runs Linux with the .NET 8 SDK and sqlcmd. The jobs for Windows stay in the queue: they
are there to be converted, not to run. Deploying copies files into the `deploy` volume.
