import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { test } from 'node:test'
import { readJenkins } from './jenkins.ts'
import { inline, isLibraryStep, libraryStep, readLibraryStep } from './library.ts'
import { jobSteps, type LibraryStep } from './model.ts'

const dir = path.join(import.meta.dirname, '../../test/fixtures/shop-steps')
const step = (name: string) => readLibraryStep(fs.readFileSync(path.join(dir, `vars/${name}.groovy`), 'utf8'), `vars/${name}.groovy`, 'shop-steps')
const read = (text: string) => readLibraryStep(text, 'vars/x.groovy', 'lib')
const script = (p: ReturnType<typeof read>) => {
  const s = jobSteps(p.jobs[0])[0]
  return s.kind === 'script' ? { kind: s.kind, shell: s.shell, text: s.text } : s
}

test('a step with a Map config: inputs with their defaults, steps read by the Jenkins reader', () => {
  const p = step('buildDotnet')
  assert.deepEqual(p.shared, { library: 'shop-steps', step: 'buildDotnet', shape: 'steps', map: true })
  assert.deepEqual(p.parameters, [
    { name: 'SOLUTION', type: 'string', default: 'app.sln', description: 'solution' },
    { name: 'CONFIGURATION', type: 'string', default: 'Release', description: 'configuration' },
  ])
  assert.equal(p.jobs.length, 1)
  assert.equal(jobSteps(p.jobs[0]).length, 1)
  assert.deepEqual(script(p), { kind: 'script', shell: 'bat', text: 'dotnet build %SOLUTION% -c %CONFIGURATION%' })
  assert.deepEqual(p.notes, [])
})

test('a step that wraps a stage is a jobs shape, and its credential a secret', () => {
  const p = step('deployShop')
  assert.equal(p.shared?.shape, 'jobs')
  assert.equal(p.jobs[0].groups[0].name, 'Deploy')
  const envs = p.jobs[0].groups[0].steps.flatMap((s) => ('env' in s ? (s.env ?? []) : []))
  assert.ok(envs.some((v) => v.name === 'DB_URL' && 'secret' in v.value && v.value.secret === 'SHOP_DB_URL'))
})

test('a whole pipeline in the library', () => {
  const p = step('dotnetApp')
  assert.equal(p.shared?.shape, 'jobs')
  assert.deepEqual(p.jobs.flatMap((j) => j.groups.map((g) => g.name)), ['Build', 'Test'])
  assert.deepEqual(p.parameters.map((x) => x.name), ['TARGET'])
  assert.deepEqual(p.triggers, [])
})

test('positional parameters; one without a default is empty when a call leaves it out', () => {
  const p = read(`def call(String solution, String target = 'x') { sh "build \${solution} \${target}" }`)
  assert.deepEqual(p.parameters, [
    { name: 'SOLUTION', type: 'string', default: '', description: 'solution' },
    { name: 'TARGET', type: 'string', default: 'x', description: 'target' },
  ])
  assert.deepEqual(script(p), { kind: 'script', shell: 'sh', text: 'build $SOLUTION $TARGET' })
})

test('def v = m.x ?: error(...) or another literal names x as v', () => {
  const p = read(`def call(Map args = [:]) {
  def solution = args.solution ?: error('solution is required')
  def tries = args.tries ?: 3
  def label = args.label ?: "nightly"
  sh "build \${solution} \${tries} \${label}"
}`)
  assert.deepEqual(p.parameters, [
    { name: 'SOLUTION', type: 'string', default: '', description: 'solution' },
    { name: 'TRIES', type: 'string', default: '3', description: 'tries' },
    { name: 'LABEL', type: 'string', default: 'nightly', description: 'label' },
  ])
  assert.deepEqual(script(p), { kind: 'script', shell: 'sh', text: 'build $SOLUTION $TRIES $LABEL' })
  assert.deepEqual(p.notes, [])
})

