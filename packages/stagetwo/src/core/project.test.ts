import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'
import { convert, plan, preview } from './convert.ts'
import { StageTwoError } from './errors.ts'
import { addRepo, initProject, openProject, readDone, removeRepo, saveMappings, setDone } from './project.ts'

const fixtures = path.join(import.meta.dirname, '../../test/fixtures')
const project = path.join(fixtures, 'project')

function temp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bl-project-'))
}

test('stagetwo.toml: repositories, names, secrets and runners', () => {
  const p = openProject(project)
  assert.equal(p.file, true)
  assert.equal(p.name, 'shop-migration')
  assert.equal(p.to, 'github')
  assert.deepEqual(p.repos.map((r) => [r.name, r.written, r.exists]), [['shop', '../shop', true], ['shop-teamcity', '../teamcity', true], ['full', '../full', true]])
  assert.equal(p.repos[0].path, path.join(fixtures, 'shop'))
  assert.deepEqual(p.secrets, { 'shop-db-url': 'SHOP_DATABASE_URL', 'env.DB_PASSWORD': 'DEPLOY_DB_PASSWORD' })
  assert.deepEqual(p.runners, { windows: { github: 'windows-2025', gitlab: 'saas-windows-medium-amd64' } })
})

test('a folder without stagetwo.toml is a project of itself', () => {
  const p = openProject(path.join(fixtures, 'shop'))
  assert.equal(p.file, false)
  assert.deepEqual(p.repos.map((r) => [r.name, r.written]), [['shop', '.']])
})

test('plan over a project: every repository, with the names the project chose', () => {
  const r = plan(project, { to: 'github' })
  assert.deepEqual(r.project, { name: 'shop-migration', file: true, to: 'github' })
  assert.deepEqual(r.repos.map((x) => [x.name, x.pipelines]), [['shop', 4], ['shop-teamcity', 2], ['full', 1]])
  assert.deepEqual([...new Set(r.pipelines.map((p) => p.repo))], ['shop', 'shop-teamcity', 'full'])
  const jenkinsfile = r.pipelines.find((p) => p.repo === 'shop' && p.path === 'Jenkinsfile')!
  assert.match(jenkinsfile.notes.map((n) => n.what).join('\n'), /Create the secret SHOP_DATABASE_URL: the Jenkins credential 'shop-db-url'/)
  const deploy = r.pipelines.find((p) => p.repo === 'shop-teamcity' && p.path === '.teamcity/settings.kts')!
  assert.match(deploy.notes.map((n) => n.what).join('\n'), /Create the secret DEPLOY_DB_PASSWORD/)
  // The windows label is mapped for GitHub: no runner note there; Azure DevOps still needs one.
  const release = r.pipelines.find((p) => p.path === 'ci/Jenkinsfile.release')!
  assert.deepEqual(release.target_notes.github?.filter((n) => n.kind === 'runner'), [])
  const azure = plan(project, { to: 'azure-devops', repos: ['shop'], only: ['ci/Jenkinsfile.release'] }).pipelines[0]
  assert.match(azure.target_notes['azure-devops']!.map((n) => n.what).join('\n'), /runner available for the Jenkins label 'windows'/)
})

test('the written files use the mapped secrets and runners', () => {
  const out = preview(project, 'github', { repos: ['shop'] }).outputs
  assert.match(out.find((o) => o.path === '.github/workflows/shop.yml')!.text, /FLYWAY_URL: \$\{\{ secrets\.SHOP_DATABASE_URL \}\}/)
  assert.match(out.find((o) => o.path === '.github/workflows/release.yml')!.text, /runs-on: windows-2025/)
  const gitlab = preview(project, 'gitlab', { repos: ['shop'], only: ['ci/Jenkinsfile.release'] }).outputs[0]
  assert.match(gitlab.text, /tags:\n {4}- saas-windows-medium-amd64/)
  const azure = preview(project, 'azure-devops', { repos: ['shop-teamcity'] }).outputs.find((o) => o.path === '.azure-pipelines/teamcity.yml')!
  assert.match(azure.text, /DB_PASSWORD: \$\(DEPLOY_DB_PASSWORD\)/)
})

