import assert from 'node:assert/strict'
import * as path from 'node:path'
import { test } from 'node:test'
import { plan, type PlanPipeline, type PlanResult } from './convert.ts'
import { effort, type Note } from './model.ts'
import { isGroup, overview, overviewHtml, pipelinesText, totalsText } from './overview.ts'
import type { Done } from './project.ts'

const fixtures = path.join(import.meta.dirname, '../../test/fixtures')

const n = (kind: Note['kind'], topic?: string): Note => ({ kind, where: 'file', what: 'x', ...(topic ? { topic } : {}) })

test('effort: Groovy, plugin steps and the rest', () => {
  assert.equal(effort(n('other', 'groovy')), 'groovy')
  assert.equal(effort(n('shared-library', 'shared-library')), 'groovy')
  assert.equal(effort(n('condition', 'condition')), 'groovy')
  assert.equal(effort(n('plugin', 'jenkins-step:slackSend')), 'plugin')
  assert.equal(effort(n('plugin', 'jenkins-builder:hudson.tasks.Ant')), 'plugin')
  assert.equal(effort(n('plugin', 'jenkins-publisher:hudson.plugins.emailext.ExtendedEmailPublisher')), 'plugin')
  assert.equal(effort(n('plugin', 'teamcity-runner:jetbrains.dotNetGenericRunner')), 'plugin')
  assert.equal(effort(n('other', 'jenkins-step:timeout')), 'setup')
  assert.equal(effort(n('other', 'jenkins-step:retry')), 'setup')
  assert.equal(effort(n('plugin', 'jenkins-option:buildDiscarder')), 'setup')
  assert.equal(effort(n('plugin', 'teamcity-feature:swabra')), 'setup')
  assert.equal(effort(n('secret', 'secret')), 'setup')
  assert.equal(effort(n('runner')), 'setup')
})

const p = (repo: string, path: string, notes: Note[] = [], more: Partial<PlanPipeline> = {}): PlanPipeline =>
  ({ repo, path, source: 'jenkins', format: 'declarative', units: [], unit: 'stage', database: [], status: { github: 'partial' }, files: {}, notes, target_notes: {}, jobs: [], links: [], ...more }) as unknown as PlanPipeline
const pr = (pipelines: PlanPipeline[], done: Done[] = [], repos = [...new Set(pipelines.map((x) => x.repo))]): PlanResult => ({
  root: '/x',
  project: { name: 'shop-migration', file: true, to: 'github' },
  targets: ['github'],
  repos: repos.map((name) => ({ name, path: `/x/${name}`, exists: true, pipelines: pipelines.filter((x) => x.repo === name).length })),
  pipelines,
  done,
})
const note = (kind: Note['kind'], topic: string, what: string): Note => ({ kind, topic, where: 'file', what })
const zero = { pipelines: 0, groovy: 0, plugin: 0, setup: 0, done: 0, total: 0 }

const orders = () =>
  pr(
    [
      p('orders', 'Jenkinsfile', [note('other', 'groovy', 'A block of Groovy code needs converting by hand.'), note('secret', 'secret', 'Create the secret A.')], { target_notes: { github: [note('runner', 'runner', 'Make a runner available.')] } }),
      p('orders', 'ci/Jenkinsfile.release', [note('plugin', 'jenkins-step:slackSend', "The step 'slackSend' needs converting by hand.")]),
    ],
    [{ repo: 'orders', pipeline: 'Jenkinsfile', note: 'Create the secret A.', by: 'ana', on: '2026-10-19' }],
  )

test('overview: a repository row counts its to-dos by effort and what is done', () => {
  const o = overview(orders(), 'github', '2026-10-19')
  assert.deepEqual(o.items, [{ label: 'orders', repo: 'orders', counts: { pipelines: 2, groovy: 1, plugin: 1, setup: 2, done: 1, total: 4 } }])
  assert.deepEqual(o.counts, { pipelines: 2, groovy: 1, plugin: 1, setup: 2, done: 1, total: 4 })
  assert.equal(o.repos, 1)
  assert.equal(o.project, 'shop-migration')
  assert.equal(o.date, '2026-10-19')
})

test('overview: a done entry whose sentence changed does not count', () => {
  const r = orders()
  r.done[0].note = 'Create the secret B.'
  assert.equal(overview(r, 'github').counts.done, 0)
})

