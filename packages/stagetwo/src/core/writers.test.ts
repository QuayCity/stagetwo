import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import { parse, parseAllDocuments } from 'yaml'
import { expression as azure } from './azure.ts'
import { plan, preview } from './convert.ts'
import { expression as github } from './github.ts'
import { rule, shellTest } from './gitlab.ts'
import { effort, type Condition } from './model.ts'

test('conditions as Azure DevOps expressions', () => {
  assert.equal(azure({ branch: 'main' }), "eq(variables['Build.SourceBranch'], 'refs/heads/main')")
  assert.equal(azure({ branch: 'release/*' }), "startsWith(variables['Build.SourceBranch'], 'refs/heads/release/')")
  assert.equal(azure({ not: { pullRequest: true } }), "not(eq(variables['Build.Reason'], 'PullRequest'))")
  assert.equal(azure({ all: [{ tag: true }] }), "startsWith(variables['Build.SourceBranch'], 'refs/tags/')", 'and() needs two or more')
  assert.equal(azure({ any: [{ tag: true }, { branch: 'x' }] }), "or(startsWith(variables['Build.SourceBranch'], 'refs/tags/'), eq(variables['Build.SourceBranch'], 'refs/heads/x'))")
  assert.equal(azure({ all: [] }), 'true')
})

test('conditions as GitLab rules, with not pushed down to the comparisons', () => {
  assert.equal(rule({ event: 'manual' }), '$CI_PIPELINE_SOURCE == "web"')
  assert.equal(rule({ any: [{ event: 'push' }, { event: 'schedule' }] }), '($CI_PIPELINE_SOURCE == "push") || ($CI_PIPELINE_SOURCE == "schedule")')
  assert.equal(rule({ branch: 'release/*' }), '$CI_COMMIT_BRANCH =~ /^release\\//')
  assert.equal(rule({ not: { all: [{ branch: 'main' }, { tag: true }] } }), '($CI_COMMIT_BRANCH != "main") || ($CI_COMMIT_TAG == null)')
  assert.equal(rule({ raw: 'x' }), undefined)
})

test('trigger events in every writer', () => {
  assert.equal(github({ event: 'manual' }), "github.event_name == 'workflow_dispatch'")
  assert.equal(azure({ event: 'push' }), "in(variables['Build.Reason'], 'IndividualCI', 'BatchedCI')")
  assert.equal(azure({ event: 'schedule' }), "eq(variables['Build.Reason'], 'Schedule')")
  assert.equal(shellTest({ event: 'pull-request' }, 'sh'), '[ "${CI_PIPELINE_SOURCE:-}" = "merge_request_event" ]')
})

test('conditions as PowerShell tests', () => {
  assert.equal(shellTest({ branch: 'release/*' }, 'ps'), "$env:CI_COMMIT_BRANCH -like 'release/*'")
  assert.equal(shellTest({ all: [{ branch: 'main' }, { not: { tag: true } }] }, 'ps'), "($env:CI_COMMIT_BRANCH -eq 'main') -and (-not ($env:CI_COMMIT_TAG))")
})

// The shell tests are run for real, so a quoting mistake shows up here and not in someone's pipeline.
const sh = spawnSync('sh', ['-c', 'true']).status === 0
test('conditions as POSIX shell tests, run in sh', { skip: !sh && 'no sh on this machine' }, () => {
  const holds = (c: Condition, env: Record<string, string>) =>
    spawnSync('sh', ['-c', `if ${shellTest(c, 'sh')}; then exit 0; else exit 1; fi`], { env: { PATH: process.env.PATH, ...env } }).status === 0
  const main = { CI_COMMIT_BRANCH: 'main' }
  const release = { CI_COMMIT_BRANCH: 'release/1.2' }
  const mr = { CI_MERGE_REQUEST_IID: '7' }
  const tag = { CI_COMMIT_TAG: 'v1.0' }
  assert.ok(holds({ branch: 'main' }, main))
  assert.ok(!holds({ branch: 'main' }, release))
  assert.ok(!holds({ branch: 'main' }, mr), 'no branch at all in a merge request pipeline')
  assert.ok(holds({ branch: 'release/*' }, release))
  assert.ok(!holds({ branch: 'release/*' }, main))
  assert.ok(holds({ tag: true }, tag) && !holds({ tag: true }, main))
  assert.ok(holds({ pullRequest: true }, mr) && !holds({ pullRequest: true }, main))
  const releaseOrMain: Condition = { any: [{ branch: 'main' }, { branch: 'release/*' }] }
  assert.ok(holds(releaseOrMain, main) && holds(releaseOrMain, release) && !holds(releaseOrMain, tag))
  assert.ok(holds({ all: [{ branch: 'main' }, { not: { tag: true } }] }, main))
  assert.ok(!holds({ not: { branch: 'main' } }, main))
  assert.ok(holds({ all: [] }, {}) && !holds({ any: [] }, {}))
})

