// How to fix a to-do, per platform: what it means there, the steps, a snippet to start from, a
// command to copy and where the platform's documentation explains it. The CLI (todo --explain) and
// the desktop app show the same text. Notes say which help they need by their topic; a topic
// without its own entry falls back to its family (any Jenkins step), then to the note's kind.
// No Node imports: the app's window loads this file too.

import type { Note, NoteKind } from './model.ts'
import type { TargetId } from './targets.ts'

export type Help = {
  /** a heading for one to-do of this sort, or for several together */
  title: string
  /** what it means on this platform, in a sentence or two */
  text: string
  steps?: string[]
  snippet?: { label: string; code: string }
  /** a command with the real names filled in */
  command?: string
  docs?: { label: string; url: string }
}

type Body = Omit<Help, 'title'>
type Entry = { title: string; help: (n: Note) => Record<TargetId, Body> }

const GH = 'https://docs.github.com/en/actions'
const AZ = 'https://learn.microsoft.com/en-us/azure/devops/pipelines'
const GL = 'https://docs.gitlab.com/ci'

const docs = (label: string, url: string) => ({ label, url })

// What a note is about, from its sentence: the readers put the names in it.
const secretName = (n: Note) => /secret ([A-Z0-9_]+)/.exec(n.what)?.[1] ?? 'NAME'
const label = (n: Note) => n.subject ?? /'([^']+)'/.exec(n.what)?.[1] ?? 'LABEL'
const upstream = (n: Note) => /starts when (\S+) finishes|needs (\S+) first/.exec(n.what)?.slice(1).find(Boolean) ?? 'the other pipeline'
const stepName = (n: Note) => n.topic?.split(':')[1] ?? /'([^']+)'/.exec(n.what)?.[1] ?? 'this step'
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'pipeline'

const mapRunner = (l: string, t: TargetId, runner: string) => ({ label: `Or map the label in stagetwo.toml (or on the Mappings screen)`, code: `[runners.${/^[\w-]+$/.test(l) ? l : JSON.stringify(l)}]\n${t} = "${runner}"` })

