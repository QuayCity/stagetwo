// The CLI as a CI pipeline sees it: the real program, exit codes, one JSON object per command on
// stdout, messages on stderr, no prompts. Runs the TypeScript CLI, or any other `stagetwo` program
// given in STAGETWO_CLI (the single file from `npm run build:cli`, or an older build to compare).

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

const main = path.join(import.meta.dirname, '../src/cli/main.ts')
const shop = path.join(import.meta.dirname, 'fixtures/shop')
const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../package.json'), 'utf8'))

function stagetwo(args: string[], cwd = shop) {
  const [cmd, pre] = process.env.STAGETWO_CLI ? [process.env.STAGETWO_CLI, []] : [process.execPath, [main]]
  const r = spawnSync(cmd, [...pre, ...args], { cwd, encoding: 'utf8', input: '', stdio: ['pipe', 'pipe', 'pipe'] })
  return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr }
}

/** In JSON mode stdout is exactly one JSON object. */
function json(r: { stdout: string; stderr: string }) {
  const lines = r.stdout.split('\n').filter((l) => l.trim())
  assert.equal(lines.length, 1, `one JSON object on stdout, got:\n${r.stdout}\nstderr:\n${r.stderr}`)
  return JSON.parse(lines[0])
}

test('--version matches package.json', () => {
  const r = stagetwo(['--version'])
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.stdout.trim(), `stagetwo ${pkg.version}`)
})

test('help, and usage mistakes exit 2', () => {
  let r = stagetwo(['--help'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /Commands:[\s\S]*scan[\s\S]*targets/)
  assert.equal(stagetwo([]).code, 2, 'no command')
  r = stagetwo(['launch'])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /unknown command 'launch'/)
  assert.equal(stagetwo(['scan', '--no-such-option']).code, 2)
  assert.equal(stagetwo(['scan', '--output-type', 'yaml']).code, 2)
  assert.equal(stagetwo(['targets', 'extra']).code, 2)
})

test('scan, as text and as JSON', () => {
  let r = stagetwo(['scan'])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^Found 4 pipelines/)
  assert.match(r.stdout, /Jenkinsfile\s+Jenkins \(declarative\)\s+4 stages\s+database steps: flyway/)

  r = stagetwo(['scan', '--output-type', 'json'])
  assert.equal(r.code, 0, r.stderr)
  const out = json(r)
  assert.equal(out.ok, true)
  assert.equal(out.result.pipelines.length, 4)
  assert.deepEqual(out.result.pipelines.find((p: { path: string }) => p.path === 'Jenkinsfile').units, ['Build', 'Test', 'Migrate database', 'Deploy'])
})

test('scan a folder by argument or -C', () => {
  const elsewhere = os.tmpdir()
  assert.equal(json(stagetwo(['scan', shop, '--output-type', 'json'], elsewhere)).result.pipelines.length, 4)
  assert.equal(json(stagetwo(['-C', shop, 'scan', '--output-type', 'json'], elsewhere)).result.pipelines.length, 4)
})

test('a folder that is not there: exit 10, with the error as JSON', () => {
  const missing = path.join(os.tmpdir(), 'bl-no-such-folder')
  let r = stagetwo(['scan', missing])
  assert.equal(r.code, 10)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /does not exist/)

  r = stagetwo(['scan', missing, '--output-type', 'json'])
  assert.equal(r.code, 10)
  assert.deepEqual(json(r).error, { code: 'STAGETWO_IO', exit_code: 10, message: `${missing} does not exist` })
})

test('fetch: a server that cannot be reached is exit 12; no address is a usage mistake', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-cli-fetch-'))
  assert.equal(stagetwo(['fetch'], dir).code, 2)
  const r = stagetwo(['fetch', 'http://127.0.0.1:9', '--output-type', 'json'], dir)
  assert.equal(r.code, 12)
  assert.equal(json(r).error.code, 'STAGETWO_SERVER')
  assert.match(json(r).error.message, /could not reach http:\/\/127\.0\.0\.1:9/)
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing written')
})

test('targets', () => {
  const r = stagetwo(['targets', '--output-type', 'json'])
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(json(r).result.map((t: { id: string }) => t.id), ['github', 'azure-devops', 'gitlab'])
})

test('plan: text and JSON', () => {
  let r = stagetwo(['plan'])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^Pipeline\s+GitHub Actions\s+Azure DevOps Pipelines\s+GitLab CI\/CD/)
  assert.match(r.stdout, /Jenkinsfile\s+converted\s+converted\s+partly converted/)
  assert.match(r.stdout, /Create the secret SHOP_DB_URL/)
  assert.match(r.stdout, /Add --to <target>/)
  r = stagetwo(['plan', '--to', 'gitlab'])
  assert.match(r.stdout, /add an image:/, 'the target\'s own notes with --to')
  r = stagetwo(['plan', '--to', 'github', '--pipeline', 'Jenkinsfile', '--output-type', 'json'])
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(json(r).result.pipelines.map((p: { path: string; status: object }) => [p.path, p.status]), [['Jenkinsfile', { github: 'converted' }]])
  assert.equal(stagetwo(['plan', '--to', 'jenkins']).code, 2)
})