const fixtures = path.join(import.meta.dirname, '../../test/fixtures')
const libraryProject = path.join(fixtures, 'library-project')
/** A written file of the library project on GitHub, as YAML. */
const githubFile = (root: string, repo: string, file: string) => parse(preview(root, 'github').outputs.find((o) => o.repo === repo && o.path === file)!.text)

/** A copy of the library project, its stagetwo.toml changed and files (by 'orders/Jenkinsfile') written. */
function libraryCopy(toml: (text: string) => string, files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-library-'))
  for (const d of ['library-project', 'shop-steps', 'orders']) fs.cpSync(path.join(fixtures, d), path.join(dir, d), { recursive: true })
  const file = path.join(dir, 'library-project', 'stagetwo.toml')
  fs.writeFileSync(file, toml(fs.readFileSync(file, 'utf8')))
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text)
  return path.join(dir, 'library-project')
}

test('github: a steps library step is a composite action with inputs and defaults', () => {
  const a = githubFile(libraryProject, 'shop-steps', '.github/actions/buildDotnet/action.yml')
  assert.equal(a.runs.using, 'composite')
  assert.equal(a.inputs.SOLUTION.default, 'app.sln')
  assert.equal(a.inputs.SOLUTION.required, false)
  const step = a.runs.steps.find((s: { run?: string }) => s.run === 'dotnet build %SOLUTION% -c %CONFIGURATION%')
  assert.equal(step.shell, 'cmd')
  assert.equal(step.env.SOLUTION, '${{ inputs.SOLUTION }}')
  assert.ok(!a.runs.steps.some((s: { uses?: string }) => s.uses), 'no checkout step')
})

test('github: a jobs library step is a reusable workflow', () => {
  const w = githubFile(libraryProject, 'shop-steps', '.github/workflows/dotnetApp.yml')
  assert.ok(w.on.workflow_call.inputs.TARGET)
  assert.equal(w.on.workflow_dispatch, undefined)
  // the reader keeps Jenkins' stages Build and Test as groups of one job
  assert.deepEqual(Object.keys(w.jobs), ['build'])
  assert.deepEqual(w.jobs.build.steps.slice(1).map((s: { name: string }) => s.name), ['Build', 'Test'])
})

test('github: a pipeline that is only a library call calls the reusable workflow', () => {
  const w = githubFile(libraryProject, 'orders', '.github/workflows/orders.yml')
  assert.deepEqual(w.jobs.build, { name: 'Build', uses: 'quaycity/shop-steps/.github/workflows/dotnetApp.yml@v2', with: { TARGET: 'orders' }, secrets: 'inherit' })
})

test('github: a steps call is a uses step, its secrets passed in', () => {
  const w = githubFile(libraryProject, 'orders', '.github/workflows/deploy.yml')
  const step = w.jobs.build.steps.find((s: { uses?: string }) => s.uses === 'quaycity/shop-steps/.github/actions/buildDotnet@v2')
  assert.equal(step.with.SOLUTION, 'orders.sln')
  // a steps library step with a secret: an input of its action, which the call fills in
  const root = libraryCopy((t) => t, {
    'shop-steps/vars/publish.groovy': "def call(Map config = [:]) {\n  withCredentials([string(credentialsId: 'nuget-key', variable: 'KEY')]) {\n    sh 'nuget push -k $KEY'\n  }\n}\n",
    'orders/Jenkinsfile': "@Library('shop-steps@v2') _\npipeline {\n  agent any\n  stages {\n    stage('Publish') {\n      steps {\n        publish()\n      }\n    }\n  }\n}\n",
  })
  const action = githubFile(root, 'shop-steps', '.github/actions/publish/action.yml')
  assert.deepEqual(action.inputs.NUGET_KEY, { description: 'The secret NUGET_KEY', required: true })
  assert.equal(action.runs.steps[0].env.KEY, '${{ inputs.NUGET_KEY }}')
  const call = githubFile(root, 'orders', '.github/workflows/orders.yml').jobs.build.steps[1]
  assert.deepEqual(call, { name: 'publish', uses: 'quaycity/shop-steps/.github/actions/publish@v2', with: { NUGET_KEY: '${{ secrets.NUGET_KEY }}' } })
})

test('github: a jobs library step reads its secrets from the caller', () => {
  const shop = githubFile(libraryProject, 'shop-steps', '.github/workflows/deployShop.yml')
  assert.equal(shop.jobs.build.steps[1].env.DB_URL, '${{ secrets.SHOP_DB_URL }}')
})

