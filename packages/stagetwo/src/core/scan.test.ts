import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import { StageTwoError } from './errors.ts'
import { databaseTools, isJenkinsfile, readJenkinsfile, readTeamCityKotlin, readTeamCityXml, scan, scanTable } from './scan.ts'

const shop = path.join(import.meta.dirname, '../../test/fixtures/shop')

test('Jenkinsfile names', () => {
  for (const name of ['Jenkinsfile', 'Jenkinsfile.release', 'deploy.jenkinsfile']) assert.ok(isJenkinsfile(name), name)
  for (const name of ['jenkinsfile.txt', 'MyJenkinsfile', 'Jenkins.groovy']) assert.ok(!isJenkinsfile(name), name)
})

test('declarative and scripted Jenkinsfiles, without commented-out stages', () => {
  const declarative = readJenkinsfile(fs.readFileSync(path.join(shop, 'Jenkinsfile'), 'utf8'))
  assert.equal(declarative.format, 'declarative')
  assert.deepEqual(declarative.units, ['Build', 'Test', 'Migrate database', 'Deploy'])

  const scripted = readJenkinsfile("node {\n  stage('One') { sh 'true' }\n}\n")
  assert.deepEqual(scripted, { format: 'scripted', units: ['One'] })

  assert.equal(readJenkinsfile('echo "hello"').format, 'unknown')
})

test('a // inside a string is not a comment', () => {
  const r = readJenkinsfile("pipeline {\n  stages {\n    stage('Fetch') { steps { sh 'curl https://example.com' } }\n  }\n}\n")
  assert.deepEqual(r.units, ['Fetch'])
})

test('TeamCity Kotlin DSL: build names, falling back to the object name', () => {
  assert.deepEqual(readTeamCityKotlin(fs.readFileSync(path.join(shop, '.teamcity/settings.kts'), 'utf8')), ['Build and test', 'Deploy database'])
  assert.deepEqual(readTeamCityKotlin('object Nameless : BuildType({\n  steps {}\n})'), ['Nameless'])
})

test('TeamCity XML: only build-type files count', () => {
  assert.deepEqual(readTeamCityXml(fs.readFileSync(path.join(shop, '.teamcity/Shop/buildTypes/Shop_Nightly.xml'), 'utf8')), ['Nightly'])
  assert.equal(readTeamCityXml('<project><name>Shop</name></project>'), undefined)
})

test('database tools', () => {
  assert.deepEqual(databaseTools('flyway migrate && SqlPackage /Action:Publish'), ['flyway', 'sqlpackage'])
  assert.deepEqual(databaseTools('Invoke-Sqlcmd -InputFile x.sql; liftoff -e prod migrate'), ['liftoff', 'sqlcmd'])
  assert.deepEqual(databaseTools('npm test'), [])
  assert.deepEqual(databaseTools('deploy Shop.dacpac'), ['sqlpackage'])
})

test('scan a repository', () => {
  const r = scan(shop)
  assert.deepEqual(
    r.pipelines.map((p) => [p.path, p.source, p.format, p.units.length, p.database]),
    [
      ['.teamcity/Shop/buildTypes/Shop_Nightly.xml', 'teamcity', 'xml', 1, ['sqlcmd']],
      ['.teamcity/settings.kts', 'teamcity', 'kotlin-dsl', 2, ['sqlpackage']],
      ['Jenkinsfile', 'jenkins', 'declarative', 4, ['flyway']],
      ['ci/Jenkinsfile.release', 'jenkins', 'scripted', 2, []],
    ],
  )
  assert.match(scanTable(r), /^Found 4 pipelines\n/)
})

test('scan skips dependency and build folders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-scan-'))
  for (const skip of ['node_modules/some-lib', 'build', '.git']) {
    fs.mkdirSync(path.join(dir, skip), { recursive: true })
    fs.writeFileSync(path.join(dir, skip, 'Jenkinsfile'), 'pipeline {}')
  }
  const r = scan(dir)
  assert.deepEqual(r.pipelines, [])
  assert.equal(scanTable(r), `No Jenkins or TeamCity pipelines found in ${r.root}`)
})

test('scan of a folder that is not there', () => {
  assert.throws(() => scan(path.join(os.tmpdir(), 'bl-no-such-folder')), (e) => e instanceof StageTwoError && e.code === 'STAGETWO_IO' && e.exitCode === 10)
})

test('a shared library: one pipeline per vars/ step, src/ is not one', () => {
  const r = scan(path.join(import.meta.dirname, '../../test/fixtures/shop-steps'))
  assert.deepEqual(r.pipelines.map((p) => [p.path, p.format]), ['buildDotnet', 'deployShop', 'dotnetApp', 'legacy'].map((s) => [`vars/${s}.groovy`, 'library']))
  assert.deepEqual(r.pipelines[0].units, ['buildDotnet'])
  assert.match(scanTable(r), /Jenkins \(shared library\)/)
})