test('convert: writes, refuses to overwrite (exit 21), --force, and every target', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-cli-'))
  try {
    assert.equal(stagetwo(['convert']).code, 2, 'needs --to')
    let r = stagetwo(['convert', '--to', 'github', '--output-dir', out])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /Wrote 4 files/)
    assert.ok(fs.existsSync(path.join(out, '.github/workflows/shop.yml')))
    r = stagetwo(['convert', '--to', 'github', '--output-dir', out, '--output-type', 'json'])
    assert.equal(r.code, 21)
    assert.equal(json(r).error.code, 'STAGETWO_EXISTS')
    assert.equal(stagetwo(['convert', '--to', 'github', '--output-dir', out, '--force']).code, 0)
    r = stagetwo(['convert', '--to', 'gitlab', '--output-dir', out])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /Wrote 5 files[\s\S]*\.gitlab-ci\.yml[\s\S]*\.gitlab\/ci\/shop\.yml/)
    r = stagetwo(['convert', '--to', 'azure-devops', '--output-dir', out])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /\.azure-pipelines\/shop\.yml[\s\S]*Create a pipeline in Azure DevOps/)
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
})

test('F01-E1 a folder without pipelines: plan says so, convert writes nothing', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-empty-'))
  try {
    let r = stagetwo(['plan', empty])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /No Jenkins or TeamCity pipelines found/)
    r = stagetwo(['convert', '--to', 'github', empty])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /Nothing to write/)
    assert.deepEqual(fs.readdirSync(empty), [])
  } finally {
    fs.rmSync(empty, { recursive: true, force: true })
  }
})

test('a migration project: init, add-repo, repos, plan, todo and convert with the project\'s platform', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-cli-project-'))
  try {
    fs.cpSync(shop, path.join(dir, 'shop'), { recursive: true })
    fs.cpSync(path.join(shop, '../full'), path.join(dir, 'full'), { recursive: true })
    const project = path.join(dir, 'migration')
    let r = stagetwo(['init', project, '--to', 'azure-devops'], dir)
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /Wrote .*stagetwo\.toml[\s\S]*no repositories yet/)
    assert.equal(stagetwo(['init', project], dir).code, 21, 'not twice')
    assert.equal(stagetwo(['add-repo', '../shop'], project).code, 0)
    assert.equal(stagetwo(['-C', project, 'add-repo', path.join(dir, 'full'), '--name', 'demo']).code, 0)
    r = stagetwo(['repos', '--output-type', 'json'], project)
    assert.deepEqual(json(r).result.repos.map((x: { name: string; written: string }) => [x.name, x.written]), [['shop', '../shop'], ['demo', '../full']])
    assert.equal(stagetwo(['add-repo', '../nope'], project).code, 10)

    r = stagetwo(['plan', '--to', 'github'], project)
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /shop: Jenkinsfile\s+converted/)
    assert.match(r.stdout, /demo: Jenkinsfile\s+partly converted/)

    r = stagetwo(['todo'], project)
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /^To do by hand for Azure DevOps Pipelines: (\d+) of \1 left/)
    assert.match(r.stdout, /\[ \]  1  shop: /)
    r = stagetwo(['todo', '--done', '1', '--output-type', 'json'], project)
    assert.equal(r.code, 0, r.stderr)
    assert.ok(json(r).result.items[0].done, 'item 1 is done')
    const todo = fs.readFileSync(path.join(project, 'todo.toml'), 'utf8')
    assert.match(todo, /\[\[done\]\]/)
    assert.deepEqual([...todo.matchAll(/^(\w+) = /gm)].map((m) => m[1]), ['repo', 'pipeline', 'note', 'by', 'on'], 'only what matches the note again, and who and when')
    assert.equal(stagetwo(['todo', '--done', '999'], project).code, 2)
    r = stagetwo(['todo', '--explain', '2'], project)
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /^2\. [\s\S]*on Azure DevOps Pipelines\n[\s\S]*When it is done: stagetwo todo --done 2\n$/)
    r = stagetwo(['todo', '--explain', '2', '--output-type', 'json'], project)
    const explained = json(r).result
    assert.equal(explained.item.n, 2)
    assert.ok(explained.help.title && explained.help.text)
    assert.equal(stagetwo(['todo', '--explain', '999'], project).code, 2)

    r = stagetwo(['convert', '--repo', 'demo'], project)
    assert.equal(r.code, 0, r.stderr)
    assert.ok(fs.existsSync(path.join(dir, 'full/.azure-pipelines/demo.yml')), 'written into the repository, for the project\'s platform')
    assert.equal(stagetwo(['remove-repo', 'demo'], project).code, 0)
    assert.equal(stagetwo(['remove-repo', 'demo'], project).code, 11)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('overview: the project, as text and JSON', () => {
  const project = path.join(import.meta.dirname, 'fixtures/project')
  let r = stagetwo(['overview'], project)
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^Overview for GitHub Actions: 3 repositories/)
  assert.match(r.stdout, /shop-teamcity/)
  r = stagetwo(['overview', '--output-type', 'json'], project)
  const o = json(r).result
  assert.equal(o.target, 'github')
  assert.equal(o.repos, 3)
  assert.equal(o.items.length, 3)
})

test('overview --html writes the page', () => {
  const project = path.join(import.meta.dirname, 'fixtures/project')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-overview-'))
  try {
    const file = path.join(dir, 'o.html')
    const r = stagetwo(['overview', '--html', file], project)
    assert.equal(r.code, 0, r.stderr)
    assert.match(fs.readFileSync(file, 'utf8'), /^<!doctype html>/)
    assert.match(r.stdout.trim(), /Wrote .*o\.html$/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('overview without a platform is a usage mistake', () => {
  assert.equal(stagetwo(['overview']).code, 2)
})