test('overview: server jobs grouped by folder, nested, with totals', () => {
  const g = note('other', 'groovy', 'g')
  const o = overview(pr([p('jenkins', 'jobs/top/config.xml'), p('jenkins', 'jobs/a/jobs/b/jobs/c/config.xml', [g]), p('jenkins', 'jobs/a/jobs/d/config.xml', [g, note('secret', 'secret', 's')])]), 'github')
  const server = o.items[0]
  assert.ok(isGroup(server))
  assert.equal(server.label, 'jenkins')
  assert.deepEqual(server.rows.map((r) => r.label), ['top'])
  const a = server.groups[0]
  assert.equal(a.label, 'a')
  assert.deepEqual(a.rows.map((r) => [r.label, r.pipeline, r.status]), [['d', 'jobs/a/jobs/d/config.xml', 'partial']])
  assert.deepEqual(a.groups.map((x) => [x.label, x.rows.map((r) => r.label)]), [['b', ['c']]])
  assert.deepEqual(a.counts, { pipelines: 2, groovy: 2, plugin: 0, setup: 1, done: 0, total: 3 })
  assert.deepEqual(server.counts, { pipelines: 3, groovy: 2, plugin: 0, setup: 1, done: 0, total: 3 })
})

test('overview: TeamCity build types grouped by project', () => {
  const o = overview(pr([p('tc', '.teamcity/Shop/buildTypes/Shop_Nightly.xml', [], { name: 'Nightly', source: 'teamcity' } as Partial<PlanPipeline>)]), 'github')
  const server = o.items[0]
  assert.ok(isGroup(server))
  assert.deepEqual(server.groups.map((x) => [x.label, x.rows.map((r) => r.label)]), [['Shop', ['Nightly']]])
})

test('overview: a job that could not be read has a row and counts as a pipeline', () => {
  const o = overview(pr([p('jenkins', 'jobs/broken/config.xml', [], { status: { github: 'unsupported' } })]), 'github')
  const server = o.items[0]
  assert.ok(isGroup(server))
  assert.deepEqual(server.rows[0], { label: 'broken', repo: 'jenkins', pipeline: 'jobs/broken/config.xml', status: 'unsupported', counts: { ...zero, pipelines: 1 } })
})

test('overview: nothing to do', () => {
  const o = overview(pr([p('shop', 'Jenkinsfile')]), 'github')
  assert.deepEqual(o.counts, { ...zero, pipelines: 1 })
})

test('overview: the jenkins-server fixture', () => {
  const o = overview(plan(path.join(fixtures, 'jenkins-server'), { to: 'github' }), 'github')
  const server = o.items[0]
  assert.ok(isGroup(server))
  assert.equal(server.label, 'jenkins-server')
  assert.ok(server.rows.some((r) => r.label === 'nightly-backup'))
  const platform = server.groups.find((x) => x.label === 'platform')
  assert.deepEqual(platform?.rows.map((r) => r.label), ['build', 'deploy'])
})

test('overviewHtml: self-contained, no scripts, nothing from the web', () => {
  const html = overviewHtml(overview(plan(path.join(fixtures, 'jenkins-server'), { to: 'github' }), 'github'))
  assert.match(html, /^<!doctype html>/)
  assert.doesNotMatch(html, /<script|https?:\/\//i)
  assert.match(html, /<details/)
  assert.match(html, /prefers-color-scheme: dark/)
})

test('overviewHtml: names are escaped', () => {
  const html = overviewHtml(overview(pr([p('<b>&"x', 'Jenkinsfile')]), 'github'))
  assert.match(html, /&lt;b&gt;&amp;&quot;x/)
  assert.doesNotMatch(html, /<b>&"x/)
})

test('overviewHtml: nothing to do shows 0 of 0 and no NaN', () => {
  const html = overviewHtml(overview(pr([p('shop', 'Jenkinsfile')]), 'github'))
  assert.doesNotMatch(html, /NaN/)
  assert.match(html, /0 of 0/)
})

test('overviewHtml: the counts and the platform', () => {
  const html = overviewHtml(overview(orders(), 'github', '2026-10-19'))
  assert.match(html, /GitHub Actions/)
  assert.match(html, /2 \(1 Groovy, 1 plugin\)/)
  assert.match(html, /1 of 4/)
  assert.match(html, /2026-10-19/)
  assert.match(html, /shop-migration/)
})

test('totalsText: one and many', () => {
  assert.equal(totalsText(overview(pr([p('shop', 'Jenkinsfile', [note('secret', 'secret', 's')])]), 'github')), '1 repository, 1 pipeline, 1 to-do, 0 done')
  assert.equal(totalsText(overview(orders(), 'github')), '1 repository, 2 pipelines, 4 to-dos, 1 done')
})

test('overview: a repository with a pipeline that could not be read says so', () => {
  const o = overview(pr([p('shop-api', 'Jenkinsfile', [], { status: { github: 'unsupported' } }), p('shop-api', 'ci/Jenkinsfile.release')]), 'github')
  const row = o.items[0]
  assert.ok(!isGroup(row))
  assert.equal(row.unreadable, 1)
  assert.equal(pipelinesText(row), '2, 1 could not be read')
  assert.match(overviewHtml(o), /2, 1 could not be read/)
  assert.equal(pipelinesText(overview(orders(), 'github').items[0] as never), '2')
})
