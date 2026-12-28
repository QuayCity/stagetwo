import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import { parse as parseYaml } from 'yaml'
import { convert, load, plan, preview } from './convert.ts'
import { StageTwoError } from './errors.ts'
import { expression } from './github.ts'
import { jobSteps } from './model.ts'

const fixtures = path.join(import.meta.dirname, '../../test/fixtures')
const golden = path.join(import.meta.dirname, '../../test/golden')

/** Every file under dir, relative, forward slashes. */
const files = (dir: string): string[] => (fs.readdirSync(dir, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replace(/\\/g, '/')).sort()

test('every target: the written files match the golden files byte for byte', () => {
  for (const name of ['shop', 'full', 'teamcity']) {
    const written: string[] = []
    for (const to of ['github', 'azure-devops', 'gitlab'] as const) {
      const { outputs } = preview(path.join(fixtures, name), to, { outputDir: os.tmpdir() })
      for (const o of outputs) assert.equal(o.text, fs.readFileSync(path.join(golden, name, o.path), 'utf8'), `${name} ${to} ${o.path}`)
      written.push(...outputs.map((o) => o.path))
    }
    assert.deepEqual(written.sort(), files(path.join(golden, name)), 'no golden file left over')
  }
})

test('the golden files are valid YAML that reads back as written', () => {
  for (const name of ['shop', 'full', 'teamcity']) {
    for (const f of files(path.join(golden, name))) {
      const text = fs.readFileSync(path.join(golden, name, f), 'utf8')
      const doc = parseYaml(text, { strict: true, uniqueKeys: true })
      assert.equal(typeof doc, 'object', f)
    }
  }
  // Values YAML 1.1 would read as something else stay strings.
  const azure = parseYaml(fs.readFileSync(path.join(golden, 'full/.azure-pipelines/full.yml'), 'utf8'))
  assert.deepEqual(azure.trigger, { branches: { include: ['*'] } })
  const gitlab = parseYaml(fs.readFileSync(path.join(golden, 'full/.gitlab-ci.yml'), 'utf8'))
  assert.deepEqual(gitlab.variables.DRY_RUN, { value: 'true', options: ['true', 'false'], description: 'Only show what would change' })
  assert.match(gitlab.build.script[1], /^# Release[\s\S]*\nfi$/)
})

test('GitLab: one pipeline is .gitlab-ci.yml; several are child pipelines started from it', () => {
  const one = preview(path.join(fixtures, 'shop'), 'gitlab', { only: ['Jenkinsfile'] })
  assert.deepEqual(one.outputs.map((o) => [o.path, o.pipelines]), [['.gitlab-ci.yml', ['Jenkinsfile']]])
  const all = preview(path.join(fixtures, 'shop'), 'gitlab')
  assert.deepEqual(all.outputs.map((o) => o.path), ['.gitlab-ci.yml', '.gitlab/ci/nightly.yml', '.gitlab/ci/teamcity.yml', '.gitlab/ci/shop.yml', '.gitlab/ci/release.yml'])
  assert.match(all.outputs[0].text, /include: \.gitlab\/ci\/shop\.yml/)
  // In the plan, each pipeline points at its own file, not at the root.
  const r = plan(path.join(fixtures, 'shop'))
  assert.equal(r.pipelines.find((p) => p.path === 'Jenkinsfile')!.files.gitlab, '.gitlab/ci/shop.yml')
})

test('targets add their own notes: a schedule on GitLab, creating the pipeline on Azure DevOps', () => {
  const r = plan(path.join(fixtures, 'full'))
  const p = r.pipelines[0]
  assert.deepEqual(r.targets, ['github', 'azure-devops', 'gitlab'])
  assert.deepEqual(p.target_notes.github, [])
  assert.match(p.target_notes['azure-devops']!.map((n) => n.what).join('\n'), /Create a pipeline in Azure DevOps from \.azure-pipelines\/full\.yml/)
  assert.match(p.target_notes.gitlab!.map((n) => n.what).join('\n'), /pipeline schedule with the cron '\d+ 2 \* \* 1-5'/)
  // A note to fix in the file makes the pipeline partly converted on that platform only.
  const shop = plan(path.join(fixtures, 'shop')).pipelines.find((x) => x.path === 'Jenkinsfile')!
  assert.deepEqual(shop.status, { github: 'converted', 'azure-devops': 'converted', gitlab: 'partial' })
})

test('plan: a status per pipeline and target, Jenkins and TeamCity alike', () => {
  const r = plan(path.join(fixtures, 'shop'))
  assert.deepEqual(r.targets, ['github', 'azure-devops', 'gitlab'])
  assert.deepEqual(Object.fromEntries(r.pipelines.map((p) => [p.path, p.status.github])), {
    '.teamcity/Shop/buildTypes/Shop_Nightly.xml': 'converted',
    '.teamcity/settings.kts': 'converted',
    Jenkinsfile: 'converted',
    'ci/Jenkinsfile.release': 'converted',
  })
  assert.equal(r.pipelines.find((p) => p.path === 'Jenkinsfile')!.files.github, '.github/workflows/shop.yml')
  assert.throws(() => plan(path.join(fixtures, 'shop'), { only: ['nope'] }), /nope is not a pipeline/)
})

test('convert writes the files, and never overwrites without force', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-convert-'))
  try {
    const r = convert(path.join(fixtures, 'shop'), 'github', { outputDir: out, only: ['Jenkinsfile'] })
    assert.deepEqual(r.written.map((w) => [w.repo, w.path]), [['shop', '.github/workflows/shop.yml']])
    assert.ok(r.notes.some((n) => n.kind === 'secret' && n.pipeline === 'Jenkinsfile'))
    assert.throws(
      () => convert(path.join(fixtures, 'shop'), 'github', { outputDir: out, only: ['Jenkinsfile'] }),
      (e: StageTwoError) => e.code === 'STAGETWO_EXISTS' && e.exitCode === 21 && /shop\.yml/.test(e.message),
    )
    assert.deepEqual(convert(path.join(fixtures, 'shop'), 'github', { outputDir: out, only: ['Jenkinsfile'], force: true }).written.map((w) => w.path), ['.github/workflows/shop.yml'])
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
})

test('conditions as GitHub expressions', () => {
  assert.equal(expression({ branch: 'main' }), "github.ref_name == 'main'")
  assert.equal(expression({ branch: 'release/*' }), "startsWith(github.ref_name, 'release/')")
  assert.equal(expression({ not: { pullRequest: true } }), "!(github.event_name == 'pull_request')")
  assert.equal(expression({ all: [{ tag: true }, { branch: 'x' }] }), "(startsWith(github.ref, 'refs/tags/')) && (github.ref_name == 'x')")
  assert.equal(expression({ all: [] }), 'true')
})

const library = path.join(fixtures, 'library-project')
const pipelineOf = (file: string) => load(library).entries.find((e) => e.repo === 'orders' && e.found.path === file)!.pipeline!

test('library calls become library steps, with the ref of @Library', () => {
  const p = pipelineOf('Jenkinsfile')
  assert.equal(p.jobs.length, 1)
  const steps = jobSteps(p.jobs[0])
  assert.equal(steps.length, 1)
  const { original: _, line: __, steps: inner, ...s } = steps[0] as Extract<(typeof steps)[0], { kind: 'library' }>
  assert.deepEqual(s, { kind: 'library', library: 'shop-steps', step: 'dotnetApp', ref: 'v2', shape: 'jobs', inputs: [{ name: 'TARGET', value: { text: 'orders' } }] })
  assert.deepEqual(inner, [])
  assert.ok(!p.notes.some((n) => n.kind === 'shared-library'))
  // a steps shape carries the library step's steps
  const deploy = jobSteps(pipelineOf('ci/Jenkinsfile.deploy').jobs[0])
  assert.deepEqual(deploy.map((x) => x.kind), ['library', 'script', 'library'])
  assert.ok(deploy[0].kind === 'library' && deploy[0].shape === 'steps' && deploy[0].steps.length === 1)
})

test('a call without @ref gets the version the server set for the library', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-libver-'))
  fs.cpSync(path.join(fixtures, 'shop-steps'), path.join(dir, 'shop-steps'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'server'))
  fs.writeFileSync(path.join(dir, 'server/Jenkinsfile'), "@Library('shop-steps') _\ndotnetApp(target: 'orders')\n")
  fs.writeFileSync(path.join(dir, 'server/stagetwo-server.json'), JSON.stringify({ server: 'jenkins', url: 'http://x', libraries: [{ name: 'shop-steps', version: 'release' }] }))
  fs.mkdirSync(path.join(dir, 'project'))
  fs.writeFileSync(path.join(dir, 'project/stagetwo.toml'), '[project]\nname = "p"\n\n[[repos]]\npath = "../shop-steps"\n\n[[repos]]\npath = "../server"\n')
  const p = load(path.join(dir, 'project')).entries.find((e) => e.repo === 'server')!.pipeline!
  const s = jobSteps(p.jobs[0])[0]
  assert.ok(s.kind === 'library' && s.ref === 'release')
})

test("a library repository named as the end of a server library's address takes that library's name", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-libname-'))
  fs.cpSync(path.join(fixtures, 'shop-steps'), path.join(dir, 'pipeline-library'), { recursive: true })
  fs.cpSync(path.join(fixtures, 'shop-steps'), path.join(dir, 'named'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'server'))
  fs.writeFileSync(path.join(dir, 'server/Jenkinsfile'), "@Library('orders-steps') _\ndotnetApp(target: 'orders')\n")
  fs.writeFileSync(path.join(dir, 'server/stagetwo-server.json'), JSON.stringify({ server: 'jenkins', url: 'http://x', libraries: [{ name: 'orders-steps', url: 'http://gitea:3000/stagetwo/pipeline-library.git' }, { name: 'other', url: 'http://gitea:3000/stagetwo/named.git' }] }))
  fs.mkdirSync(path.join(dir, 'project'))
  // a library key is the project's choice: it stays
  fs.writeFileSync(path.join(dir, 'project/stagetwo.toml'), '[project]\nname = "p"\n\n[[repos]]\npath = "../pipeline-library"\n\n[[repos]]\npath = "../named"\nlibrary = "named-steps"\n\n[[repos]]\npath = "../server"\n')
  const { project, entries } = load(path.join(dir, 'project'))
  assert.deepEqual(project.repos.map((r) => r.library), ['orders-steps', 'named-steps', 'server'])
  const p = entries.find((e) => e.repo === 'server')!.pipeline!
  assert.ok(jobSteps(p.jobs[0])[0].kind === 'library')
  assert.ok(!p.notes.some((n) => n.kind === 'shared-library'))
})

