import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { plan, preview } from './convert.ts'
import { jobKind, jobName, readJenkinsJob } from './jenkins-job.ts'
import { jobSteps } from './model.ts'
import { scan } from './scan.ts'

const server = path.join(import.meta.dirname, '../../test/fixtures/jenkins-server')
const job = (rel: string) => readJenkinsJob(fs.readFileSync(path.join(server, rel), 'utf8'), rel)

test('scan finds the jobs StageTwo reads, not folders or jobs that take their Jenkinsfile from a repository, and a job called build', () => {
  const r = scan(server)
  assert.deepEqual(
    r.pipelines.map((p) => [p.path, p.format, p.units]),
    [
      ['jobs/nightly-backup/config.xml', 'freestyle', ['nightly-backup']],
      ['jobs/platform/jobs/build/config.xml', 'freestyle', ['platform/build']],
      ['jobs/platform/jobs/deploy/config.xml', 'declarative', ['Plan', 'Apply']],
    ],
  )
  assert.deepEqual(r.pipelines[0].database, ['sqlcmd'])
  assert.equal(jobName('jobs/platform/jobs/deploy/config.xml'), 'platform/deploy')
})

test('a multibranch job points at its repository', () => {
  const info = jobKind(fs.readFileSync(path.join(server, 'jobs/shop/config.xml'), 'utf8'))
  assert.deepEqual(info, { kind: 'repository', url: 'https://git.example.com/shop/shop.git', script: 'Jenkinsfile' })
  assert.throws(() => job('jobs/shop/config.xml'), /takes its pipeline from https:\/\/git\.example\.com\/shop\/shop\.git \(Jenkinsfile\): add that repository/)
})

test('a freestyle job: label, triggers on its branch, parameters, bound credentials, steps and artifacts', () => {
  const p = job('jobs/nightly-backup/config.xml')
  assert.equal(p.name, 'nightly-backup')
  assert.deepEqual(p.agent, { kind: 'label', label: 'windows' })
  assert.deepEqual(p.triggers, [{ kind: 'schedule', cron: '50 2 * * *' }, { kind: 'push', branches: ['main'] }, { kind: 'manual' }])
  assert.deepEqual(p.parameters, [
    { name: 'DATABASE', description: 'The database to back up', type: 'string', default: 'Shop' },
    { name: 'KEEP', type: 'choice', choices: ['7', '30'], default: '7' },
  ])
  const [build, artifacts] = p.jobs[0].groups
  assert.deepEqual(build.env, [
    { name: 'DB_USER', value: { secret: 'SHOP_DB_USER' } },
    { name: 'DB_PASSWORD', value: { secret: 'SHOP_DB_PASSWORD' } },
  ])
  assert.deepEqual(build.steps.map((s) => [s.kind, 'shell' in s ? s.shell : '', s.line]), [['database', 'bat', 53], ['script', 'bat', 56], ['unknown', '', 59]])
  assert.deepEqual(artifacts.steps, [{ kind: 'artifact', paths: ['out/*.bak', 'out/prune.log'], line: 66 }])
  const notes = p.notes.map((n) => n.what)
  assert.ok(notes.includes('The job checks out https://git.example.com/shop/backup.git: put the converted file in that repository.'))
  assert.ok(notes.includes("The post-build action 'Mailer' is not carried over."))
  assert.ok(!notes.some((n) => n.includes('Timestamper')))
})

test('a pipeline job: its script read as a Jenkinsfile, with lines in config.xml and the job\'s own triggers', () => {
  const p = job('jobs/platform/jobs/deploy/config.xml')
  assert.equal(p.name, 'platform-deploy')
  // "Build after other projects" names platform/build: it starts when that one succeeds.
  assert.deepEqual(p.triggers, [{ kind: 'after', pipeline: 'platform-build', line: 16 }, { kind: 'manual' }])
  assert.deepEqual(p.parameters, [{ name: 'DRY_RUN', type: 'boolean', default: 'true' }])
  assert.deepEqual(jobSteps(p.jobs[0]).map((s) => s.line), [32, 38, 39])
  // Not a multibranch job: no note about triggers on the job, they are read.
  assert.ok(!p.notes.some((n) => n.what.startsWith('Triggers set on the Jenkins job')))
})

test('not around a condition that cannot be read runs the steps, as the note says', () => {
  const out = preview(server, 'github').outputs.find((o) => o.path.endsWith('platform-deploy.yml'))!.text
  assert.ok(!out.includes('!(true)'))
  assert.equal(plan(server, { to: 'github' }).pipelines.length, 3)
})