test('github: no location in stagetwo.toml writes OWNER/<library>', () => {
  const root = libraryCopy((t) => t.replace(/\[libraries\.shop-steps\][^[]*/, ''))
  const w = githubFile(root, 'orders', '.github/workflows/orders.yml')
  assert.ok(w.jobs.build.uses.startsWith('OWNER/shop-steps/'))
})

test('github: a jobs call next to other steps is a to-do', () => {
  const root = libraryCopy((t) => t, { 'orders/Jenkinsfile': "@Library('shop-steps@v2') _\npipeline {\n  agent any\n  stages {\n    stage('Build') {\n      steps {\n        dotnetApp()\n        sh 'x'\n      }\n    }\n  }\n}\n" })
  const w = githubFile(root, 'orders', '.github/workflows/orders.yml')
  assert.ok(w.jobs.build.steps.some((s: { name?: string }) => s.name?.endsWith('not converted yet')))
  assert.ok(w.jobs.build.steps.some((s: { run?: string }) => s.run === 'x'))
  const p = plan(root, { to: 'github' }).pipelines.find((x) => x.repo === 'orders' && x.path === 'Jenkinsfile')!
  assert.deepEqual(p.target_notes.github!.filter((n) => n.topic === 'library-call'), [{ kind: 'shared-library', topic: 'library-call', where: 'file', what: "The library step 'dotnetApp' runs whole jobs, so on GitHub Actions it can only be called from a job of its own: move it into one.", line: 7 }])
  assert.equal(p.status.github, 'partial')
})

/** The library project with orders' Jenkinsfile as this declarative pipeline body. */
const ordersWith = (body: string, files: Record<string, string> = {}) => libraryCopy((t) => t, { 'orders/Jenkinsfile': `@Library('shop-steps@v2') _\npipeline {\n  agent any\n${body}\n}\n`, ...files })
const ordersPlan = (root: string) => plan(root, { to: 'github' }).pipelines.find((x) => x.repo === 'orders' && x.path === 'Jenkinsfile')!
const isMarker = (s: { name?: string }) => s.name?.endsWith('not converted yet')

test("github: a call job keeps the when of its stage as the job's if", () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      when { branch 'main' }\n      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n  }")
  const job = githubFile(root, 'orders', '.github/workflows/orders.yml').jobs.build
  assert.equal(job.if, "github.ref_name == 'main'")
  assert.ok(job.uses)
})

test('github: a call job with an approval or a time limit is a to-do', () => {
  const blocked = "The library step 'dotnetApp' runs whole jobs, so on GitHub Actions its job calls a reusable workflow, and such a job cannot have an approval or a time limit: move them into the library's workflow, or the call into a job of its own."
  for (const body of [
    "  stages {\n    stage('Deploy') {\n      input { message 'Go?' }\n      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n  }",
    "  options { timeout(time: 10, unit: 'MINUTES') }\n  stages {\n    stage('Build') {\n      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n  }",
  ]) {
    const root = ordersWith(body)
    const job = githubFile(root, 'orders', '.github/workflows/orders.yml').jobs.build
    assert.equal(job.uses, undefined)
    assert.ok(job.steps.some(isMarker))
    const p = ordersPlan(root)
    assert.deepEqual(p.target_notes.github!.filter((n) => n.topic === 'library-call').map((n) => n.what), [blocked])
    // the approval note holds: the to-do job keeps its environment
    for (const n of p.target_notes.github!.filter((n) => n.topic === 'approval')) assert.equal(job.environment, n.subject)
    assert.equal(p.status.github, 'partial')
  }
})

test('github: a steps call reads env and server variables in its inputs', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      steps {\n        buildDotnet(solution: \"${env.SOL}\", configuration: \"v${BUILD_NUMBER}\")\n      }\n    }\n  }")
  const call = githubFile(root, 'orders', '.github/workflows/orders.yml').jobs.build.steps[1]
  assert.deepEqual(call.with, { SOLUTION: '${{ env.SOL }}', CONFIGURATION: 'v${{ github.run_number }}' })
})

test('github: a jobs call whose input reads a variable is a to-do', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      steps {\n        dotnetApp(target: \"${env.T}\")\n      }\n    }\n  }")
  assert.ok(githubFile(root, 'orders', '.github/workflows/orders.yml').jobs.build.steps.some(isMarker))
  assert.deepEqual(ordersPlan(root).target_notes.github!.filter((n) => n.topic === 'library-call').map((n) => n.what), ["The library step 'dotnetApp' runs whole jobs, so on GitHub Actions its job calls a reusable workflow, whose inputs cannot read variables: pass a value, or a parameter."])
})

test('github: a time limit in a composite action is a to-do', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      steps {\n        sh 'x'\n      }\n    }\n  }", { 'shop-steps/vars/slow.groovy': "def call() {\n  timeout(5) {\n    sh 'x'\n  }\n}\n" })
  const p = plan(root, { to: 'github' }).pipelines.find((x) => x.path === 'vars/slow.groovy')!
  assert.deepEqual(p.target_notes.github!.map((n) => n.topic), ['library-timeout'])
})

test('a dir, withEnv, withCredentials or time limit around a library call makes it a to-do', () => {
  const stage = (inner: string, options = '') => `  stages {\n    stage('Build') {\n${options}      steps {\n${inner}\n      }\n    }\n  }`
  for (const body of [
    stage("        dir('src') {\n          buildDotnet(solution: 'a.sln')\n        }"),
    stage("        withEnv(['A=1']) {\n          buildDotnet()\n        }"),
    stage("        withCredentials([string(credentialsId: 'k', variable: 'K')]) {\n          buildDotnet()\n        }"),
    stage('        timeout(5) {\n          buildDotnet()\n        }'),
    stage('        buildDotnet()', "      options { timeout(time: 5, unit: 'MINUTES') }\n"),
  ]) {
    const root = ordersWith(body)
    const steps = githubFile(root, 'orders', '.github/workflows/orders.yml').jobs.build.steps
    assert.ok(steps.some(isMarker), body)
    assert.ok(!steps.some((s: { uses?: string }) => s.uses?.includes('buildDotnet')), body)
    const p = ordersPlan(root)
    assert.equal(p.notes.filter((n) => n.topic === 'jenkins-step:buildDotnet').length, 1, body)
    assert.notEqual(p.status.github, 'converted', body)
  }
})