const TOPICS: Record<string, Entry> = {
  secret: {
    title: 'Create the secrets',
    help: (n) => {
      const s = secretName(n)
      const rename = 'To give it another name, map the credential under [secrets] in stagetwo.toml, or on the Mappings screen, and convert again.'
      return {
        github: {
          text: `The workflow reads it as \${{ secrets.${s} }}. ${rename}`,
          steps: ['Open the repository on GitHub: Settings, Secrets and variables, Actions.', `New repository secret: name ${s}, and the value from the old server.`],
          command: `gh secret set ${s}`,
          docs: docs('Using secrets in GitHub Actions', `${GH}/how-tos/write-workflows/choose-what-workflows-do/use-secrets`),
        },
        'azure-devops': {
          text: `The pipeline reads it as $(${s}), and each script step gets it in its env. ${rename}`,
          steps: ['Open the pipeline: Edit, Variables, New variable.', `Name ${s}, the value from the old server, and tick Keep this value secret.`, 'For a secret several pipelines share: a variable group under Pipelines, Library.'],
          command: `az pipelines variable create --pipeline-name <pipeline> --name ${s} --secret true --value <value>`,
          docs: docs('Set secret variables', `${AZ}/process/set-secret-variables`),
        },
        gitlab: {
          text: `Jobs read it as $${s}. ${rename}`,
          steps: ['Open the project: Settings, CI/CD, Variables, Add variable.', `Key ${s}, the value from the old server, and tick Mask variable.`, 'Tick Protect variable only if just protected branches may use it.'],
          command: `glab variable set ${s} --masked --value <value>`,
          docs: docs('CI/CD variables', `${GL}/variables/`),
        },
      }
    },
  },

  'secret-file': {
    title: 'Write secret files in the step',
    help: () => ({
      github: {
        text: 'A secret is a value, not a file. Write it to a file in the step that needs it.',
        snippet: { label: 'In the step', code: '- run: |\n    printf \'%s\' "$KEY" > key.pem\n    chmod 600 key.pem\n  env:\n    KEY: ${{ secrets.MY_KEY }}' },
        docs: docs('Using secrets in GitHub Actions', `${GH}/how-tos/write-workflows/choose-what-workflows-do/use-secrets`),
      },
      'azure-devops': {
        text: 'Upload the file as a secure file (Pipelines, Library, Secure files) and download it in the job.',
        snippet: { label: 'In the job', code: '- task: DownloadSecureFile@1\n  name: key\n  inputs:\n    secureFile: key.pem\n- script: ssh -i "$(key.secureFilePath)" deploy@server' },
        docs: docs('Use secure files', `${AZ}/library/secure-files`),
      },
      gitlab: {
        text: 'Add the CI/CD variable with the type File: GitLab writes the value to a file and the variable holds its path.',
        snippet: { label: 'In the script', code: 'script:\n  - ssh -i "$MY_KEY" deploy@server' },
        docs: docs('File type variables', `${GL}/variables/#use-file-type-cicd-variables`),
      },
    }),
  },

  'password-parameter': {
    title: 'Make password inputs secrets',
    help: () => ({
      github: { text: 'Workflow inputs are shown in the run, in plain text. Remove the input and use a repository secret instead.', docs: docs('Using secrets in GitHub Actions', `${GH}/how-tos/write-workflows/choose-what-workflows-do/use-secrets`) },
      'azure-devops': { text: 'Parameters are shown in the run. Remove it and use a secret variable instead.', docs: docs('Set secret variables', `${AZ}/process/set-secret-variables`) },
      gitlab: { text: 'Pipeline inputs are shown in the pipeline. Remove it and use a masked CI/CD variable instead.', docs: docs('CI/CD variables', `${GL}/variables/`) },
    }),
  },

  'credential-binding': {
    title: 'Pass the credentials',
    help: () => ({
      github: { text: 'Create a secret for each value and pass it to the step in env:.', snippet: { label: 'In the step', code: 'env:\n  DB_PASSWORD: ${{ secrets.DB_PASSWORD }}' }, docs: docs('Using secrets in GitHub Actions', `${GH}/how-tos/write-workflows/choose-what-workflows-do/use-secrets`) },
      'azure-devops': { text: 'Create a secret variable for each value and map it into the step: secrets are not in the environment until you do.', snippet: { label: 'In the step', code: 'env:\n  DB_PASSWORD: $(DB_PASSWORD)' }, docs: docs('Set secret variables', `${AZ}/process/set-secret-variables`) },
      gitlab: { text: 'Create a masked CI/CD variable for each value: jobs have them in their environment.', docs: docs('CI/CD variables', `${GL}/variables/`) },
    }),
  },

  'runner-label': {
    title: 'Make runners available',
    help: (n) => {
      const l = label(n)
      return {
        github: {
          text: `The job asks for runs-on: [self-hosted, ${l}]: a machine of your own with that label. Or run it on a machine GitHub hosts.`,
          steps: ['Settings, Actions, Runners, New self-hosted runner, and follow the steps on the machine.', `Give the runner the label ${l}.`],
          snippet: mapRunner(l, 'github', 'ubuntu-latest'),
          docs: docs('About self-hosted runners', `${GH}/concepts/runners/self-hosted-runners`),
        },
        'azure-devops': {
          text: `The job asks for the agent pool ${l}. Make that pool with agents of your own, or run it on a machine Microsoft hosts.`,
          steps: [`Project settings, Agent pools, Add pool: self-hosted, named ${l}.`, 'New agent, and follow the steps on the machine.'],
          snippet: mapRunner(l, 'azure-devops', 'ubuntu-latest'),
          docs: docs('Azure Pipelines agents', `${AZ}/agents/agents`),
        },
        gitlab: {
          text: `The job has tags: [${l}]: only a runner with that tag picks it up. Or run it on a runner GitLab hosts.`,
          steps: ['Settings, CI/CD, Runners, New project runner.', `Tags: ${l}. Then register the runner on the machine with the command GitLab shows.`],
          snippet: mapRunner(l, 'gitlab', 'saas-linux-small-amd64'),
          docs: docs('Tags', `${GL}/yaml/#tags`),
        },
      }
    },
  },

  'agent-requirement': {
    title: 'Make runners available',
    help: (n) => {
      const r = TOPICS['runner-label'].help({ ...n, subject: 'LABEL' })
      const why = 'TeamCity chose agents by a requirement; the new platform chooses runners by label. Pick a label for agents that meet it.'
      return { github: { ...r.github, text: why }, 'azure-devops': { ...r['azure-devops'], text: why }, gitlab: { ...r.gitlab, text: why } }
    },
  },

  agent: {
    title: 'Choose where the job runs',
    help: () => ({
      github: { text: 'Choose a runner with runs-on:, and an image with container: when the job needs one.', snippet: { label: 'In the job', code: 'runs-on: ubuntu-latest\ncontainer: mcr.microsoft.com/dotnet/sdk:8.0' }, docs: docs('Running jobs in a container', `${GH}/how-tos/write-workflows/choose-where-workflows-run/run-jobs-in-a-container`) },
      'azure-devops': { text: 'Choose an agent with pool:, and an image with container: when the job needs one.', snippet: { label: 'In the job', code: 'pool:\n  vmImage: ubuntu-latest\ncontainer: mcr.microsoft.com/dotnet/sdk:8.0' }, docs: docs('Container jobs', `${AZ}/process/container-phases`) },
      gitlab: { text: 'Choose the image with image:, and a runner with tags: when it needs a particular one.', snippet: { label: 'In the job', code: 'image: mcr.microsoft.com/dotnet/sdk:8.0' }, docs: docs('image', `${GL}/yaml/#image`) },
    }),
  },

  'windows-runner': {
    title: 'Make a Windows runner available',
    help: () => {
      const gitlab = { text: 'The Windows jobs have tags: [windows]. Register a Windows runner with that tag, or use one GitLab hosts.', snippet: mapRunner('windows', 'gitlab', 'saas-windows-medium-amd64'), docs: docs('Install GitLab Runner on Windows', 'https://docs.gitlab.com/runner/install/windows/') }
      return { github: gitlab, 'azure-devops': gitlab, gitlab }
    },
  },

  image: {
    title: 'Add an image',
    help: () => {
      const gitlab = { text: "A job without image: runs in the runner's default image, which may not have your tools. Name one for all jobs, or per job.", snippet: { label: 'At the top of the file', code: 'default:\n  image: mcr.microsoft.com/dotnet/sdk:8.0' }, docs: docs('image', `${GL}/yaml/#image`) }
      return { github: gitlab, 'azure-devops': gitlab, gitlab }
    },
  },

  images: {
    title: 'Split jobs by image',
    help: () => ({
      github: { text: 'A job runs in one container. Put the steps that need another image in a job of their own.', docs: docs('Running jobs in a container', `${GH}/how-tos/write-workflows/choose-where-workflows-run/run-jobs-in-a-container`) },
      'azure-devops': { text: 'A job runs in one container. Put the steps that need another image in a job of their own.', docs: docs('Container jobs', `${AZ}/process/container-phases`) },
      gitlab: { text: 'A job runs in one image. Put the steps that need another image in a job of their own, with its own image:.', docs: docs('image', `${GL}/yaml/#image`) },
    }),
  },

  'schedule-time-zone': {
    title: 'Check the schedule times',
    help: () => ({
      github: { text: 'Schedules on GitHub run in UTC. If the old server ran at 02:00 in Amsterdam, that is 00:00 or 01:00 UTC, depending on daylight saving time.', steps: ["Find the old server's time zone.", 'Change the hour in on: schedule: cron.'], docs: docs('The schedule event', `${GH}/reference/workflows-and-actions/events-that-trigger-workflows#schedule`) },
      'azure-devops': { text: 'Schedules in Azure Pipelines run in UTC. If the old server ran at 02:00 in Amsterdam, that is 00:00 or 01:00 UTC, depending on daylight saving time.', steps: ["Find the old server's time zone.", 'Change the hour in schedules: cron.'], docs: docs('Scheduled triggers', `${AZ}/process/scheduled-triggers`) },
      gitlab: { text: "A GitLab pipeline schedule has its own time zone. Choose the old server's time zone when you make the schedule, and keep the hours.", docs: docs('Scheduled pipelines', `${GL}/pipelines/schedules/`) },
    }),
  },

  schedule: {
    title: 'Write the schedules',
    help: () => ({
      github: { text: 'StageTwo could not read this schedule. Write it as a cron line with five fields; H (Jenkins picks a minute) is not allowed.', snippet: { label: 'In the workflow', code: 'on:\n  schedule:\n    - cron: "15 2 * * 1-5"' }, docs: docs('The schedule event', `${GH}/reference/workflows-and-actions/events-that-trigger-workflows#schedule`) },
      'azure-devops': { text: 'StageTwo could not read this schedule. Write it as a cron line with five fields; H (Jenkins picks a minute) is not allowed.', snippet: { label: 'In the pipeline', code: 'schedules:\n  - cron: "15 2 * * 1-5"\n    branches:\n      include: [main]' }, docs: docs('Scheduled triggers', `${AZ}/process/scheduled-triggers`) },
      gitlab: { text: 'StageTwo could not read this schedule. Make a pipeline schedule with a cron line of five fields; H (Jenkins picks a minute) is not allowed.', docs: docs('Scheduled pipelines', `${GL}/pipelines/schedules/`) },
    }),
  },

  'pipeline-schedule': {
    title: 'Make the pipeline schedules',
    help: (n) => {
      const cron = /cron '([^']+)'/.exec(n.what)?.[1]
      const gitlab = { text: 'A GitLab schedule is a setting of the project, not part of the file.', steps: ['Build, Pipeline schedules, New schedule.', `Interval pattern: ${cron ?? 'the cron line'}, the time zone of the old server, and the branch.`], docs: docs('Scheduled pipelines', `${GL}/pipelines/schedules/`) }
      return { github: gitlab, 'azure-devops': gitlab, gitlab }
    },
  },

  trigger: {
    title: 'Add the triggers',
    help: () => ({
      github: { text: 'Find the event that starts the workflow the same way, and add it under on:.', docs: docs('Events that trigger workflows', `${GH}/reference/workflows-and-actions/events-that-trigger-workflows`) },
      'azure-devops': { text: 'Add it as trigger:, pr:, schedules: or a pipeline resource, whichever starts it the same way.', docs: docs('Triggers', `${AZ}/build/triggers`) },
      gitlab: { text: 'Pipelines start on push, merge requests, schedules and API calls; rules: choose which. Add the rule that starts it the same way.', docs: docs('Choose when to run jobs', `${GL}/jobs/job_rules/`) },
    }),
  },

  'job-triggers': {
    title: 'Copy the triggers from the job',
    help: (n) => {
      const t = TOPICS.trigger.help(n)
      const why = 'On Jenkins, a job can have triggers of its own, outside the Jenkinsfile. Open the job (Configure, Build Triggers) and add the same triggers to the file.'
      return { github: { ...t.github, text: why }, 'azure-devops': { ...t['azure-devops'], text: why }, gitlab: { ...t.gitlab, text: why } }
    },
  },

  upstream: {
    title: 'Start pipelines after each other',
    help: (n) => {
      const up = upstream(n)
      const join = 'The simplest is often one pipeline: the jobs of both, the later ones needing the earlier.'
      return {
        github: {
          text: `${join} Or start this workflow when ${up} finishes, as below. That works for workflows on the default branch.`,
          snippet: { label: 'In this workflow', code: `on:\n  workflow_run:\n    workflows: [${plain(up)}]\n    types: [completed]\njobs:\n  build:\n    if: github.event.workflow_run.conclusion == 'success'` },
          docs: docs('The workflow_run event', `${GH}/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run`),
        },
        'azure-devops': {
          text: `${join} Or start this pipeline when ${up} finishes, with a pipeline resource. source is the name you gave that pipeline in Azure DevOps.`,
          snippet: { label: 'In this pipeline', code: `resources:\n  pipelines:\n    - pipeline: upstream\n      source: ${plain(up)}\n      trigger: true` },
          docs: docs('Pipeline triggers', `${AZ}/process/pipeline-triggers`),
        },
        gitlab: {
          text: `${join} Or let ${up} start this one at its end, with a trigger job in that pipeline.`,
          snippet: { label: `In the pipeline of ${up}`, code: `start-next:\n  stage: .post\n  trigger:\n    project: my-group/my-project\n    branch: main` },
          docs: docs('Downstream pipelines', `${GL}/pipelines/downstream_pipelines/`),
        },
      }
    },
  },

  downstream: {
    title: 'Start the next pipelines',
    help: () => ({
      github: { text: 'Start the other workflow from this one: call it as a reusable workflow, or let it listen for this one with workflow_run.', snippet: { label: 'As a job in this workflow', code: 'deploy:\n  needs: build\n  uses: ./.github/workflows/deploy.yml\n  secrets: inherit' }, docs: docs('Reusing workflows', `${GH}/how-tos/reuse-automations/reuse-workflows`) },
      'azure-devops': { text: 'Let the other pipeline start when this one finishes, with a pipeline resource in that pipeline.', snippet: { label: 'In the other pipeline', code: 'resources:\n  pipelines:\n    - pipeline: upstream\n      source: this-pipeline\n      trigger: true' }, docs: docs('Pipeline triggers', `${AZ}/process/pipeline-triggers`) },
      gitlab: { text: 'Start the other pipeline with a trigger job at the end of this one.', snippet: { label: 'In this pipeline', code: 'start-deploy:\n  stage: .post\n  trigger:\n    project: my-group/deploy\n    branch: main' }, docs: docs('Downstream pipelines', `${GL}/pipelines/downstream_pipelines/`) },
    }),
  },

  'separate-jobs': {
    title: 'Pass files between jobs',
    help: () => ({
      github: { text: 'Each job starts on a clean machine. Upload what a later job needs, and download it there.', snippet: { label: 'In the jobs', code: '# in the job that makes it\n- uses: actions/upload-artifact@v7\n  with:\n    name: build\n    path: out/\n# in the job that needs it (needs: build)\n- uses: actions/download-artifact@v7\n  with:\n    name: build\n    path: out/' }, docs: docs('Storing workflow data as artifacts', `${GH}/tutorials/store-and-share-data`) },
      'azure-devops': { text: 'Each job starts on a clean machine. Publish what a later job needs, and download it there.', snippet: { label: 'In the jobs', code: '# in the job that makes it\n- publish: out\n  artifact: build\n# in the job that needs it (dependsOn)\n- download: current\n  artifact: build' }, docs: docs('Pipeline artifacts', `${AZ}/artifacts/pipeline-artifacts`) },
      gitlab: { text: 'Each job starts clean. List what a later job needs as artifacts:; jobs in later stages download them.', snippet: { label: 'In the job that makes it', code: 'artifacts:\n  paths:\n    - out/' }, docs: docs('Job artifacts', `${GL}/jobs/job_artifacts/`) },
    }),
  },

  'artifact-dependency': {
    title: 'Fetch the files of the other pipeline',
    help: () => ({
      github: { text: 'Upload the files in the workflow that makes them, and download them from that run here. Across workflows this needs the run id and a token.', snippet: { label: 'In this workflow', code: '- uses: actions/download-artifact@v7\n  with:\n    name: build\n    run-id: ${{ github.event.workflow_run.id }}\n    github-token: ${{ github.token }}' }, docs: docs('Downloading artifacts', `${GH}/tutorials/store-and-share-data`) },
      'azure-devops': { text: 'Publish the files in the pipeline that makes them, and download them here from its latest run.', snippet: { label: 'In this pipeline', code: '- task: DownloadPipelineArtifact@2\n  inputs:\n    buildType: specific\n    project: $(System.TeamProjectId)\n    definition: build-pipeline\n    buildVersionToDownload: latest\n    artifactName: build' }, docs: docs('Download pipeline artifacts', `${AZ}/artifacts/pipeline-artifacts`) },
      gitlab: { text: 'Keep the files as artifacts in the pipeline that makes them, and fetch them with needs:project (GitLab Premium), or join the pipelines into one.', snippet: { label: 'In this job', code: 'needs:\n  - project: my-group/build\n    job: build\n    ref: main\n    artifacts: true' }, docs: docs('needs:project', `${GL}/yaml/#needsproject`) },
    }),
  },

  stash: {
    title: 'Pass files between jobs',
    help: (n) => TOPICS['separate-jobs'].help(n),
  },

  artifacts: {
    title: 'Keep the reports',
    help: () => ({
      github: { text: 'Upload the report as an artifact; it can be downloaded from the run.', snippet: { label: 'A step', code: '- uses: actions/upload-artifact@v7\n  if: always()\n  with:\n    name: report\n    path: reports/' }, docs: docs('Storing workflow data as artifacts', `${GH}/tutorials/store-and-share-data`) },
      'azure-devops': { text: 'Publish the report as a pipeline artifact.', snippet: { label: 'A step', code: '- publish: reports\n  artifact: report\n  condition: always()' }, docs: docs('Pipeline artifacts', `${AZ}/artifacts/pipeline-artifacts`) },
      gitlab: { text: 'Keep the report as an artifact, or publish a site with GitLab Pages.', snippet: { label: 'In the job', code: 'artifacts:\n  when: always\n  paths:\n    - reports/' }, docs: docs('Job artifacts', `${GL}/jobs/job_artifacts/`) },
    }),
  },

  'test-results': {
    title: 'Publish the test results',
    help: () => ({
      github: { text: 'GitHub has no built-in test report. Upload the result files as an artifact, or use a test report action from the Marketplace.', snippet: { label: 'A step after the tests', code: '- uses: dorny/test-reporter@v1\n  if: always()\n  with:\n    name: Tests\n    path: TestResults/*.xml\n    reporter: java-junit' }, docs: docs('Test report actions on the Marketplace', 'https://github.com/marketplace?type=actions&query=test+report') },
      'azure-devops': { text: 'Publish the results with the PublishTestResults task: they show on the Tests tab of the run.', snippet: { label: 'A step after the tests', code: '- task: PublishTestResults@2\n  condition: always()\n  inputs:\n    testResultsFormat: JUnit\n    testResultsFiles: "**/TestResults/*.xml"' }, docs: docs('PublishTestResults@2', 'https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/publish-test-results-v2') },
      gitlab: { text: 'Add the result files as a JUnit report: they show in the pipeline and in merge requests.', snippet: { label: 'In the test job', code: 'artifacts:\n  when: always\n  reports:\n    junit: TestResults/*.xml' }, docs: docs('Unit test reports', `${GL}/testing/unit_test_reports/`) },
    }),
  },

  approval: {
    title: 'Ask for approval',
    // subject: the environment StageTwo already gave the job; without one, how to add it by hand.
    help: (n) => {
      const env = n.subject
      const name = env ?? 'production'
      const done = env ? `The converted job already asks for the environment '${env}'. ` : ''
      return {
        github: {
          text: `${done}An approval is an environment with required reviewers: the job waits until one of them approves. In a private repository, required reviewers need a paid GitHub plan; on the free plan GitHub refuses them and the job does not wait.`,
          steps: [`Settings, Environments, New environment: ${name}.`, 'Tick Required reviewers and add the people or teams.', ...(env ? [] : ['Give the deploy job that environment.'])],
          ...(env ? {} : { snippet: { label: 'In the deploy job', code: 'deploy:\n  environment: production' } }),
          docs: docs('Deployment environments', `${GH}/how-tos/deploy/configure-and-manage-deployments/manage-environments`),
        },
        'azure-devops': {
          text: `${done}An approval is a check on an environment: a deployment job to it waits until someone approves.`,
          steps: [`Pipelines, Environments, New environment: ${name}.`, 'Approvals and checks, Approvals, and add the people or groups.', ...(env ? [] : ['Make the deploy job a deployment job to that environment.'])],
          ...(env ? {} : { snippet: { label: 'The deploy job', code: '- deployment: deploy\n  environment: production\n  strategy:\n    runOnce:\n      deploy:\n        steps:\n          - script: ./deploy.sh' } }),
          docs: docs('Approvals and checks', `${AZ}/process/approvals`),
        },
        gitlab: {
          text: `${env ? `The converted job is manual, with the environment '${env}': it waits until someone starts it. ` : 'A manual job waits until someone starts it. '}With a protected environment (GitLab Premium), only the people you choose can.`,
          ...(env ? { steps: [`Operate, Environments: protect ${env}, and choose who may deploy.`] } : { snippet: { label: 'The deploy job', code: 'deploy:\n  stage: deploy\n  environment: production\n  when: manual\n  script:\n    - ./deploy.sh' } }),
          docs: docs('Deployment approvals', `${GL}/environments/deployment_approvals/`),
        },
      }
    },
  },

  timeout: {
    title: 'Set the time limits',
    help: () => ({
      github: { text: 'A job or a step can have a time limit in minutes.', snippet: { label: 'On the job, or on a step', code: 'timeout-minutes: 30' }, docs: docs('timeout-minutes', `${GH}/reference/workflows-and-actions/workflow-syntax#jobsjob_idtimeout-minutes`) },
      'azure-devops': { text: 'A job or a step can have a time limit in minutes.', snippet: { label: 'On the job, or on a step', code: 'timeoutInMinutes: 30' }, docs: docs('Timeouts', `${AZ}/process/phases#timeouts`) },
      gitlab: { text: 'A job can have a time limit.', snippet: { label: 'On the job', code: 'timeout: 30 minutes' }, docs: docs('timeout', `${GL}/yaml/#timeout`) },
    }),
  },

  retry: {
    title: 'Try steps again',
    help: () => ({
      github: { text: 'Steps have no retry setting. Repeat the command in the script, or re-run failed jobs from the run.', snippet: { label: 'In the script', code: 'for i in 1 2 3; do ./flaky-step.sh && break; sleep 10; done' }, docs: docs('Re-running workflows and jobs', `${GH}/how-tos/manage-workflow-runs/re-run-workflows-and-jobs`) },
      'azure-devops': { text: 'A step can try again by itself when it fails.', snippet: { label: 'On the step', code: 'retryCountOnTaskFailure: 2' }, docs: docs('Task types and usage', `${AZ}/process/tasks#number-of-retries-if-task-failed`) },
      gitlab: { text: 'A job can try again by itself when it fails.', snippet: { label: 'On the job', code: 'retry: 2' }, docs: docs('retry', `${GL}/yaml/#retry`) },
    }),
  },

  concurrency: {
    title: 'Run one at a time',
    help: () => ({
      github: { text: 'Runs in the same concurrency group wait for each other.', snippet: { label: 'In the workflow or the job', code: 'concurrency:\n  group: deploy-production\n  cancel-in-progress: false' }, docs: docs('Control the concurrency', `${GH}/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency`) },
      'azure-devops': { text: 'An Exclusive lock check on an environment lets one run deploy to it at a time.', steps: ['Pipelines, Environments, the environment, Approvals and checks, Exclusive lock.'], docs: docs('Exclusive lock', `${AZ}/process/approvals#exclusive-lock`) },
      gitlab: { text: 'Jobs in the same resource group run one at a time.', snippet: { label: 'On the job', code: 'resource_group: production' }, docs: docs('resource_group', `${GL}/yaml/#resource_group`) },
    }),
  },

  retention: {
    title: 'Set how long runs are kept',
    help: () => ({
      github: { text: 'How long logs and artifacts are kept is a setting: Settings, Actions, General, Artifact and log retention.', docs: docs('Artifact and log retention', 'https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository') },
      'azure-devops': { text: 'How long runs are kept is a setting: Project settings, Pipelines, Settings, Retention policy.', docs: docs('Retention policies', `${AZ}/policies/retention`) },
      gitlab: { text: 'Artifacts expire with expire_in:; old pipelines can be cleaned up in Settings, CI/CD, General pipelines.', snippet: { label: 'In the job', code: 'artifacts:\n  expire_in: 30 days' }, docs: docs('artifacts:expire_in', `${GL}/yaml/#artifactsexpire_in`) },
    }),
  },

  email: {
    title: 'Send the notifications',
    help: () => ({
      github: { text: 'GitHub emails whoever started a run when it fails; everyone can choose that in their own notification settings. For a team address, use a mail action from the Marketplace.', docs: docs('Notifications for workflow runs', 'https://docs.github.com/en/subscriptions-and-notifications/get-started/configuring-notifications') },
      'azure-devops': { text: 'Azure DevOps sends email by subscription: Project settings, Notifications, New subscription, Build completed or Build failed.', docs: docs('Manage notifications for a team or project', 'https://learn.microsoft.com/en-us/azure/devops/organizations/notifications/manage-team-group-global-organization-notifications') },
      gitlab: { text: 'Turn on the Pipeline status emails integration (Settings, Integrations) with the team address, or let people choose in their own notification settings.', docs: docs('Pipeline status emails', 'https://docs.gitlab.com/user/project/integrations/pipeline_status_emails/') },
    }),
  },

  chat: {
    title: 'Post to the team chat',
    help: () => ({
      github: { text: 'Post with an action of the chat app, using a webhook URL kept as a secret.', snippet: { label: 'A step', code: '- uses: slackapi/slack-github-action@v2\n  if: failure()\n  with:\n    webhook: ${{ secrets.SLACK_WEBHOOK_URL }}\n    webhook-type: incoming-webhook\n    payload: |\n      text: "The build failed: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}"' }, docs: docs('Slack GitHub Action', 'https://github.com/slackapi/slack-github-action') },
      'azure-devops': { text: 'Subscribe the channel to the pipeline with the chat app (for Slack: /azpipelines subscribe), or post to a webhook from a script step.', docs: docs('Azure Pipelines with Slack', `${AZ}/integrations/slack`) },
      gitlab: { text: 'Turn on the chat integration (Settings, Integrations), with the events to post.', docs: docs('Slack notifications', 'https://docs.gitlab.com/user/project/integrations/gitlab_slack_application/') },
    }),
  },

  msbuild: {
    title: 'Build with MSBuild',
    help: () => ({
      github: { text: 'Run MSBuild on a Windows runner, after setting it up.', snippet: { label: 'In the job', code: 'runs-on: windows-latest\nsteps:\n  - uses: actions/checkout@v7\n  - uses: microsoft/setup-msbuild@v2\n  - run: msbuild MyApp.sln /p:Configuration=Release' }, docs: docs('setup-msbuild', 'https://github.com/microsoft/setup-msbuild') },
      'azure-devops': { text: 'The VSBuild task builds a solution on a Windows agent.', snippet: { label: 'A step', code: '- task: VSBuild@1\n  inputs:\n    solution: "**/*.sln"\n    configuration: Release' }, docs: docs('VSBuild@1', 'https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/vsbuild-v1') },
      gitlab: { text: 'Run msbuild in a job on a Windows runner that has the Visual Studio Build Tools.', snippet: { label: 'A job', code: 'build:\n  tags: [windows]\n  script:\n    - msbuild MyApp.sln /p:Configuration=Release' }, docs: docs('Install GitLab Runner on Windows', 'https://docs.gitlab.com/runner/install/windows/') },
    }),
  },

  nuget: {
    title: 'Restore the NuGet packages',
    help: () => ({
      github: { text: 'Install nuget and restore before the build.', snippet: { label: 'Steps', code: '- uses: NuGet/setup-nuget@v2\n- run: nuget restore MyApp.sln' }, docs: docs('setup-nuget', 'https://github.com/NuGet/setup-nuget') },
      'azure-devops': { text: 'The NuGet tasks install nuget and restore before the build.', snippet: { label: 'Steps', code: '- task: NuGetToolInstaller@1\n- task: NuGetCommand@2\n  inputs:\n    restoreSolution: "**/*.sln"' }, docs: docs('NuGetCommand@2', 'https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/nuget-command-v2') },
      gitlab: { text: 'Run nuget restore in the script; the runner needs nuget.exe.', snippet: { label: 'In the job', code: 'script:\n  - nuget restore MyApp.sln' }, docs: docs('NuGet CLI', 'https://learn.microsoft.com/en-us/nuget/reference/nuget-exe-cli-reference') },
    }),
  },

  tools: {
    title: 'Install the tools',
    help: () => ({
      github: { text: 'Install a tool with its setup action, or use an image that has it.', snippet: { label: 'A step', code: '- uses: actions/setup-dotnet@v5\n  with:\n    dotnet-version: 8.0.x' }, docs: docs('Setup actions', 'https://github.com/actions?q=setup-') },
      'azure-devops': { text: 'Install a tool with its installer task, or use an image that has it.', snippet: { label: 'A step', code: '- task: UseDotNet@2\n  inputs:\n    version: 8.0.x' }, docs: docs('Tool installer tasks', 'https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/') },
      gitlab: { text: 'Use an image that has the tool.', snippet: { label: 'On the job', code: 'image: mcr.microsoft.com/dotnet/sdk:8.0' }, docs: docs('image', `${GL}/yaml/#image`) },
    }),
  },

  properties: {
    title: 'Move the job properties',
    help: () => ({
      github: { text: 'properties() set parameters and triggers from the script. Parameters become on: workflow_dispatch: inputs:, triggers go under on:.', docs: docs('Workflow syntax', `${GH}/reference/workflows-and-actions/workflow-syntax`) },
      'azure-devops': { text: 'properties() set parameters and triggers from the script. Parameters become parameters:, triggers become trigger: or schedules:.', docs: docs('Runtime parameters', `${AZ}/process/runtime-parameters`) },
      gitlab: { text: 'properties() set parameters and triggers from the script. Parameters become spec: inputs: or variables:, triggers become rules: or a pipeline schedule.', docs: docs('Inputs', `${GL}/inputs/`) },
    }),
  },

  parameter: {
    title: 'Add the parameters',
    help: () => ({
      github: { text: 'Workflow inputs can be string, boolean, choice, number or environment. Pick the closest.', docs: docs('workflow_dispatch inputs', `${GH}/reference/workflows-and-actions/workflow-syntax#onworkflow_dispatchinputs`) },
      'azure-devops': { text: 'Runtime parameters can be string, number, boolean, object and more, with a list of values. Pick the closest.', docs: docs('Runtime parameters', `${AZ}/process/runtime-parameters`) },
      gitlab: { text: 'Pipeline inputs can be string, number, boolean or array, with options. Pick the closest.', docs: docs('Inputs', `${GL}/inputs/`) },
    }),
  },

  condition: {
    title: 'Write the conditions',
    help: () => ({
      github: { text: 'StageTwo could not read this condition, so the steps always run now. Write it as an if: on the job or step.', snippet: { label: 'Examples', code: "if: github.ref == 'refs/heads/main'\nif: inputs.ENVIRONMENT == 'production'" }, docs: docs('Using conditions', `${GH}/how-tos/write-workflows/choose-when-workflows-run/control-jobs-with-conditions`) },
      'azure-devops': { text: 'StageTwo could not read this condition, so the steps always run now. Write it as a condition: on the job or step.', snippet: { label: 'Examples', code: "condition: eq(variables['Build.SourceBranch'], 'refs/heads/main')\ncondition: eq('${{ parameters.ENVIRONMENT }}', 'production')" }, docs: docs('Conditions', `${AZ}/process/conditions`) },
      gitlab: { text: 'StageTwo could not read this condition, so the job always runs now. Write it as rules: on the job.', snippet: { label: 'Example', code: 'rules:\n  - if: $CI_COMMIT_BRANCH == "main"\n  - if: $ENVIRONMENT == "production"' }, docs: docs('rules', `${GL}/jobs/job_rules/`) },
    }),
  },

  'post-condition': {
    title: 'Run steps after the others',
    help: () => ({
      github: { text: 'Steps run after the others with if: always(), success() or failure(). Changed, fixed and unstable have no counterpart: choose the nearest.', docs: docs('Status check functions', `${GH}/reference/workflows-and-actions/expressions#status-check-functions`) },
      'azure-devops': { text: 'Steps run after the others with condition: always(), succeeded() or failed(). Changed, fixed and unstable have no counterpart: choose the nearest.', docs: docs('Conditions', `${AZ}/process/conditions`) },
      gitlab: { text: 'Jobs run after the others with when: always, on_success or on_failure. Changed, fixed and unstable have no counterpart: choose the nearest.', docs: docs('when', `${GL}/yaml/#when`) },
    }),
  },

  'checkout-other': {
    title: 'Check out the other repositories',
    help: () => ({
      github: { text: 'The job checks out its own repository. Check out another one next to it, into a folder of its own; a private one needs a token.', snippet: { label: 'A step', code: '- uses: actions/checkout@v7\n  with:\n    repository: my-org/other-repo\n    path: other-repo\n    token: ${{ secrets.OTHER_REPO_TOKEN }}' }, docs: docs('Checkout multiple repositories', 'https://github.com/actions/checkout#checkout-multiple-repos-side-by-side') },
      'azure-devops': { text: 'Name the other repository as a resource and check it out next to the pipeline\'s own.', snippet: { label: 'In the pipeline', code: 'resources:\n  repositories:\n    - repository: other\n      type: git\n      name: MyProject/other-repo\nsteps:\n  - checkout: self\n  - checkout: other' }, docs: docs('Check out multiple repositories', `${AZ}/repos/multi-repo-checkout`) },
      gitlab: { text: 'Clone the other project in the script, with the job token; allow it in that project (Settings, CI/CD, Job token permissions).', snippet: { label: 'In the script', code: 'script:\n  - git clone "https://gitlab-ci-token:${CI_JOB_TOKEN}@gitlab.example.com/my-group/other-repo.git"' }, docs: docs('CI/CD job token', `${GL}/jobs/ci_job_token/`) },
    }),
  },

  'checkout-repository': {
    title: 'Put the files in the right repositories',
    help: () => {
      const all = { text: 'The job builds another repository than the one StageTwo wrote into. Clone that repository, add it to the project on the Repositories screen (or with stagetwo add-repo), and convert again: the file then goes into that repository.', command: 'stagetwo add-repo ../that-repository' }
      return { github: all, 'azure-devops': all, gitlab: all }
    },
  },

  groovy: {
    title: 'Rewrite the Groovy code',
    help: () => ({
      github: { text: 'Jenkins ran this Groovy itself; GitHub runs only the scripts in steps. Rewrite what it does as a shell step, or as if: and expressions.', docs: docs('Expressions', `${GH}/reference/workflows-and-actions/expressions`) },
      'azure-devops': { text: 'Jenkins ran this Groovy itself; Azure Pipelines runs only the scripts in steps. Rewrite what it does as a script step, or as conditions and expressions.', docs: docs('Expressions', `${AZ}/process/expressions`) },
      gitlab: { text: 'Jenkins ran this Groovy itself; GitLab runs only the scripts in jobs. Rewrite what it does as script lines, or as rules: and variables.', docs: docs('CI/CD YAML syntax', `${GL}/yaml/`) },
    }),
  },

  'shared-library': {
    title: 'Move the shared library',
    help: () => ({
      github: { text: 'StageTwo converts the library in the project: a steps-shape step becomes a composite action, a jobs-shape step a reusable workflow. What is left is to add the repository of the shared library to the project (stagetwo add-repo), so its files are written, and to push them where the workflows call them.', snippet: { label: '.github/actions/dotnet-build/action.yml', code: 'name: dotnet-build\nruns:\n  using: composite\n  steps:\n    - run: dotnet build -c Release\n      shell: bash\n# in a workflow:\n# - uses: ./.github/actions/dotnet-build' }, docs: docs('Creating a composite action', `${GH}/tutorials/create-actions/create-a-composite-action`) },
      'azure-devops': { text: 'StageTwo converts the library in the project: each step becomes a template. What is left is to add the repository of the shared library to the project (stagetwo add-repo), so its files are written, and to push them where the pipelines name them as a resource.', snippet: { label: '.azure-pipelines/templates/dotnet-build.yml, and its use', code: 'steps:\n  - script: dotnet build -c Release\n# in a pipeline:\n# resources:\n#   repositories:\n#     - repository: shop-steps\n#       type: git\n#       name: my-project/shop-steps\n# steps:\n#   - template: /.azure-pipelines/templates/dotnet-build.yml@shop-steps' }, docs: docs('Templates', `${AZ}/process/templates`) },
      gitlab: { text: 'StageTwo converts the library in the project: each step becomes a file with spec: inputs that other pipelines include. What is left is to add the repository of the shared library to the project (stagetwo add-repo), so its files are written, and to push them where the pipelines include them from.', snippet: { label: 'In the pipeline', code: 'include:\n  - project: my-group/pipeline-library\n    file: templates/dotnet-build.yml' }, docs: docs('Use CI/CD configuration from other files', `${GL}/yaml/includes/`) },
    }),
  },

  'library-call': {
    title: 'Call the library step by hand',
    help: () => ({
      github: { text: 'A library step that runs whole jobs becomes a reusable workflow, called as a job of its own. A job that also has an approval, a time limit, pipeline or stage variables, an input that reads a variable, an agent other than the default or other steps cannot call one. Move the call into a job of its own, or copy the steps in.', snippet: { label: 'A job of its own', code: 'jobs:\n  deploy:\n    uses: ./.github/workflows/deploy-all.yml\n    secrets: inherit' }, docs: docs('Reusing workflows', `${GH}/how-tos/reuse-automations/reuse-workflows`) },
      'azure-devops': { text: "A library step that runs whole jobs becomes a template with jobs, called in place of a job. A job with a condition or dependsOn, one that another job waits for, an approval, a time limit, an agent other than the default, or stage variables or the pipeline's secrets cannot call one; a steps call is blocked by a condition other than the default, or by library scripts that read stage variables or secrets. Move the call into a job of its own, or copy the steps in.", snippet: { label: 'In the pipeline', code: 'jobs:\n  - template: /.azure-pipelines/templates/deploy-all.yml@shop-steps' }, docs: docs('Templates', `${AZ}/process/templates`) },
      gitlab: { text: 'A library step that runs whole jobs is included as jobs of their own, which can only take the place of a job. A job with a condition, an approval, a time limit, a runner or image other than the default, or stage variables cannot include one, and a steps call mixed with other steps is copied into the job. Move the call into a job of its own, or copy the steps in.', snippet: { label: 'In the pipeline', code: 'include:\n  - project: my-group/shop-steps\n    ref: main\n    file: .gitlab/templates/deploy-all.yml\n    inputs:\n      environment: production' }, docs: docs('Use CI/CD configuration from other files', `${GL}/yaml/includes/`) },
    }),
  },

  'library-inline': {
    title: 'Check the steps copied from the library',
    help: () => ({
      github: { text: 'The steps of the library were copied into this job instead of calling it. Check them, or move the call into a job of its own to use the shared file.', docs: docs('Reusing workflows', `${GH}/how-tos/reuse-automations/reuse-workflows`) },
      'azure-devops': { text: 'The steps of the library were copied into this job instead of calling it. Check them, or move the call into a job of its own to use the shared template.', docs: docs('Templates', `${AZ}/process/templates`) },
      gitlab: { text: 'A library step can only be included as a whole job, so its steps were copied into this job. Check them, or move the call into a job of its own to include the shared file.', docs: docs('Use CI/CD configuration from other files', `${GL}/yaml/includes/`) },
    }),
  },

  'library-version': {
    title: 'Tag the converted library',
    help: () => {
      const all = { text: 'The pipelines call the library at a version (a tag or a branch). Push the converted files of the library, then put that tag or branch on the commit that has them: until then the calls find nothing.', command: 'git tag v2 && git push origin v2' }
      return { github: all, 'azure-devops': all, gitlab: all }
    },
  },

  'library-location': {
    title: 'Say where the library lives',
    help: () => {
      const all = { text: 'The written files say OWNER/<library> until StageTwo knows where the library lives on the new platform. Set it under [libraries.<library>] in stagetwo.toml, or on the Mappings screen in the app, and convert again.' }
      return {
        github: { ...all, snippet: { label: 'stagetwo.toml', code: '[libraries.shop-steps]\ngithub = "my-org/shop-steps"' }, docs: docs('Reusing workflows', `${GH}/how-tos/reuse-automations/reuse-workflows`) },
        'azure-devops': { ...all, snippet: { label: 'stagetwo.toml', code: '[libraries.shop-steps]\nazure-devops = "MyProject/shop-steps"' }, docs: docs('Templates', `${AZ}/process/templates`) },
        gitlab: { ...all, snippet: { label: 'stagetwo.toml', code: '[libraries.shop-steps]\ngitlab = "my-group/shop-steps"' }, docs: docs('Use CI/CD configuration from other files', `${GL}/yaml/includes/`) },
      }
    },
  },

  'library-download': {
    title: 'Declare the pipeline resource in each pipeline',
    help: () => ({
      github: { text: 'A step of the library downloads the artifacts of another pipeline: check that it finds them where it runs.', docs: docs('Creating a composite action', `${GH}/tutorials/create-actions/create-a-composite-action`) },
      'azure-devops': { text: 'A template cannot declare the pipeline resource that a download reads. Declare it in each pipeline that calls the template, or move the download there.', snippet: { label: 'In the pipeline', code: 'resources:\n  pipelines:\n    - pipeline: build\n      source: shop-build' }, docs: docs('Pipeline resources', `${AZ}/yaml-schema/resources-pipelines-pipeline`) },
      gitlab: { text: 'A step of the library downloads the artifacts of another pipeline: check that the job finds them where it runs.', docs: docs('Job artifacts', `${GL}/jobs/job_artifacts/`) },
    }),
  },

  'library-timeout': {
    title: 'Put the time limit on the calling jobs',
    help: () => ({
      github: { text: 'A step of a composite action cannot have a time limit, so the one in the library is not carried over. Put timeout-minutes on the jobs that call it.', snippet: { label: 'On the calling job', code: 'jobs:\n  build:\n    timeout-minutes: 30' }, docs: docs('timeout-minutes', `${GH}/reference/workflows-and-actions/workflow-syntax#jobsjob_idtimeout-minutes`) },
      'azure-devops': { text: 'A time limit on a job goes on the jobs that call the library step.', docs: docs('Jobs', `${AZ}/process/phases`) },
      gitlab: { text: 'A time limit on a job goes on the jobs that include the library step.', docs: docs('timeout', `${GL}/yaml/#timeout`) },
    }),
  },

  parallel: {
    title: 'Run the parallel parts side by side',
    help: () => ({
      github: { text: 'Jobs run side by side unless one needs another. Make each parallel part a job.', snippet: { label: 'Two jobs', code: 'jobs:\n  unit:\n    runs-on: ubuntu-latest\n    steps: [...]\n  lint:\n    runs-on: ubuntu-latest\n    steps: [...]' }, docs: docs('Using jobs', `${GH}/how-tos/write-workflows/choose-what-workflows-do/use-jobs`) },
      'azure-devops': { text: 'Jobs run side by side unless one depends on another. Make each parallel part a job.', docs: docs('Jobs', `${AZ}/process/phases`) },
      gitlab: { text: 'Jobs in the same stage run side by side. Make each parallel part a job in one stage.', docs: docs('Jobs', `${GL}/jobs/`) },
    }),
  },

  disabled: {
    title: 'Decide on the disabled jobs',
    help: () => {
      const all = { text: 'The job was turned off on the old server. Ask the team whether it is still needed. If not, delete the converted file and tick this off.' }
      return { github: all, 'azure-devops': all, gitlab: all }
    },
  },

  template: {
    title: 'Add what came from templates',
    help: (n) => {
      const lib = TOPICS['shared-library'].help(n)
      const why = 'In TeamCity the build took steps, parameters or triggers from a template. Open the template there and add what it gave to this file; for steps many builds share, make a shared version, as below.'
      return { github: { ...lib.github, text: why }, 'azure-devops': { ...lib['azure-devops'], text: why }, gitlab: { ...lib.gitlab, text: why } }
    },
  },

  'branch-filter': {
    title: 'Leave out the branches',
    help: () => ({
      github: { text: 'Leave out branches with branches-ignore:, or with ! in front of a pattern in branches:.', snippet: { label: 'In the workflow', code: "on:\n  push:\n    branches: ['**', '!release/**']" }, docs: docs('Branch filters', `${GH}/reference/workflows-and-actions/workflow-syntax#onpushbranchestagsbranches-ignoretags-ignore`) },
      'azure-devops': { text: 'Leave out branches with exclude: under the trigger.', snippet: { label: 'In the pipeline', code: 'trigger:\n  branches:\n    include: ["*"]\n    exclude: [release/*]' }, docs: docs('Branch filters', `${AZ}/repos/azure-repos-git#branches`) },
      gitlab: { text: 'Leave out branches with a rule that says never.', snippet: { label: 'On the job', code: 'rules:\n  - if: $CI_COMMIT_BRANCH =~ /^release\\//\n    when: never\n  - when: on_success' }, docs: docs('rules', `${GL}/jobs/job_rules/`) },
    }),
  },

  'default-branch': {
    title: 'Check the default branch',
    help: () => {
      const all = { text: 'StageTwo wrote main where TeamCity said <default>. If your default branch has another name, change main in the triggers and conditions.' }
      return { github: all, 'azure-devops': all, gitlab: all }
    },
  },

  composite: {
    title: 'Composite builds',
    help: () => {
      const all = { text: 'A composite build only groups other builds. On the new platform, one pipeline with jobs for those builds does the same. Nothing else to do: tick it off once the builds it groups are converted.' }
      return { github: all, 'azure-devops': all, gitlab: all }
    },
  },

  'other-file': {
    title: 'Converted from other files',
    help: () => {
      const all = { text: 'Nothing to do here: it is converted from its own file. Tick it off.' }
      return { github: all, 'azure-devops': all, gitlab: all }
    },
  },

  'teamcity-parameter': {
    title: 'Define the TeamCity parameters',
    help: () => ({
      github: { text: 'The script uses a parameter that is set elsewhere in TeamCity. Define it as a variable (Settings, Secrets and variables, Actions, Variables) and read it as ${{ vars.NAME }}, or in env:.', docs: docs('Variables', `${GH}/how-tos/write-workflows/choose-what-workflows-do/use-variables`) },
      'azure-devops': { text: 'The script uses a parameter that is set elsewhere in TeamCity. Define it under variables: in the file, or in the pipeline\'s variables.', docs: docs('Variables', `${AZ}/process/variables`) },
      gitlab: { text: 'The script uses a parameter that is set elsewhere in TeamCity. Define it under variables: in the file, or as a CI/CD variable of the project.', docs: docs('CI/CD variables', `${GL}/variables/`) },
    }),
  },

  'teamcity-ui': {
    title: 'Check the TeamCity settings',
    help: () => {
      const all = { text: 'Some settings live only in the TeamCity UI: agent pools, VCS roots, and triggers or dependencies set on other projects. Open the project in TeamCity, check them, and add what still matters.' }
      return { github: all, 'azure-devops': all, gitlab: all }
    },
  },

  'create-pipeline': {
    title: 'Create the pipelines',
    help: (n) => {
      const file = /from (\S+) \(/.exec(n.what)?.[1]
      const azure = {
        text: 'Azure DevOps runs a YAML file only once a pipeline points at it.',
        steps: ['Pipelines, New pipeline, and choose where the repository is.', `Existing Azure Pipelines YAML file, and choose ${file ?? 'the converted file'}.`, 'Save, or Run to try it.'],
        ...(file ? { command: `az pipelines create --name ${plain(file.replace(/^.*\//, '').replace(/\.ya?ml$/, ''))} --yaml-path ${file} --repository <repository> --branch main` } : {}),
        docs: docs('Create your first pipeline', `${AZ}/create-first-pipeline`),
      }
      return { github: azure, 'azure-devops': azure, gitlab: azure }
    },
  },

  'pull-request-policy': {
    title: 'Build pull requests',
    help: () => {
      const azure = { text: 'In Azure Repos a pull request build comes from a branch policy, not from pr: in the file.', steps: ['Repos, Branches, the target branch (main), Branch policies.', 'Build validation, add the pipeline.'], docs: docs('Build validation', 'https://learn.microsoft.com/en-us/azure/devops/repos/git/branch-policies#build-validation') }
      return { github: azure, 'azure-devops': azure, gitlab: azure }
    },
  },

  'bat-in-powershell': {
    title: 'Check the batch commands',
    help: () => {
      const gitlab = { text: 'GitLab runs Windows scripts in PowerShell. Most commands work; %VAR%, if errorlevel and set do not.', snippet: { label: 'Batch, then PowerShell', code: 'echo %VERSION%          ->  echo $env:VERSION\nif errorlevel 1 exit 1  ->  if ($LASTEXITCODE -ne 0) { exit 1 }\nor keep it as batch:    ->  cmd /c build.bat' }, docs: docs('Shells', 'https://docs.gitlab.com/runner/shells/') }
      return { github: gitlab, 'azure-devops': gitlab, gitlab }
    },
  },

  'plugin-step': {
    title: 'Convert the plugin steps',
    help: (n) => {
      const s = stepName(n)
      const how = `StageTwo has no counterpart for '${s}'. The original is in the file as a comment, where the step goes, and that step fails until you replace it.`
      return {
        github: { text: `${how} Look for an action that does the same, or write it as a run: step.`, docs: docs('GitHub Marketplace', `https://github.com/marketplace?type=actions&query=${encodeURIComponent(s)}`) },
        'azure-devops': { text: `${how} Look for a task that does the same, or write it as a script step.`, docs: docs('Task reference', 'https://learn.microsoft.com/en-us/azure/devops/pipelines/tasks/reference/') },
        gitlab: { text: `${how} Look for a CI/CD component that does the same, or write it as script lines.`, docs: docs('CI/CD Catalog', 'https://gitlab.com/explore/catalog') },
      }
    },
  },

  setting: {
    title: 'Check the job settings',
    help: () => ({
      github: { text: 'A setting of the old job with no counterpart StageTwo knows. Find the nearest in the workflow syntax, or leave it out.', docs: docs('Workflow syntax', `${GH}/reference/workflows-and-actions/workflow-syntax`) },
      'azure-devops': { text: 'A setting of the old job with no counterpart StageTwo knows. Find the nearest in the YAML schema, or leave it out.', docs: docs('YAML schema', 'https://learn.microsoft.com/en-us/azure/devops/pipelines/yaml-schema/') },
      gitlab: { text: 'A setting of the old job with no counterpart StageTwo knows. Find the nearest in the CI/CD YAML syntax, or leave it out.', docs: docs('CI/CD YAML syntax', `${GL}/yaml/`) },
    }),
  },

  other: {
    title: 'Other things to check',
    help: (n) => {
      const where = n.line ? `Read line ${n.line} of the original` : 'Read the original'
      return {
        github: { text: `${where} and do the same in the workflow, or leave it out if it is no longer needed.`, docs: docs('Workflow syntax', `${GH}/reference/workflows-and-actions/workflow-syntax`) },
        'azure-devops': { text: `${where} and do the same in the pipeline, or leave it out if it is no longer needed.`, docs: docs('YAML schema', 'https://learn.microsoft.com/en-us/azure/devops/pipelines/yaml-schema/') },
        gitlab: { text: `${where} and do the same in the pipeline, or leave it out if it is no longer needed.`, docs: docs('CI/CD YAML syntax', `${GL}/yaml/`) },
      }
    },
  },
}

