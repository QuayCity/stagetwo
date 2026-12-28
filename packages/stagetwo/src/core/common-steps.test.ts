// The steps and settings most pipelines have, converted rather than left as to-dos: test results,
// approvals, files from another pipeline, time limits, and pipelines that start after each other.

import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import { parse } from 'yaml'
import { azure, writeAzure } from './azure.ts'
import { load } from './convert.ts'
import { github, writeGithub } from './github.ts'
import { gitlab } from './gitlab.ts'
import { readJenkins } from './jenkins.ts'
import { jobSteps, type Pipeline } from './model.ts'

const deployScript = `pipeline {
  agent any
  options { timeout(time: 1, unit: 'HOURS') }
  triggers { upstream(upstreamProjects: 'build', threshold: hudson.model.Result.SUCCESS) }
  stages {
    stage('Fetch') { steps { copyArtifacts projectName: 'build', filter: 'out/app.tgz' } }
    stage('Approve') { steps { timeout(time: 30, unit: 'MINUTES') { input message: 'Deploy to production?' } } }
    stage('Deploy') { steps { timeout(time: 90, unit: 'SECONDS') { sh './deploy.sh' } } }
  }
  post { always { junit 'reports/*.xml' } }
}`

const buildScript = `pipeline {
  agent any
  stages { stage('Build') { steps { sh 'make'; archiveArtifacts 'out/app.tgz' } } }
}`

// Two jobs in the folder 'orders' on a Jenkins server: deploy names build without its folder.
const deploy = () => readJenkins(deployScript, 'jobs/orders/jobs/deploy/config.xml', 'server', undefined, 'orders/deploy')
const build = () => readJenkins(buildScript, 'jobs/orders/jobs/build/config.xml', 'server', undefined, 'orders/build')

test('read: each becomes part of the model, and none of them a to-do', () => {
  const p = deploy()
  assert.equal(p.name, 'orders-deploy')
  assert.deepEqual(p.triggers.filter((t) => t.kind === 'after'), [{ kind: 'after', pipeline: 'orders-build', line: 4 }])
  const [job] = p.jobs
  assert.equal(job.timeout, 60)
  assert.deepEqual(job.approval, { environment: 'approve', line: 7 })
  assert.deepEqual(jobSteps(job).map((s) => [s.kind, 'timeout' in s ? s.timeout : undefined]), [['download', undefined], ['script', 2], ['test-results', undefined]])
  assert.deepEqual(jobSteps(job)[0], { kind: 'download', from: 'orders-build', paths: ['out/app.tgz'], line: 6 })
  // Everything above converted: nothing left to do by hand.
  assert.deepEqual(p.notes, [])
})

test('GitHub: workflow_run, an environment, time limits, gh run download and the test results kept', () => {
  const p = deploy()
  const all = [build(), p]
  const w = parse(writeGithub(p, undefined, all))
  assert.deepEqual(w.on.workflow_run, { workflows: ['orders-build'], types: ['completed'] })
  const job = w.jobs.build
  assert.equal(job.if, "github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success'")
  assert.equal(job.environment, 'approve')
  assert.equal(job['timeout-minutes'], 60)
  assert.deepEqual(job.permissions, { contents: 'read', actions: 'read' })
  const run = job.steps.find((s: { run?: string }) => s.run?.includes('gh run download'))
  assert.match(run.run, /gh run list --workflow orders-build\.yml --status success/)
  assert.match(run.run, /--name orders-build-artifacts --dir out$/)
  assert.deepEqual(run.env, { GH_TOKEN: '${{ github.token }}', GH_REPO: '${{ github.repository }}' })
  assert.equal(job.steps.find((s: { run?: string }) => s.run === './deploy.sh')['timeout-minutes'], 2)
  const tests = job.steps.find((s: { with?: { name?: string } }) => s.with?.name === 'orders-deploy-test-results')
  assert.equal(tests.if, 'always()')
  assert.equal(tests.with.path, 'reports/*.xml')

  assert.deepEqual(github.notes(p, all).map((n) => n.topic), ['approval'])
  // On its own in a repository, it cannot wait for or download from build: those stay to-dos.
  assert.deepEqual(github.notes(p, [p]).map((n) => n.topic), ['approval', 'upstream', 'artifact-dependency'])
  assert.equal(parse(writeGithub(p, undefined, [p])).on.workflow_run, undefined)
})