/** A written file of the library project on Azure DevOps, as YAML. */
const azureFile = (root: string, repo: string, file: string) => parse(preview(root, 'azure-devops').outputs.find((o) => o.repo === repo && o.path === file)!.text)
const azurePlan = (root: string, file = 'Jenkinsfile') => plan(root, { to: 'azure-devops' }).pipelines.find((x) => x.repo === 'orders' && x.path === file)!
const libraryCalls = (p: ReturnType<typeof azurePlan>) => p.target_notes['azure-devops']!.filter((n) => n.topic === 'library-call').map((n) => n.what)
const isAzureMarker = (s: { displayName?: string }) => s.displayName?.endsWith('not converted yet')

test('azure: a steps library step is a steps template with parameters', () => {
  const t = azureFile(libraryProject, 'shop-steps', '.azure-pipelines/templates/buildDotnet.yml')
  assert.deepEqual(t.parameters[0], { name: 'SOLUTION', type: 'string', default: 'app.sln' })
  assert.equal(t.jobs, undefined)
  assert.equal(t.trigger, undefined)
  // no checkout: the caller's job has done that; the parameters reach the script through its env
  assert.deepEqual(t.steps, [{ script: 'dotnet build %SOLUTION% -c %CONFIGURATION%', displayName: 'buildDotnet', env: { SOLUTION: '${{ parameters.SOLUTION }}', CONFIGURATION: '${{ parameters.CONFIGURATION }}' } }])
  const p = plan(libraryProject, { to: 'azure-devops' }).pipelines.find((x) => x.path === 'vars/buildDotnet.groovy')!
  assert.ok(!p.target_notes['azure-devops']!.some((n) => n.topic === 'create-pipeline'), 'a template is not a pipeline of its own')
})

test('azure: a jobs library step is a jobs template', () => {
  const t = azureFile(libraryProject, 'shop-steps', '.azure-pipelines/templates/dotnetApp.yml')
  // a parameter without a default would make Azure refuse a call that leaves it out, where Jenkins runs it empty
  assert.deepEqual(t.parameters, [{ name: 'TARGET', type: 'string', default: '' }])
  const root = libraryCopy((t) => t, { 'orders/Jenkinsfile': "@Library('shop-steps@v2') _\ndotnetApp()\n" })
  assert.deepEqual(azureFile(root, 'orders', '.azure-pipelines/orders.yml').jobs, [{ template: '/.azure-pipelines/templates/dotnetApp.yml@shop-steps' }])
  assert.equal(t.variables, undefined)
  assert.equal(t.jobs[0].job, 'dotnetApp_build', "named after the step: the caller's jobs may have a build too")
  assert.deepEqual(t.jobs[0].variables, { TARGET: '${{ parameters.TARGET }}' })
  assert.deepEqual(t.jobs[0].steps.map((s: { displayName?: string }) => s.displayName), [undefined, 'Build', 'Test'])
  // its secrets stay pipeline variables, which the template's steps see
  const shop = azureFile(libraryProject, 'shop-steps', '.azure-pipelines/templates/deployShop.yml')
  assert.equal(shop.jobs[0].steps[1].env.DB_URL, '$(SHOP_DB_URL)')
})

test('azure: callers name the library repository and its ref', () => {
  const w = azureFile(libraryProject, 'orders', '.azure-pipelines/orders.yml')
  assert.deepEqual(w.resources.repositories[0], { repository: 'shop-steps', type: 'git', name: 'OWNER/shop-steps', ref: 'refs/tags/v2' })
  assert.deepEqual(w.jobs, [{ template: '/.azure-pipelines/templates/dotnetApp.yml@shop-steps', parameters: { TARGET: 'orders' } }])
  // the project's location on Azure DevOps, and a branch for a ref that is not a version
  const root = libraryCopy((t) => `${t}azure-devops = "Shop/shop-steps"\n`, { 'orders/Jenkinsfile': "@Library('shop-steps') _\ndotnetApp(target: 'orders')\n" })
  assert.deepEqual(azureFile(root, 'orders', '.azure-pipelines/orders.yml').resources.repositories, [{ repository: 'shop-steps', type: 'git', name: 'Shop/shop-steps', ref: 'refs/heads/main' }])
})