/** Steps, plugins and settings with help of their own; the others get their family's. */
const ALIAS: Record<string, string> = {
  'jenkins-step:input': 'approval',
  'jenkins-step:junit': 'test-results',
  'jenkins-step:xunit': 'test-results',
  'jenkins-step:nunit': 'test-results',
  'jenkins-step:mstest': 'test-results',
  'jenkins-publisher:JUnitResultArchiver': 'test-results',
  'jenkins-publisher:XUnitPublisher': 'test-results',
  'jenkins-publisher:NUnitPublisher': 'test-results',
  'jenkins-publisher:MSTestPublisher': 'test-results',
  'teamcity-feature:xml-report-plugin': 'test-results',
  'teamcity-feature:xmlReport': 'test-results',
  'jenkins-step:copyArtifacts': 'artifact-dependency',
  'jenkins-builder:CopyArtifact': 'artifact-dependency',
  'jenkins-step:stash': 'stash',
  'jenkins-step:unstash': 'stash',
  'jenkins-step:publishHTML': 'artifacts',
  'jenkins-publisher:HtmlPublisher': 'artifacts',
  'jenkins-step:timeout': 'timeout',
  'jenkins-option:timeout': 'timeout',
  'jenkins-wrapper:BuildTimeoutWrapper': 'timeout',
  'jenkins-step:retry': 'retry',
  'jenkins-option:retry': 'retry',
  'jenkins-step:lock': 'concurrency',
  'jenkins-step:milestone': 'concurrency',
  'jenkins-option:disableConcurrentBuilds': 'concurrency',
  'jenkins-option:buildDiscarder': 'retention',
  'jenkins-step:mail': 'email',
  'jenkins-step:emailext': 'email',
  'jenkins-publisher:Mailer': 'email',
  'jenkins-publisher:ExtendedEmailPublisher': 'email',
  'jenkins-step:slackSend': 'chat',
  'jenkins-publisher:SlackNotifier': 'chat',
  'jenkins-step:build': 'downstream',
  'jenkins-publisher:BuildTrigger': 'downstream',
  'jenkins-builder:TriggerBuilder': 'downstream',
  'jenkins-step:sshagent': 'secret-file',
  'jenkins-wrapper:SSHAgentBuildWrapper': 'secret-file',
  'jenkins-step:properties': 'properties',
  'jenkins-step:withMaven': 'tools',
  'jenkins-step:tool': 'tools',
  'jenkins-builder:MsBuildBuilder': 'msbuild',
  'teamcity-runner:MSBuild': 'msbuild',
  'teamcity-runner:msBuild': 'msbuild',
  'teamcity-runner:VS.Solution': 'msbuild',
  'teamcity-runner:visualStudio': 'msbuild',
  'teamcity-runner:jb.nuget.installer': 'nuget',
  'teamcity-runner:nuGetInstaller': 'nuget',
}