test("m.get('x', d) is the input x with the default d, not an input called get", () => {
  const p = read(`def call(Map args) {
  sh "test \${args.get('filter', 'all')} \${args.get('verbosity')}"
}`)
  assert.deepEqual(p.parameters, [
    { name: 'FILTER', type: 'string', default: 'all', description: 'filter' },
    { name: 'VERBOSITY', type: 'string', default: '', description: 'verbosity' },
  ])
  assert.deepEqual(script(p), { kind: 'script', shell: 'sh', text: 'test $FILTER $VERBOSITY' })
})

test('parameter names become upper-case variables', () => {
  const p = read(`def call(Map config) {\n  sh "echo \${config.dbURL}"\n}`)
  assert.deepEqual(p.parameters, [{ name: 'DBURL', type: 'string', default: '', description: 'dbURL' }])
  assert.deepEqual(script(p), { kind: 'script', shell: 'sh', text: 'echo $DBURL' })
})

test('two names that are one upper-case variable are one input, with a to-do', () => {
  const p = read(`def call(Map config) {\n  sh "echo \${config.dbURL} \${config.dbUrl}"\n}`)
  assert.deepEqual(p.parameters.map((x) => x.name), ['DBURL'])
  assert.deepEqual(p.notes.map((n) => [n.topic, n.what]), [['groovy', 'The inputs dbURL and dbUrl of the library step x are both the input DBURL on the new platforms: rename one of them.']])
})

test('Groovy the reader does not follow stays a to-do, with its line in the file', () => {
  const p = step('legacy')
  const note = p.notes.find((n) => n.topic === 'groovy')
  assert.equal(note?.line, 4)
  // its marker too, and copied into a caller it still names the library's file
  assert.deepEqual(jobSteps(p.jobs[0]).map((s) => [s.kind, s.line]), [['script', 3], ['unknown', 4]])
  assert.deepEqual(libraryStep(p).steps.filter((s) => s.kind === 'unknown').map((s) => 'file' in s && s.file), ['vars/legacy.groovy'])
})

test('no call() is a to-do', () => {
  const p = read(`def other() { sh 'x' }`)
  assert.deepEqual(p.jobs, [])
  assert.deepEqual(p.notes, [{ kind: 'shared-library', topic: 'shared-library', where: 'file', what: 'The library step x has no call(): convert it by hand.' }])
})

test('isLibraryStep', () => {
  assert.equal(isLibraryStep('vars/deployShop.groovy'), true)
  assert.equal(isLibraryStep('vars/sub/x.groovy'), false)
  assert.equal(isLibraryStep('src/com/shop/Util.groovy'), false)
  assert.equal(isLibraryStep('vars/deployShop.txt'), false)
})

const lib = (library: string, step: string, inputs: string[] = []): LibraryStep => ({ library, step, shape: 'steps', inputs, steps: [] })

test('a step name in two libraries resolves to the one @Library loads', () => {
  const p = readJenkins(`@Library('b') _\ndeploy()`, 'Jenkinsfile', 'x', { libraries: [lib('a', 'deploy'), lib('b', 'deploy')] })
  const s = jobSteps(p.jobs[0])[0]
  assert.ok(s.kind === 'library')
  assert.equal(s.library, 'b')
  assert.equal(s.ref, 'main')
  assert.ok(!p.notes.some((n) => n.kind === 'shared-library'))
})

test('a library not in the project is one to-do per file, at its first @Library', () => {
  const p = readJenkins(`sh 'x'\n@Library('infra') _\n@Library('infra@v2') _\ndeploy()`, 'Jenkinsfile', 'x')
  assert.deepEqual(p.notes.filter((n) => n.kind === 'shared-library').map((n) => n.line), [2])
})

test('a positional call to a step that takes a Map stays unknown', () => {
  const names = { libraries: [{ ...lib('lib', 'deploy', ['ENV']), map: true as const }] }
  const p = readJenkins(`@Library('lib') _\ndeploy('x')\ndeploy(env: 'x')`, 'Jenkinsfile', 'x', names)
  assert.deepEqual(jobSteps(p.jobs[0]).map((s) => s.kind), ['unknown', 'library'])
  assert.ok(p.notes.some((n) => n.topic === 'jenkins-step:deploy' && n.line === 2))
  assert.equal(libraryStep(read(`def call(Map c) { sh "x \${c.env}" }`)).map, true)
  assert.equal(libraryStep(read(`def call(String env) { sh "x \${env}" }`)).map, undefined)
})