test('azure: a steps call is a template step', () => {
  const steps = azureFile(libraryProject, 'orders', '.azure-pipelines/deploy.yml').jobs[0].steps
  assert.deepEqual(steps[1], { template: '/.azure-pipelines/templates/buildDotnet.yml@shop-steps', parameters: { SOLUTION: 'orders.sln' } })
  assert.equal(steps[2].bash, 'echo done')
  // deployShop runs whole jobs, next to buildDotnet in the same job: a to-do
  assert.ok(isAzureMarker(steps[3]))
  assert.deepEqual(libraryCalls(azurePlan(libraryProject, 'ci/Jenkinsfile.deploy')), ["The library step 'deployShop' runs whole jobs, so on Azure DevOps it is a jobs template, which can only take the place of a job of its own: move it into one."])
})

test('azure: a steps call reads env and server variables in its inputs', () => {
  const root = ordersWith("  environment { SOL = 'a.sln' }\n  stages {\n    stage('Build') {\n      steps {\n        buildDotnet(solution: \"${env.SOL}\", configuration: \"v${BUILD_NUMBER}\")\n      }\n    }\n  }")
  const call = azureFile(root, 'orders', '.azure-pipelines/orders.yml').jobs[0].steps[1]
  assert.deepEqual(call.parameters, { SOLUTION: '$(SOL)', CONFIGURATION: 'v$(Build.BuildId)' })
})

test('azure: a steps call with a condition, or a stage variable its library reads, is a to-do', () => {
  const lead = "The library step 'useFoo' is a steps template on Azure DevOps, and a template step"
  const useFoo = { 'shop-steps/vars/useFoo.groovy': "def call() {\n  sh 'echo $FOO'\n}\n" }
  for (const [body, what] of [
    ["  stages {\n    stage('Build') {\n      when { branch 'main' }\n      steps {\n        useFoo()\n      }\n    }\n  }", `${lead} cannot have a condition: put the condition in the library's template, or the call in a stage without one.`],
    ["  stages {\n    stage('Build') {\n      environment { FOO = 'x' }\n      steps {\n        useFoo()\n      }\n    }\n  }", `${lead} gets no env, and the library reads FOO: pass it as an input of the library step.`],
  ]) {
    const root = ordersWith(body, useFoo)
    assert.ok(azureFile(root, 'orders', '.azure-pipelines/orders.yml').jobs[0].steps.some(isAzureMarker))
    const p = azurePlan(root)
    assert.deepEqual(libraryCalls(p), [what])
    assert.equal(p.status['azure-devops'], 'partial')
  }
})

test('azure: a jobs call that a later job waits for is a to-do', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      agent any\n      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n    stage('Deploy') {\n      agent any\n      steps {\n        sh 'deploy'\n      }\n    }\n  }")
  const jobs = azureFile(root, 'orders', '.azure-pipelines/orders.yml').jobs
  assert.equal(jobs[0].job, 'build')
  assert.ok(jobs[0].steps.some(isAzureMarker))
  assert.deepEqual(jobs[1].dependsOn, ['build'])
  assert.deepEqual(libraryCalls(azurePlan(root)), ["The library step 'dotnetApp' runs whole jobs, so on Azure DevOps its job is a jobs template, which names its jobs itself, so Deploy cannot wait for the job build: have it wait for the template's jobs."])
})

test("azure: a jobs call on an agent of its stage's own is a to-do", () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      agent { label 'win' }\n      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n  }")
  const job = azureFile(root, 'orders', '.azure-pipelines/orders.yml').jobs[0]
  assert.equal(job.template, undefined)
  assert.deepEqual(job.pool, { name: 'win' })
  assert.deepEqual(libraryCalls(azurePlan(root)), ["The library step 'dotnetApp' runs whole jobs, so on Azure DevOps its job is a jobs template, which runs on the library's agent, not on the agent 'win': set it in the library's template, or give the template a parameter for it."])
})

test('azure: a template that downloads from another pipeline says the caller declares it', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      steps {\n        sh 'x'\n      }\n    }\n  }", { 'shop-steps/vars/fetchAndDeploy.groovy': "def call() {\n  pipeline {\n    agent any\n    stages {\n      stage('Deploy') {\n        steps {\n          copyArtifacts(projectName: 'shop')\n        }\n      }\n    }\n  }\n}\n" })
  const p = plan(root, { to: 'azure-devops' }).pipelines.find((x) => x.path === 'vars/fetchAndDeploy.groovy')!
  assert.deepEqual(p.target_notes['azure-devops']!.filter((n) => n.topic === 'library-download').map((n) => n.what), ["A template cannot declare the pipeline resource shop that the download of shop's artifacts reads: declare it in each pipeline that calls 'fetchAndDeploy', or move the download there."])
  assert.equal(p.status['azure-devops'], 'partial')
})

test('github: a call job with an agent of its own is a to-do, and keeps its runs-on', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      agent { label 'win' }\n      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n  }")
  const job = githubFile(root, 'orders', '.github/workflows/orders.yml').jobs.build
  assert.equal(job.uses, undefined)
  assert.ok(job['runs-on'])
  assert.ok(job.steps.some(isMarker))
  const notes = ordersPlan(root).target_notes.github!.filter((n) => n.topic === 'library-call')
  assert.equal(notes.length, 1)
  assert.match(notes[0].what, /runs on the library's runner, not on the agent 'win'/)
})