test('convert over a project: into each repository, or per repository under --output-dir', () => {
  const out = temp()
  try {
    const r = convert(project, 'github', { outputDir: out, repos: ['shop', 'full'] })
    assert.deepEqual(r.written.map((w) => path.relative(out, w.file).split(path.sep).join('/')).sort(), [
      'full/.github/workflows/full.yml',
      'shop/.github/workflows/nightly.yml',
      'shop/.github/workflows/release.yml',
      'shop/.github/workflows/shop.yml',
      'shop/.github/workflows/teamcity.yml',
    ])
    assert.throws(() => convert(project, 'github', { outputDir: out, repos: ['full'] }), /full: \.github\/workflows\/full\.yml/)
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
  assert.throws(() => plan(project, { repos: ['nope'] }), /nope is not a repository of the project/)
})

test('init, add-repo, remove-repo and the mappings, on a new project', () => {
  const dir = temp()
  try {
    const p = initProject(path.join(dir, 'migration'), { to: 'gitlab' })
    assert.equal(p.name, 'migration')
    assert.equal(p.to, 'gitlab')
    assert.deepEqual(p.repos, [])
    assert.match(fs.readFileSync(path.join(p.root, 'stagetwo.toml'), 'utf8'), /^# A StageTwo migration project/)
    assert.throws(() => initProject(p.root), (e: StageTwoError) => e.code === 'STAGETWO_EXISTS')

    fs.cpSync(path.join(fixtures, 'shop'), path.join(dir, 'shop'), { recursive: true })
    let q = addRepo(p.root, '../shop')
    assert.deepEqual(q.repos.map((r) => [r.name, r.written, r.exists]), [['shop', '../shop', true]])
    assert.throws(() => addRepo(p.root, path.join(dir, 'shop')), /in the project already/)
    assert.throws(() => addRepo(p.root, '../missing'), /does not exist/)

    q = saveMappings(p.root, { secrets: { 'shop-db-url': 'DB_URL', unused: '' }, runners: { windows: { gitlab: 'windows', github: '' } } })
    assert.deepEqual(q.secrets, { 'shop-db-url': 'DB_URL' })
    assert.deepEqual(q.runners, { windows: { gitlab: 'windows' } })
    assert.equal(q.to, 'gitlab', 'the rest of the file stays')

    q = removeRepo(p.root, 'shop')
    assert.deepEqual(q.repos, [])
    assert.throws(() => removeRepo(p.root, 'shop'), (e: StageTwoError) => e.code === 'STAGETWO_CONFIG')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('init in a repository: the repository is the project and its first repository', () => {
  const dir = temp()
  try {
    fs.cpSync(path.join(fixtures, 'full'), dir, { recursive: true })
    assert.deepEqual(initProject(dir).repos.map((r) => r.written), ['.'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('todo.toml: done and not done again, matched by repository, pipeline and note', () => {
  const dir = temp()
  try {
    initProject(dir)
    const item = { repo: 'shop', pipeline: 'Jenkinsfile', note: 'Create the secret X.' }
    setDone(dir, item, true, 'sam')
    setDone(dir, { ...item, note: 'Other.' }, true, 'kim')
    assert.deepEqual(readDone(dir).map((d) => [d.note, d.by]), [['Create the secret X.', 'sam'], ['Other.', 'kim']])
    assert.match(readDone(dir)[0].on, /^\d{4}-\d\d-\d\d$/)
    setDone(dir, item, false)
    assert.deepEqual(readDone(dir).map((d) => d.note), ['Other.'])
    assert.throws(() => setDone(path.join(fixtures, 'shop'), item, true), /run stagetwo init there/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a broken stagetwo.toml says what is wrong (exit 11)', () => {
  const dir = temp()
  try {
    for (const [text, message] of [
      ['[project\n', /could not be read/],
      ['[project]\nto = "jenkins"\n', /project\.to must be github, azure-devops or gitlab/],
      ['[[repos]]\nname = "x"\n', /repos 1 has no path/],
      ['[runners.windows]\ncircleci = "x"\n', /runners\.windows\.circleci/],
    ] as const) {
      fs.writeFileSync(path.join(dir, 'stagetwo.toml'), text)
      assert.throws(() => openProject(dir), (e: StageTwoError) => e.code === 'STAGETWO_CONFIG' && e.exitCode === 11 && message.test(e.message))
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('library and [libraries] in stagetwo.toml', () => {
  const dir = temp()
  try {
    fs.writeFileSync(path.join(dir, 'stagetwo.toml'), '[[repos]]\npath = "steps"\nlibrary = "shop-steps"\n\n[[repos]]\npath = "other"\n\n[libraries.shop-steps]\ngithub = "quaycity/shop-steps"\n')
    const p = openProject(dir)
    assert.equal(p.repos[0].library, 'shop-steps')
    assert.equal(p.repos[1].library, 'other')
    assert.equal(p.libraries['shop-steps'].github, 'quaycity/shop-steps')
    fs.writeFileSync(path.join(dir, 'stagetwo.toml'), '[libraries.x]\njenkins = "y"\n')
    assert.throws(() => openProject(dir), (e: StageTwoError) => e.code === 'STAGETWO_CONFIG' && e.exitCode === 11 && /libraries\.x\.jenkins/.test(e.message))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('saveMappings keeps libraries', () => {
  const dir = temp()
  try {
    fs.writeFileSync(path.join(dir, 'stagetwo.toml'), '[project]\nname = "x"\n')
    let q = saveMappings(dir, { secrets: {}, runners: {}, libraries: { 'shop-steps': { github: 'quaycity/shop-steps', gitlab: '' } } })
    assert.deepEqual(q.libraries, { 'shop-steps': { github: 'quaycity/shop-steps' } })
    q = saveMappings(dir, { secrets: {}, runners: {} })
    assert.deepEqual(q.libraries, { 'shop-steps': { github: 'quaycity/shop-steps' } }, 'left alone when not given')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
