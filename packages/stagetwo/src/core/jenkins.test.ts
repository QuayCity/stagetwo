import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { interpolate, jenkinsCron, pipelineName, readJenkins } from './jenkins.ts'
import { jobSteps, secretName, status } from './model.ts'

const fixtures = path.join(import.meta.dirname, '../../test/fixtures')
const read = (text: string) => readJenkins(text, 'Jenkinsfile', 'repo')

test('names for the output', () => {
  assert.equal(pipelineName('Jenkinsfile', 'Shop App'), 'shop-app')
  assert.equal(pipelineName('ci/Jenkinsfile', 'shop'), 'ci')
  assert.equal(pipelineName('ci/Jenkinsfile.release', 'shop'), 'release')
  assert.equal(pipelineName('deploy.jenkinsfile', 'shop'), 'deploy')
  assert.equal(secretName('shop-db.url'), 'SHOP_DB_URL')
})

test('a declarative pipeline with one agent is one job; stages are named groups', () => {
  const p = readJenkins(fs.readFileSync(path.join(fixtures, 'shop/Jenkinsfile'), 'utf8'), 'Jenkinsfile', 'shop')
  assert.equal(p.jobs.length, 1)
  assert.deepEqual(p.jobs[0].groups.map((g) => g.name), ['Build', 'Test', 'Migrate database', 'Deploy'])
  assert.deepEqual(p.jobs[0].groups[3].when, { branch: 'main' })
  assert.deepEqual(p.env, [{ name: 'FLYWAY_URL', value: { secret: 'SHOP_DB_URL' } }])
  assert.equal(p.jobs[0].groups[2].steps[0].kind, 'database')
  assert.equal(status(p), 'converted')
})

test('stages with their own agent become jobs in a row', () => {
  const p = read("pipeline {\n agent none\n stages {\n  stage('A') { agent { label 'linux' }\n steps { sh 'a' } }\n  stage('B') { agent { docker 'node:24' }\n steps { sh 'b' } }\n }\n}")
  assert.deepEqual(p.jobs.map((j) => [j.id, j.needs, j.agent]), [['a', [], { kind: 'label', label: 'linux' }], ['b', ['a'], { kind: 'image', image: 'node:24' }]])
})

test('scripted pipelines: node, stage and the steps inside', () => {
  const p = readJenkins(fs.readFileSync(path.join(fixtures, 'shop/ci/Jenkinsfile.release'), 'utf8'), 'ci/Jenkinsfile.release', 'shop')
  assert.deepEqual(p.agent, { kind: 'label', label: 'windows' })
  assert.deepEqual(p.jobs[0].groups.map((g) => [g.name, g.steps.map((s) => s.kind)]), [['Checkout', []], ['Package', ['script']]])
})

test('the full fixture: parameters, triggers, credentials, conditions, post, code kept as markers', () => {
  const p = readJenkins(fs.readFileSync(path.join(fixtures, 'full/Jenkinsfile'), 'utf8'), 'Jenkinsfile', 'full')
  assert.deepEqual(p.parameters.map((q) => [q.name, q.type, q.default]), [['TARGET_ENV', 'string', 'test'], ['DRY_RUN', 'boolean', 'true'], ['REGION', 'choice', 'eu']])
  assert.deepEqual(p.triggers.map((t) => t.kind), ['push', 'pull-request', 'schedule'])
  const steps = jobSteps(p.jobs[0])
  assert.deepEqual(steps.map((s) => s.kind), ['script', 'script', 'artifact', 'script', 'unknown', 'unknown', 'database', 'script', 'script'])
  const login = steps[3]
  assert.ok(login.kind === 'script')
  assert.deepEqual(login.env?.map((v) => v.name), ['REG_USER', 'REG_PASS'])
  assert.equal(steps[1].kind === 'script' && steps[1].dir, 'web')
  assert.deepEqual(p.jobs[0].groups[1].when, { any: [{ branch: 'main' }, { branch: 'release/*' }] })
  assert.equal(status(p), 'partial')
  const what = p.notes.map((n) => n.what).join('\n')
  assert.match(what, /shared library/)
  assert.match(what, /'slackSend'/)
  assert.match(what, /Create the secret REGISTRY_PASSWORD: the password of the Jenkins credential 'registry'/)
})

test('Groovy interpolation becomes plain environment variables, per shell', () => {
  assert.equal(interpolate('a ${env.X} ${params.Y} $Z \\$HOME', 'sh', undefined, 1), 'a ${X} ${Y} $Z $HOME')
  assert.equal(interpolate('echo ${X}', 'bat', undefined, 1), 'echo %X%')
  assert.equal(interpolate('echo ${X}', 'powershell', undefined, 1), 'echo $env:X')
  assert.equal(interpolate("${x.y('z')}", 'sh', undefined, 1), "${x.y('z')}")
})

test('Jenkins cron: H is a stable number, @daily is spelled out', () => {
  assert.equal(jenkinsCron('H 2 * * 1-5', 'shop'), jenkinsCron('H 2 * * 1-5', 'shop'))
  assert.match(jenkinsCron('H 2 * * 1-5', 'shop')!, /^\d+ 2 \* \* 1-5$/)
  assert.match(jenkinsCron('@daily', 'shop')!, /^\d+ \d+ \* \* \*$/)
  assert.match(jenkinsCron('H(0-5) * * * *', 'x')!, /^[0-5] /)
  assert.equal(jenkinsCron('nonsense', 'x'), undefined)
})

test('conditions that cannot be read run as if true, with a note', () => {
  const p = read("pipeline {\n agent any\n stages {\n  stage('A') {\n   when { expression { return env.X == 'y' } }\n   steps { sh 'a' }\n  }\n }\n}")
  assert.ok(p.jobs[0].groups[0].when && 'raw' in p.jobs[0].groups[0].when)
  assert.ok(p.notes.some((n) => n.kind === 'condition' && n.line === 5))
})

test('timestamps and ansiColor as options need no note, other options do', () => {
  const p = read(`pipeline {
  agent any
  options {
    timestamps()
    ansiColor('xterm')
    buildDiscarder(logRotator(numToKeepStr: '10'))
  }
  stages { stage('Build') { steps { sh 'make' } } }
}`)
  assert.deepEqual(p.notes.map((n) => n.what).filter((w) => w.startsWith('The option')), ["The option buildDiscarder(logRotator(numToKeepStr: '10')) is not carried over."])
})

test('echo with variables keeps them for the shell to fill in; plain text stays in single quotes', () => {
  const p = read(`pipeline {
  agent any
  stages {
    stage('Deploy') {
      steps {
        echo "Deploying to \${params.ENVIRONMENT} as $USER"
        echo 'Costs $5, "quoted"'
        echo "Say \\"hi\\""
        echo "Tag \\"$TAG\\" from \`git\`"
      }
    }
  }
}`)
  assert.deepEqual(jobSteps(p.jobs[0]).map((s) => ('text' in s ? s.text : '')), [
    'echo "Deploying to ${ENVIRONMENT} as $USER"',
    `echo 'Costs $5, "quoted"'`,
    `echo 'Say "hi"'`,
    'echo "Tag \\"$TAG\\" from \\`git\\`"',
  ])
})