test('azure: a jobs call with a condition, an approval, a time limit or stage variables is a to-do', () => {
  const lead = "The library step 'dotnetApp' runs whole jobs, so on Azure DevOps its job is a jobs template, which"
  const stage = (inner: string) => `  stages {\n    stage('Build') {\n${inner}      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n  }`
  for (const [body, what] of [
    [stage("      when { branch 'main' }\n"), `${lead} cannot have a condition or dependsOn: give the library's template parameters for them, or the call a job of its own.`],
    [stage("      input { message 'Go?' }\n"), `${lead} cannot have an approval or a time limit: move them into the library's template.`],
    [`  options { timeout(time: 10, unit: 'MINUTES') }\n${stage('')}`, `${lead} cannot have an approval or a time limit: move them into the library's template.`],
    [stage("      environment { FOO = 'x' }\n"), `${lead} does not get the variables of the stage or the pipeline's secrets: pass them as inputs of the library step.`],
  ]) {
    const root = ordersWith(body)
    const job = azureFile(root, 'orders', '.azure-pipelines/orders.yml').jobs[0]
    assert.equal(job.template, undefined)
    assert.ok((job.steps ?? job.strategy.runOnce.deploy.steps).some(isAzureMarker))
    const p = azurePlan(root)
    assert.deepEqual(libraryCalls(p), [what])
    assert.equal(p.status['azure-devops'], 'partial')
  }
})

/** A written file of the library project on GitLab: its text. */
const gitlabText = (root: string, repo: string, file: string) => preview(root, 'gitlab').outputs.find((o) => o.repo === repo && o.path === file)!.text
const gitlabFile = (root: string, repo: string, file: string) => parse(gitlabText(root, repo, file))
const gitlabPlan = (root: string, file = 'Jenkinsfile') => plan(root, { to: 'gitlab' }).pipelines.find((x) => x.repo === 'orders' && x.path === file)!
const gitlabNotes = (p: ReturnType<typeof gitlabPlan>, topic: string) => p.target_notes.gitlab!.filter((n) => n.topic === topic).map((n) => n.what)
const isGitlabMarker = (line: string) => line.includes('Not converted from')

test('gitlab: a library step is a file with spec inputs and its job named by an input', () => {
  const text = gitlabText(libraryProject, 'shop-steps', '.gitlab/templates/buildDotnet.yml')
  assert.ok(text.startsWith('spec:'))
  assert.ok(text.split('\n').includes('---'))
  const [spec, jobs] = parseAllDocuments(text).map((d) => d.toJS())
  assert.deepEqual(spec.spec.inputs, { job: { default: 'buildDotnet' }, stage: { default: 'build' }, SOLUTION: { default: 'app.sln' }, CONFIGURATION: { default: 'Release' } })
  const job = jobs['$[[ inputs.job ]]']
  assert.equal(job.stage, '$[[ inputs.stage ]]')
  assert.equal(job.variables.SOLUTION, '$[[ inputs.SOLUTION ]]')
  assert.ok(job.script.some((l: string) => l.includes('dotnet build $env:SOLUTION')))
  // no .gitlab-ci.yml in a repository of library steps only
  assert.ok(!preview(libraryProject, 'gitlab').outputs.some((o) => o.repo === 'shop-steps' && o.path === '.gitlab-ci.yml'))
  // an input without a default is empty when a call leaves it out, as on Jenkins
  const app = parseAllDocuments(gitlabText(libraryProject, 'shop-steps', '.gitlab/templates/dotnetApp.yml')).map((d) => d.toJS())
  assert.deepEqual(app[0].spec.inputs.TARGET, { default: '' })
})

test('gitlab: a job that is only a library call becomes an include with inputs', () => {
  const w = gitlabFile(libraryProject, 'orders', '.gitlab/ci/orders.yml')
  assert.deepEqual(w.include, [{ project: 'OWNER/shop-steps', ref: 'v2', file: '.gitlab/templates/dotnetApp.yml', inputs: { job: 'build', TARGET: 'orders' } }])
  assert.equal(w.build, undefined)
  assert.equal(gitlabPlan(libraryProject).status.gitlab, 'converted')
})

test('gitlab: the same step called twice with other values is two includes with two job names', () => {
  const stage = (name: string, env: string) => `    stage('${name}') {\n      agent any\n      steps {\n        deployShop(env: '${env}')\n      }\n    }\n`
  const root = ordersWith(`  stages {\n${stage('Test', 'test')}${stage('Prod', 'prod')}  }`, { 'shop-steps/vars/deployShop.groovy': "def call(Map config = [:]) {\n  stage('Deploy') {\n    sh \"deploy.sh ${config.env}\"\n  }\n}\n" })
  const w = gitlabFile(root, 'orders', '.gitlab/ci/orders.yml')
  assert.deepEqual(w.stages, ['test', 'prod'])
  assert.deepEqual(w.include.map((i: { inputs: object }) => i.inputs), [{ job: 'test', stage: 'test', ENV: 'test' }, { job: 'prod', stage: 'prod', ENV: 'prod' }])
  assert.deepEqual(gitlabNotes(gitlabPlan(root), 'library-call'), [])
})

