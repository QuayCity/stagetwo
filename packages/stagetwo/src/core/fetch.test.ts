import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, test } from 'node:test'
import { plan, preview } from './convert.ts'
import { fetchServer, SERVER_FILE } from './fetch.ts'
import { initProject, openProject } from './project.ts'

const fixtures = path.join(import.meta.dirname, '../../test/fixtures/jenkins-server')
const config = (rel: string) => fs.readFileSync(path.join(fixtures, rel), 'utf8')

// A Jenkins and a TeamCity, as far as fetch talks to them.
const jenkinsJobs: Record<string, { name: string; _class: string }[]> = {
  '': [
    { name: 'nightly-backup', _class: 'hudson.model.FreeStyleProject' },
    { name: 'platform', _class: 'com.cloudbees.hudson.plugins.folder.Folder' },
    { name: 'shop', _class: 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject' },
    { name: 'maven app', _class: 'hudson.maven.MavenModuleSet' },
  ],
  '/job/platform': [{ name: 'deploy', _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob' }],
}
const jenkinsConfig: Record<string, string> = {
  '/job/nightly-backup': config('jobs/nightly-backup/config.xml'),
  '/job/platform': `<com.cloudbees.hudson.plugins.folder.Folder><properties><org.jenkinsci.plugins.workflow.libs.FolderLibraries><libraries><org.jenkinsci.plugins.workflow.libs.LibraryConfiguration><name>shop-steps</name><retriever class="org.jenkinsci.plugins.workflow.libs.SCMSourceRetriever"><scm class="jenkins.plugins.git.GitSCMSource"><id>1</id><remote>https://ana:s3cret@git.example.com/shop/shop-steps.git</remote></scm></retriever><defaultVersion>main</defaultVersion></org.jenkinsci.plugins.workflow.libs.LibraryConfiguration></libraries></org.jenkinsci.plugins.workflow.libs.FolderLibraries></properties></com.cloudbees.hudson.plugins.folder.Folder>`,
  // calls libraries that no folder defines (global ones, two in one string), and one that the folder does
  '/job/platform/job/deploy': config('jobs/platform/jobs/deploy/config.xml').replace('<script>pipeline {', "<script>@Library([&apos;company-steps@v3,ops-steps&apos;, &apos;shop-steps@v1&apos;]) _\npipeline {"),
  '/job/shop': config('jobs/shop/config.xml'),
  '/job/maven%20app': "<?xml version='1.1' encoding='UTF-8'?>\n<maven2-moduleset/>",
}
const buildType = {
  id: 'Shop_Deploy',
  name: 'Deploy',
  projectId: 'Shop',
  settings: { property: [{ name: 'artifactRules', value: 'out/*.zip' }] },
  parameters: {
    property: [
      { name: 'env.TARGET', value: 'production' },
      { name: 'deploy.key', value: '', type: { rawValue: "password display='hidden'" } },
    ],
  },
  steps: {
    step: [
      { id: 'RUNNER_1', name: 'Deploy', type: 'simpleRunner', properties: { property: [{ name: 'script.content', value: './deploy.sh %env.TARGET%\necho "done & dusted"' }] } },
      { id: 'RUNNER_2', name: 'Old', type: 'simpleRunner', disabled: true, properties: { property: [{ name: 'script.content', value: 'echo old' }] } },
    ],
  },
  triggers: { trigger: [{ id: 'TRIGGER_1', type: 'vcsTrigger', properties: { property: [{ name: 'branchFilter', value: '+:main' }] } }] },
  'snapshot-dependencies': { 'snapshot-dependency': [{ 'source-buildType': { id: 'Shop_Build' } }] },
  'agent-requirements': { 'agent-requirement': [{ type: 'equals', properties: { property: [{ name: 'property-name', value: 'teamcity.agent.name' }, { name: 'property-value', value: 'deployer' }] } }] },
}

let jenkins: string
let teamcity: string
const servers: http.Server[] = []
const listen = async (handler: http.RequestListener) => {
  const s = http.createServer(handler)
  servers.push(s)
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}

before(async () => {
  jenkins = await listen((req, res) => {
    const u = new URL(req.url!, 'http://x')
    res.setHeader('X-Jenkins', '2.462.3')
    if (req.headers.authorization !== `Basic ${Buffer.from('ana:secret-token').toString('base64')}`) return res.writeHead(401).end()
    const m = /^(.*)\/(api\/json|config\.xml)$/.exec(u.pathname)
    if (m?.[2] === 'api/json') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jobs: jenkinsJobs[m[1]] ?? [] }))
    if (m?.[2] === 'config.xml' && jenkinsConfig[m[1]]) return res.writeHead(200, { 'content-type': 'application/xml' }).end(jenkinsConfig[m[1]])
    res.writeHead(404).end()
  })
  teamcity = await listen((req, res) => {
    if (req.headers.authorization !== 'Bearer tc-token') return res.writeHead(401).end()
    const json = (v: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(v))
    const u = new URL(req.url!, 'http://x')
    if (u.pathname === '/app/rest/server') return json({ version: '2025.03 (build 186049)' })
    if (u.pathname === '/app/rest/buildTypes') return json({ buildType: [{ id: 'Shop_Deploy', projectId: 'Shop' }] })
    if (u.pathname === '/app/rest/buildTypes/id:Shop_Deploy') return json(buildType)
    res.writeHead(404).end()
  })
})
after(() => servers.forEach((s) => s.close()))

const project = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-fetch-'))
  initProject(dir, { to: 'github' })
  return dir
}