test('a library not in the project that the server lists is named with its repository', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-liburl-'))
  fs.mkdirSync(path.join(dir, 'server'))
  fs.writeFileSync(path.join(dir, 'server/Jenkinsfile'), "@Library('infra-steps') _\ndeploy()\n")
  fs.writeFileSync(path.join(dir, 'server/stagetwo-server.json'), JSON.stringify({ server: 'jenkins', url: 'http://x', libraries: [{ name: 'infra-steps', url: 'https://git.example.com/infra-steps.git' }] }))
  fs.mkdirSync(path.join(dir, 'project'))
  fs.writeFileSync(path.join(dir, 'project/stagetwo.toml'), '[project]\nname = "p"\n\n[[repos]]\npath = "../server"\n')
  const p = load(path.join(dir, 'project')).entries.find((e) => e.repo === 'server')!.pipeline!
  assert.deepEqual(p.notes.filter((n) => n.kind === 'shared-library').map((n) => n.what), ["Add the repository of the shared library 'infra-steps' (https://git.example.com/infra-steps.git) to the project: its steps are marked where they are used."])
})

test('a library not in the project is one to-do, and its calls stay unknown', () => {
  const p = pipelineOf('ci/Jenkinsfile.other')
  assert.deepEqual(p.notes.filter((n) => n.kind === 'shared-library'), [{ kind: 'shared-library', topic: 'shared-library', where: 'file', what: "Add the repository of the shared library 'infra-steps' to the project: its steps are marked where they are used.", line: 1 }])
  assert.deepEqual(jobSteps(p.jobs[0]).map((s) => s.kind), ['unknown'])
})