test('a call with a value that is not a literal stays unknown', () => {
  const names = { libraries: [lib('shop-steps', 'buildDotnet', ['SOLUTION'])] }
  const p = readJenkins(`@Library('shop-steps') _\nbuildDotnet(solution: someVar)`, 'Jenkinsfile', 'x', names)
  assert.equal(jobSteps(p.jobs[0])[0].kind, 'unknown')
  assert.ok(p.notes.some((n) => n.topic === 'jenkins-step:buildDotnet'))
  const q = readJenkins(`@Library('shop-steps') _\nbuildDotnet(solution: params.SLN)\nbuildDotnet(env.SLN)`, 'Jenkinsfile', 'x', names)
  assert.deepEqual(jobSteps(q.jobs[0]).map((s) => s.kind === 'library' && s.inputs), [[{ name: 'SOLUTION', value: { parameter: 'SLN' } }], [{ name: 'SOLUTION', value: { text: '$SLN' } }]])
})

test('a library step calling another is inlined; recursion stops', () => {
  const files = { 'vars/a.groovy': `def call() {\n  b(name: 'x')\n}`, 'vars/b.groovy': `def call(Map c) {\n  sh "echo \${c.name}"\n  a()\n}` }
  const once = Object.entries(files).map(([f, t]) => readLibraryStep(t, f, 'lib'))
  const names = { libraries: once.map(libraryStep) }
  const ps = Object.entries(files).map(([f, t]) => readLibraryStep(t, f, 'lib', names))
  inline(ps)
  const steps = jobSteps(ps[0].jobs[0])
  assert.deepEqual(steps.map((s) => s.kind), ['script', 'unknown'])
  assert.ok(steps[0].kind === 'script' && steps[0].text === 'echo $NAME')
  assert.deepEqual(steps[0].kind === 'script' && steps[0].env, [{ name: 'NAME', value: { text: 'x' } }])
  assert.ok(ps[0].notes.some((n) => n.topic === 'jenkins-step:a'))
})

test('a double-quoted input may only fill in env.X, params.X and the server variables', () => {
  const names = { libraries: [lib('lib', 'x', ['E'])] }
  const read = (arg: string) => readJenkins(`@Library('lib') _\nx(e: ${arg})`, 'Jenkinsfile', 'x', names)
  const input = (arg: string) => {
    const s = jobSteps(read(arg).jobs[0])[0]
    return s.kind === 'library' ? s.inputs : s.kind
  }
  assert.deepEqual(input('"${env.BRANCH_NAME}"'), [{ name: 'E', value: { text: '${BRANCH_NAME}' } }])
  assert.deepEqual(input('"build-${params.X}"'), [{ name: 'E', value: { text: 'build-${X}' } }])
  assert.deepEqual(input('"${BUILD_NUMBER}"'), [{ name: 'E', value: { text: '${BUILD_NUMBER}' } }])
  for (const code of ['"${foo.bar()}"', '"${target}"']) {
    const p = read(code)
    assert.equal(jobSteps(p.jobs[0])[0].kind, 'unknown', code)
    assert.deepEqual(p.notes.map((n) => n.topic), ['jenkins-step:x', 'job-triggers'], code)
  }
})

test("a parameter's name in a single-quoted string is the shell's, not the input", () => {
  // Groovy fills in neither string: the shell reads its own $name and prints config.name as is
  assert.deepEqual(script(read("def call(name) {\n  sh 'for name in a b; do echo $name; done'\n}\n")), { kind: 'script', shell: 'sh', text: 'for name in a b; do echo $name; done' })
  assert.deepEqual(script(read("def call(Map config) {\n  sh 'echo config.name'\n}\n")), { kind: 'script', shell: 'sh', text: 'echo config.name' })
  // a double-quoted one is filled in
  assert.deepEqual(script(read('def call(name) {\n  sh "echo $name"\n}\n')), { kind: 'script', shell: 'sh', text: 'echo $NAME' })
})
