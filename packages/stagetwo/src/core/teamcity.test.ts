import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { jobSteps, status } from './model.ts'
import { envName, readTeamCityKotlin, readTeamCityXml, references } from './teamcity.ts'
import { readXml } from './xml.ts'

const fixtures = path.join(import.meta.dirname, '../../test/fixtures')
const kotlin = () => readTeamCityKotlin(fs.readFileSync(path.join(fixtures, 'teamcity/.teamcity/settings.kts'), 'utf8'), '.teamcity/settings.kts')

test('Kotlin DSL: build types become jobs in dependency order, steps become named groups', () => {
  const p = kotlin()
  assert.equal(p.name, 'teamcity')
  assert.deepEqual(p.jobs.map((j) => [j.id, j.name, j.needs]), [['build', 'Build and test', []], ['deploy', 'Deploy', ['build']], ['nightly', 'Nightly refresh', []]])
  const build = p.jobs[0]
  assert.deepEqual(build.groups.map((g) => g.name), ['Build', 'Test', 'Version', 'Artifacts'])
  const steps = jobSteps(build)
  assert.deepEqual(steps.map((s) => (s.kind === 'script' ? s.text : s.kind)), ['dotnet build Shop.sln -c Release', 'dotnet test Shop.Tests/Shop.Tests.csproj', 'echo "Building ${APP} ${BUILD_NUMBER} on ${BRANCH_NAME}"\necho "$HOME is home"', 'artifact', 'rm -rf tmp'])
  assert.deepEqual(build.post.always.length, 1, 'the ALWAYS step runs whatever happened')
  assert.deepEqual(steps[3].kind === 'artifact' && steps[3].paths, ['Shop/bin/Release/**', 'reports/*.xml'])
})

test('Kotlin DSL: each job runs on the triggers that start it in TeamCity', () => {
  const p = kotlin()
  assert.deepEqual(p.triggers, [
    { kind: 'push', branches: ['main', 'release/*'] },
    { kind: 'pull-request', branches: [] },
    { kind: 'schedule', cron: '30 2 * * *' },
    { kind: 'manual' },
  ])
  const [build, deploy, nightly] = p.jobs
  // Deploy is started by hand and needs Build, so Build runs on a manual run too.
  assert.deepEqual(build.when, { any: [{ event: 'push' }, { event: 'pull-request' }, { event: 'manual' }] })
  assert.deepEqual(deploy.when, { event: 'manual' })
  assert.deepEqual(nightly.when, { event: 'schedule' })
})

test('Kotlin DSL: parameters, secrets, agents and database steps', () => {
  const p = kotlin()
  assert.deepEqual(p.env, [{ name: 'APP', value: { text: 'shop' } }])
  assert.deepEqual(p.parameters, [{ name: 'DEPLOY_TARGET', type: 'choice', default: 'test', choices: ['test', 'production'], description: 'Where to deploy' }])
  const deploy = p.jobs[1]
  assert.deepEqual(deploy.groups[0].env, [{ name: 'DEPLOY_TARGET', value: { parameter: 'DEPLOY_TARGET' } }, { name: 'DB_PASSWORD', value: { secret: 'DB_PASSWORD' } }])
  const [deployDb, notify] = jobSteps(deploy)
  assert.ok(deployDb.kind === 'database' && deployDb.tool === 'sqlpackage' && deployDb.shell === 'powershell')
  assert.match(deployDb.kind === 'database' ? deployDb.text : '', /TargetServerName:\$env:DEPLOY_TARGET-db \/TargetPassword:\$env:DB_PASSWORD$/)
  assert.ok(notify.kind === 'script' && notify.shell === 'bat', 'a Windows agent runs scripts in cmd')
  assert.deepEqual(p.jobs[2].agent, { kind: 'image', image: 'flyway/flyway:11' })
  const what = p.notes.map((n) => n.what).join('\n')
  assert.match(what, /Create the secret DB_PASSWORD/)
  assert.match(what, /%teamcity\.serverUrl% is not in the file/)
  assert.match(what, /%env\.TEST_DB_URL% is not in the file/)
  assert.match(what, /default branch became main/)
  assert.match(what, /Deploy uses artifacts of Build/)
  assert.equal(status(p), 'partial')
})

test('XML: the same build type shape, from a build-type file', () => {
  const p = readTeamCityXml(fs.readFileSync(path.join(fixtures, 'teamcity/.teamcity/Legacy/buildTypes/Legacy_Package.xml'), 'utf8'), '.teamcity/Legacy/buildTypes/Legacy_Package.xml')
  assert.equal(p.name, 'package-legacy')
  assert.deepEqual(p.triggers, [{ kind: 'schedule', cron: '0 4 * * 0' }])
  const [job] = p.jobs
  assert.equal(job.when, undefined, 'its only trigger is the pipeline\'s only trigger')
  const steps = jobSteps(job)
  assert.deepEqual(steps.map((s) => s.kind), ['script', 'script', 'unknown', 'artifact'])
  assert.equal(steps[0].kind === 'script' && steps[0].text, 'nuget restore Legacy.sln\nmsbuild Legacy.sln /p:Configuration=${CONFIGURATION}')
  assert.equal(steps[1].kind === 'script' && steps[1].text, 'mvn package -DskipTests "-Dkey=${NUGET_KEY}"')
  assert.equal(steps[2].kind === 'unknown' && steps[2].line, 26)
  assert.match(p.notes.map((n) => n.what).join('\n'), /needs Shop_Build first, which is not in this file/)
})

test('references: TeamCity parameters as environment variables, per shell', () => {
  const unknown = new Set<string>()
  const defined = new Set(['deploy.target'])
  assert.equal(references('%env.APP% %build.number% %deploy.target% 100%%', 'sh', defined, unknown), '${APP} ${BUILD_NUMBER} ${DEPLOY_TARGET} 100%')
  assert.equal(references('echo %deploy.target%', 'bat', defined, unknown), 'echo %DEPLOY_TARGET%')
  assert.equal(references('echo %deploy.target%', 'powershell', defined, unknown), 'echo $env:DEPLOY_TARGET')
  assert.deepEqual([...unknown], ['env.APP'])
  assert.equal(envName('teamcity.build.branch'), 'BRANCH_NAME')
})

test('readXml: attributes, entities, CDATA, self-closing elements and lines', () => {
  const root = readXml('<?xml version="1.0"?>\n<a x="1 &amp; 2">\n  <!-- skip -->\n  <b v="line&#xA;two"/>\n  <c><![CDATA[<raw> & ]]>text &lt;</c>\n</a>')!
  assert.equal(root.attrs.x, '1 & 2')
  assert.deepEqual(root.children.map((c) => [c.name, c.line]), [['b', 4], ['c', 5]])
  assert.equal(root.children[0].attrs.v, 'line\ntwo')
  assert.equal(root.children[1].text, '<raw> & text <')
})