test('Jenkins: every job saved as config.xml, added to the project, and read like any repository', async () => {
  const dir = project()
  const r = await fetchServer(dir, `${jenkins}/`, { user: 'ana', token: 'secret-token', folder: 'servers/ci' })
  assert.equal(r.server, 'jenkins')
  assert.deepEqual(r.saved, ['jobs/nightly-backup/config.xml', 'jobs/platform/jobs/deploy/config.xml'])
  assert.deepEqual(r.elsewhere, [{ job: 'shop', url: 'https://git.example.com/shop/shop.git', script: 'Jenkinsfile' }])
  assert.deepEqual(r.skipped, [{ job: 'maven app', type: 'maven2-moduleset' }])
  assert.deepEqual(r.libraries, [{ name: 'shop-steps', url: 'https://git.example.com/shop/shop-steps.git', version: 'main', folder: 'platform' }])
  assert.deepEqual(r.undefinedLibraries, ['company-steps', 'ops-steps'])
  assert.equal(r.added, true)
  assert.deepEqual(openProject(dir).repos.map((x) => [x.name, x.written]), [['ci', 'servers/ci']])
  const p = plan(dir, { to: 'github' })
  assert.deepEqual(p.pipelines.map((x) => [x.repo, x.path, x.status.github]), [
    ['ci', 'jobs/nightly-backup/config.xml', 'partial'],
    ['ci', 'jobs/platform/jobs/deploy/config.xml', 'partial'],
  ])
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'servers/ci', SERVER_FILE), 'utf8'))
  assert.equal(saved.url, jenkins)
  assert.ok(!JSON.stringify(saved).includes('secret-token'))
  assert.deepEqual(saved.libraries, r.libraries)
  assert.ok(!JSON.stringify(saved).includes('s3cret'))

  // Again, after a job was deleted on the server: the copy follows, the files written next to it stay.
  fs.mkdirSync(path.join(dir, 'servers/ci/.github/workflows'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'servers/ci/.github/workflows/kept.yml'), 'kept')
  const gone = jenkinsJobs[''].shift()!
  try {
    const again = await fetchServer(dir, jenkins, { user: 'ana', token: 'secret-token', folder: 'servers/ci' })
    assert.deepEqual(again.saved, ['jobs/platform/jobs/deploy/config.xml'])
    assert.equal(again.added, false)
    assert.ok(!fs.existsSync(path.join(dir, 'servers/ci/jobs/nightly-backup')))
    assert.ok(fs.existsSync(path.join(dir, 'servers/ci/.github/workflows/kept.yml')))
  } finally {
    jenkinsJobs[''].unshift(gone)
  }
})

test('a wrong token, a server that is not one, and a folder that is not a copy fail plainly', async () => {
  const dir = project()
  await assert.rejects(fetchServer(dir, jenkins, { user: 'ana', token: 'wrong' }), { code: 'STAGETWO_SERVER', message: /refused StageTwo \(401\): check the user and the token/ })
  const other = await listen((_req, res) => res.writeHead(404).end())
  await assert.rejects(fetchServer(dir, other), { code: 'STAGETWO_SERVER', message: /does not look like a Jenkins or TeamCity server/ })
  await assert.rejects(fetchServer(dir, 'jenkins.example.com'), { code: 'STAGETWO_SERVER', message: /is not a web address/ })
  fs.mkdirSync(path.join(dir, 'mine'))
  fs.writeFileSync(path.join(dir, 'mine/notes.txt'), 'mine')
  await assert.rejects(fetchServer(dir, jenkins, { user: 'ana', token: 'secret-token', folder: 'mine' }), { code: 'STAGETWO_CONFIG', message: /was not fetched by StageTwo/ })
  assert.equal(fs.readFileSync(path.join(dir, 'mine/notes.txt'), 'utf8'), 'mine')
})

test('TeamCity: each build configuration as its settings file, read with what the API adds', async () => {
  const dir = project()
  const r = await fetchServer(dir, teamcity, { token: 'tc-token' })
  assert.equal(r.server, 'teamcity')
  assert.deepEqual(r.saved, ['.teamcity/Shop/buildTypes/Shop_Deploy.xml'])
  const p = plan(dir, { to: 'github' }).pipelines[0]
  assert.equal(p.name, 'deploy')
  assert.ok(p.notes.some((n) => n.what === "Create the secret DEPLOY_KEY: the TeamCity password parameter 'deploy.key'."))
  assert.ok(p.notes.some((n) => n.what.startsWith('Deploy needs Shop_Build first')))
  assert.ok(p.target_notes.github!.some((n) => n.subject === 'deployer'))
  const out = preview(dir, 'github').outputs[0].text
  assert.match(out, /\.\/deploy\.sh \$\{TARGET\}\n\s+echo "done & dusted"/)
  assert.doesNotMatch(out, /echo old/)
  assert.match(out, /branches:\n\s+- main/)
})

test('a folder whose settings are refused is listed, and its libraries are not called global', async () => {
  const locked = await listen((req, res) => {
    const u = new URL(req.url!, 'http://x')
    res.setHeader('X-Jenkins', '2.462.3')
    if (u.pathname === '/api/json') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jobs: [{ name: 'team', _class: 'com.cloudbees.hudson.plugins.folder.Folder' }] }))
    if (u.pathname === '/job/team/api/json') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jobs: [{ name: 'deploy', _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob' }] }))
    if (u.pathname === '/job/team/config.xml') return res.writeHead(403).end()
    if (u.pathname === '/job/team/job/deploy/config.xml') return res.writeHead(200).end(jenkinsConfig['/job/platform/job/deploy'])
    res.writeHead(404).end()
  })
  const r = await fetchServer(project(), locked, { folder: 'servers/locked' })
  assert.deepEqual(r.unreadFolders, ['team'])
  assert.deepEqual(r.libraries, [])
  assert.deepEqual(r.undefinedLibraries, ['company-steps', 'ops-steps', 'shop-steps'])
})