/** A family of topics (before the colon) -> its help. */
const FAMILY: Record<string, string> = {
  'jenkins-step': 'plugin-step',
  'jenkins-builder': 'plugin-step',
  'jenkins-publisher': 'plugin-step',
  'teamcity-runner': 'plugin-step',
  'jenkins-wrapper': 'setting',
  'jenkins-option': 'setting',
  'teamcity-feature': 'setting',
  'jenkins-trigger': 'trigger',
  'jenkins-tool': 'tools',
}

const BY_KIND: Record<NoteKind, string> = {
  secret: 'credential-binding',
  runner: 'agent',
  trigger: 'trigger',
  plugin: 'plugin-step',
  condition: 'condition',
  'shared-library': 'shared-library',
  other: 'other',
}

/** The help entry a note gets: its own topic, an alias, its family, or its kind's. */
export function helpTopic(n: Pick<Note, 'topic' | 'kind'>): string {
  const t = n.topic
  if (t && TOPICS[t]) return t
  if (t && ALIAS[t]) return ALIAS[t]
  const family = t && FAMILY[t.split(':')[0]]
  return family ?? BY_KIND[n.kind]
}

export function helpFor(n: Note, target: TargetId): Help {
  const entry = TOPICS[helpTopic(n)]
  return { title: entry.title, ...entry.help(n)[target] }
}

/** Every help entry, for the tests. */
export const HELP_TOPICS = Object.keys(TOPICS)
export const HELP_ALIASES = ALIAS