test("gitlab: a copied-in step that is not converted names the library's file and line", () => {
  const root = ordersWith(`  stages {\n    stage('Build') {\n      steps {\n        sh 'make'\n        legacy()\n      }\n    }\n  }`)
  const text = gitlabText(root, 'orders', '.gitlab/ci/orders.yml')
  assert.match(text, /Not converted \(vars\/legacy\.groovy line 4\)/)
  assert.match(text, /Not converted from vars\/legacy\.groovy line 4/)
  assert.doesNotMatch(text, /Jenkinsfile line 4/)
})

test('gitlab: a steps call next to other steps is copied in, with a to-do', () => {
  const job = gitlabFile(libraryProject, 'orders', '.gitlab/ci/deploy.yml').build
  assert.ok(job.script.some((l: string) => l.includes('dotnet build $env:SOLUTION -c $env:CONFIGURATION')))
  assert.equal(job.variables.SOLUTION, 'orders.sln')
  // an input the call leaves out keeps the library step's default
  assert.ok(job.script.some((l: string) => l.includes('$env:CONFIGURATION = "Release"')))
  const p = gitlabPlan(libraryProject, 'ci/Jenkinsfile.deploy')
  assert.deepEqual(p.target_notes.gitlab!.filter((n) => n.topic === 'library-inline'), [{ kind: 'shared-library', topic: 'library-inline', where: 'file', what: "On GitLab a library step can only be included as a whole job: 'buildDotnet' is copied into this job. Move it into a job of its own to call the shared file.", line: 7 }])
  // deployShop runs whole jobs, next to buildDotnet in the same job: a to-do
  assert.ok(job.script.some(isGitlabMarker))
  assert.deepEqual(gitlabNotes(p, 'library-call'), ["The library step 'deployShop' runs whole jobs, so on GitLab it is included as jobs of their own, which can only take the place of a job: move it into a job of its own."])
  // the copied bat step runs in PowerShell, as the job's other bat steps would
  assert.deepEqual(job.tags, ['windows'])
  assert.ok(gitlabNotes(p, 'bat-in-powershell').length)
})

test("gitlab: a copied-in call that leaves out an input without a default does not read another call's value", () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      steps {\n        greet(who: 'a')\n        sh 'x'\n        greet()\n      }\n    }\n  }", { 'shop-steps/vars/greet.groovy': 'def call(Map c = [:]) {\n  sh "echo ${c.who}"\n}\n' })
  const job = gitlabFile(root, 'orders', '.gitlab/ci/orders.yml').build
  assert.equal(job.variables.WHO, 'a')
  // the second call sets WHO empty, as Jenkins ran it
  assert.ok(job.script.some((l: string) => l.includes('export WHO=""')), job.script.join('\n'))
})

test('gitlab: a library call reads env and server variables in its inputs', () => {
  const root = ordersWith("  environment { SOL = 'a.sln' }\n  stages {\n    stage('Build') {\n      steps {\n        dotnetApp(target: \"${env.SOL}-${BUILD_NUMBER}\")\n      }\n    }\n  }")
  assert.deepEqual(gitlabFile(root, 'orders', '.gitlab/ci/orders.yml').include[0].inputs, { job: 'build', TARGET: '${SOL}-${CI_PIPELINE_IID}' })
})

test('gitlab: a job that waits for an included jobs call waits for its stage instead', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      agent any\n      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n    stage('Deploy') {\n      agent any\n      steps {\n        sh 'deploy'\n      }\n    }\n  }")
  const w = gitlabFile(root, 'orders', '.gitlab/ci/orders.yml')
  assert.equal(w.include.length, 1)
  assert.equal(w.deploy.stage, 'deploy')
  assert.equal(w.deploy.needs, undefined, "the library's jobs have names of their own")
})

test('gitlab: a jobs call with a condition, an approval, a time limit, an agent or stage variables is a to-do', () => {
  const lead = "The library step 'dotnetApp' runs whole jobs, so on GitLab its job is included from the library's file, which"
  const stage = (inner: string) => `  stages {\n    stage('Build') {\n${inner}      steps {\n        dotnetApp(target: 'x')\n      }\n    }\n  }`
  for (const [body, what] of [
    [stage("      when { branch 'main' }\n"), `${lead} cannot have the rules of the caller's job: put the condition in the library step.`],
    [stage("      input { message 'Go?' }\n"), `${lead} cannot have an approval or a time limit: move them into the library step.`],
    [`  options { timeout(time: 10, unit: 'MINUTES') }\n${stage('')}`, `${lead} cannot have an approval or a time limit: move them into the library step.`],
    [stage("      agent { label 'win' }\n"), `${lead} runs on the library's image and tags, not on the runner 'win': set it in the library step.`],
    [stage("      environment { FOO = 'x' }\n"), `${lead} does not get the variables of the stage: pass them as inputs of the library step.`],
  ]) {
    const root = ordersWith(body)
    const w = gitlabFile(root, 'orders', '.gitlab/ci/orders.yml')
    assert.equal(w.include, undefined)
    assert.ok(w.build.script.some(isGitlabMarker))
    const p = gitlabPlan(root)
    assert.deepEqual(gitlabNotes(p, 'library-call'), [what])
    assert.equal(p.status.gitlab, 'partial')
  }
})