test('one version to-do per ref, and the location to-do when stagetwo.toml has none', () => {
  const r = plan(library)
  const first = r.pipelines.find((p) => p.repo === 'shop-steps')!
  assert.equal(first.path, 'vars/buildDotnet.groovy')
  assert.deepEqual(first.notes.filter((n) => n.topic === 'library-version'), [{ kind: 'other', topic: 'library-version', where: 'server', what: "Push the converted files of 'shop-steps' and put the tag (or branch) v2 on that commit: the pipelines that use it call that version.", subject: 'shop-steps@v2' }])
  assert.equal(r.pipelines.filter((p) => p.notes.some((n) => n.topic === 'library-version')).length, 1)
  assert.deepEqual(first.target_notes.github!.filter((n) => n.topic === 'library-location'), [])
  assert.deepEqual(first.target_notes.gitlab!.filter((n) => n.topic === 'library-location'), [{ kind: 'other', topic: 'library-location', where: 'server', what: "Set where the shared library 'shop-steps' lives on GitLab CI/CD ([libraries.shop-steps] in stagetwo.toml, or Mappings in the app): the written files say OWNER/shop-steps until then.", subject: 'shop-steps' }])
})

test('with some pipelines only, the version to-do goes on a step of the library that is shown', () => {
  const r = plan(library, { only: ['Jenkinsfile', 'vars/dotnetApp.groovy'] })
  const steps = r.pipelines.filter((p) => p.repo === 'shop-steps')
  assert.deepEqual(steps.map((p) => p.path), ['vars/dotnetApp.groovy'])
  assert.deepEqual(steps[0].notes.filter((n) => n.topic === 'library-version').map((n) => n.subject), ['shop-steps@v2'])
})