test('Azure DevOps: a pipeline resource, a deployment job with an environment, the artifacts and test results', () => {
  const p = deploy()
  const w = parse(writeAzure(p))
  assert.deepEqual(w.resources.pipelines, [{ pipeline: 'orders_build', source: 'orders-build', trigger: true }])
  const [job] = w.jobs
  assert.equal(job.deployment, 'build')
  assert.equal(job.environment, 'approve')
  assert.equal(job.timeoutInMinutes, 60)
  const steps = job.strategy.runOnce.deploy.steps
  assert.deepEqual(steps[0], { checkout: 'self' })
  const download = steps.find((s: { task?: string }) => s.task === 'DownloadPipelineArtifact@2')
  assert.equal(download.inputs.pipelineId, '$(resources.pipeline.orders_build.runID)')
  assert.equal(download.inputs.artifactName, 'orders-build-artifacts')
  assert.equal(steps.find((s: { bash?: string }) => s.bash === './deploy.sh').timeoutInMinutes, 2)
  const tests = steps.find((s: { task?: string }) => s.task === 'PublishTestResults@2')
  assert.equal(tests.condition, 'always()')
  assert.equal(tests.inputs.testResultsFiles, 'reports/*.xml')
  assert.ok(azure.notes(p).some((n) => n.topic === 'approval' && n.what.includes("environment 'approve'")))
})

test('GitLab: the child pipeline waits for build, a manual job, a JUnit report; files from build stay a to-do', () => {
  const p = deploy()
  const all = [build(), p]
  const [root, , child] = gitlab.files(all)
  assert.deepEqual(parse(root.text)['orders-deploy'].needs, ['orders-build'])
  const job = parse(child.text).build
  assert.equal(job.when, 'manual')
  assert.equal(job.allow_failure, false)
  assert.equal(job.environment, 'approve')
  assert.equal(job.timeout, '60 minutes')
  assert.deepEqual(job.artifacts, { when: 'always', reports: { junit: ['reports/*.xml'] } })
  assert.deepEqual(gitlab.notes(p, all).map((n) => n.topic).filter((t) => t !== 'image'), ['artifact-dependency', 'approval', 'timeout'])
  assert.ok(gitlab.notes(p, [p]).some((n) => n.topic === 'upstream'))
})

test('a conditional approval says the job now always waits', () => {
  const p = readJenkins(`pipeline {
  agent any
  stages {
    stage('Approve') {
      when { branch 'main' }
      input { message 'Ship it?' }
      steps { sh 'echo ok' }
    }
  }
}`, 'Jenkinsfile', 'repo')
  assert.deepEqual(p.jobs[0].approval, { environment: 'approve', line: 6 })
  assert.ok(p.notes.some((n) => n.topic === 'approval' && n.where === 'file' && /only asked for the approval in 'Approve' when branch 'main'/.test(n.what)))
})

test('freestyle jobs: JUnit results, Copy Artifact, an absolute time limit, and Build other projects', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-common-'))
  try {
    const job = (name: string, inner: string) => {
      fs.mkdirSync(path.join(dir, 'jobs/app/jobs', name), { recursive: true })
      fs.writeFileSync(path.join(dir, 'jobs/app/jobs', name, 'config.xml'), `<?xml version='1.1' encoding='UTF-8'?>\n<project>\n  <scm class="hudson.scm.NullSCM"/>\n${inner}\n</project>\n`)
    }
    job('build', `  <builders>
    <hudson.tasks.Shell><command>make test</command></hudson.tasks.Shell>
  </builders>
  <publishers>
    <hudson.tasks.junit.JUnitResultArchiver><testResults>out/tests/*.xml, more/*.xml</testResults></hudson.tasks.junit.JUnitResultArchiver>
    <hudson.tasks.BuildTrigger><childProjects>deploy</childProjects><threshold><name>SUCCESS</name></threshold></hudson.tasks.BuildTrigger>
  </publishers>
  <buildWrappers>
    <hudson.plugins.build__timeout.BuildTimeoutWrapper>
      <strategy class="hudson.plugins.build_timeout.impl.AbsoluteTimeOutStrategy"><timeoutMinutes>45</timeoutMinutes></strategy>
    </hudson.plugins.build__timeout.BuildTimeoutWrapper>
  </buildWrappers>`)
    job('deploy', `  <builders>
    <hudson.plugins.copyartifact.CopyArtifact><project>build</project><filter>out/*.zip</filter></hudson.plugins.copyartifact.CopyArtifact>
    <hudson.tasks.Shell><command>./deploy.sh</command></hudson.tasks.Shell>
  </builders>`)
    const ps = load(dir).entries.map((e) => e.pipeline!) as Pipeline[]
    const b = ps.find((p) => p.name === 'app-build')!
    const d = ps.find((p) => p.name === 'app-deploy')!
    assert.equal(b.jobs[0].timeout, 45)
    assert.deepEqual(b.jobs[0].post.always, [{ kind: 'test-results', paths: ['out/tests/*.xml', 'more/*.xml'], line: 8 }])
    assert.deepEqual(d.triggers.find((t) => t.kind === 'after'), { kind: 'after', pipeline: 'app-build', line: 9 })
    assert.equal(jobSteps(d.jobs[0])[0].kind, 'download')
    assert.ok(!b.notes.some((n) => /JUnitResultArchiver|BuildTrigger|BuildTimeoutWrapper/.test(n.what)), b.notes.map((n) => n.what).join('\n'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