test('gitlab: a steps call alone in a job that cannot be an include is copied in, with a to-do', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      when { branch 'main' }\n      steps {\n        buildDotnet(solution: 'a.sln')\n      }\n    }\n  }")
  const w = gitlabFile(root, 'orders', '.gitlab/ci/orders.yml')
  assert.equal(w.include, undefined)
  assert.ok(w.build.script[0].includes('dotnet build'))
  assert.ok(w.build.script[0].includes('if ($env:CI_COMMIT_BRANCH'))
  const p = gitlabPlan(root)
  assert.deepEqual(gitlabNotes(p, 'library-inline'), ["On GitLab 'buildDotnet' would be a job included from the library's file, which cannot have the rules of the caller's job: its steps are copied into this job instead."])
  assert.equal(p.status.gitlab, 'partial')
})

test('gitlab: a library step that calls one running whole jobs is a to-do in its file', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      steps {\n        sh 'x'\n      }\n    }\n  }", { 'shop-steps/vars/wrapper.groovy': "def call() {\n  dotnetApp(target: 'x')\n}\n" })
  const [, jobs] = parseAllDocuments(gitlabText(root, 'shop-steps', '.gitlab/templates/wrapper.yml')).map((d) => d.toJS())
  assert.ok(jobs['$[[ inputs.job ]]'].script.some(isGitlabMarker))
  const p = plan(root, { to: 'gitlab' }).pipelines.find((x) => x.path === 'vars/wrapper.groovy')!
  assert.deepEqual(gitlabNotes(p, 'library-call'), ["The library step 'dotnetApp' runs whole jobs, so on GitLab its job is included from the library's file, which is included from a pipeline, not from the file of another library step: call it from the pipeline."])
  assert.equal(p.status.gitlab, 'partial')
})

test('a call with an input its library step does not have is a to-do on every platform', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      steps {\n        dotnetApp(target: 'x', extra: 'y')\n      }\n    }\n  }")
  assert.equal(gitlabFile(root, 'orders', '.gitlab/ci/orders.yml').include, undefined)
  assert.ok(gitlabFile(root, 'orders', '.gitlab/ci/orders.yml').build.script.some(isGitlabMarker))
  assert.ok(githubFile(root, 'orders', '.github/workflows/orders.yml').jobs.build.steps.some(isMarker))
  for (const to of ['gitlab', 'github'] as const) {
    const p = plan(root, { to }).pipelines.find((x) => x.repo === 'orders' && x.path === 'Jenkinsfile')!
    assert.ok(p.notes.some((n) => n.topic === 'jenkins-step:dotnetApp'))
    assert.equal(p.status[to], 'manual', 'its only step')
  }
})

test('a default of a library step that reads a stage variable makes a call that leaves it out a to-do on Azure DevOps', () => {
  const useSol = { 'shop-steps/vars/useSol.groovy': "def call(Map config = [:]) {\n  def s = config.sol ?: '$FOO'\n  sh \"build ${s}\"\n}\n" }
  const body = (call: string) => `  stages {\n    stage('Build') {\n      environment { FOO = 'x' }\n      steps {\n        ${call}\n      }\n    }\n  }`
  // left out: the library's steps read FOO through the default, which a steps template does not get
  const left = ordersWith(body('useSol()'), useSol)
  assert.deepEqual(libraryCalls(azurePlan(left)), ["The library step 'useSol' is a steps template on Azure DevOps, and a template step gets no env, and the library reads FOO: pass it as an input of the library step."])
  // given: the default is not used, and the call is a template step
  const given = ordersWith(body("useSol(sol: 'a')"), useSol)
  assert.deepEqual(libraryCalls(azurePlan(given)), [])
  // GitHub only looks for secrets in the steps: the default changes nothing there
  assert.deepEqual(ordersPlan(left).target_notes.github!.filter((n) => n.topic === 'library-call'), [])
  // on GitLab, copied in: the default stays on the step, inside the stage that sets FOO
  assert.ok(gitlabFile(left, 'orders', '.gitlab/ci/orders.yml').build.script[0].includes('export SOL="$FOO"'))
})

test('gitlab: a library step copied into a job is quick to look at, not Groovy to rewrite', () => {
  const root = ordersWith("  stages {\n    stage('Build') {\n      when { branch 'main' }\n      steps {\n        buildDotnet(solution: 'a.sln')\n      }\n    }\n  }")
  const notes = gitlabPlan(root).target_notes.gitlab!.filter((n) => n.topic === 'library-inline')
  assert.equal(notes.length, 1)
  assert.equal(effort(notes[0]), 'setup')
})
