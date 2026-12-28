import assert from 'node:assert/strict'
import * as path from 'node:path'
import { test } from 'node:test'
import { plan } from './convert.ts'
import { graph, mermaid } from './graph.ts'

const fixtures = path.join(import.meta.dirname, '../../test/fixtures')

test('a Jenkins job that runs after another: one edge, between the two', () => {
  const r = plan(path.join(fixtures, 'jenkins-server'), { to: 'github' })
  assert.deepEqual(graph(r), { edges: [{ from: 'jenkins-server|jobs/platform/jobs/build/config.xml', to: 'jenkins-server|jobs/platform/jobs/deploy/config.xml', kind: 'after' }], outside: [] })
  const m = mermaid(r, 'github')
  assert.match(m, /^flowchart LR\n/)
  assert.match(m, /\n {2}p2 --> p3\n/)
  assert.match(m, /\n {2}class p2 converted\n/)
})

test('TeamCity build types inside their pipeline, with what each waits for', () => {
  const m = mermaid(plan(path.join(fixtures, 'teamcity')))
  assert.match(m, /subgraph p2\[".teamcity\/settings.kts"\]\n {4}p2_1\["Build and test"\]\n {4}p2_2\["Deploy"\]\n {4}p2_3\["Nightly refresh"\]\n {4}p2_1 --> p2_2\n {2}end/)
  assert.doesNotMatch(m, /classDef/)
})

test('a pipeline outside the project: its own node, by name; files taken are a dotted edge', () => {
  const r = plan(path.join(fixtures, 'jenkins-server'))
  r.pipelines[0].links.push({ kind: 'download', pipeline: 'elsewhere "x"' })
  const m = mermaid(r)
  assert.match(m, /\n {2}x1\(\["elsewhere #quot;x#quot; \(not in the project\)"\]\)\n/)
  assert.match(m, /\n {2}x1 -\. files \.-> p1\n/)
  assert.match(m, /\n {2}class x1 outside$/)
})

test('with some pipelines only, one the others link to is not shown, not outside the project', () => {
  const r = plan(path.join(fixtures, 'jenkins-server'), { only: ['jobs/platform/jobs/deploy/config.xml'] })
  const m = mermaid(r, undefined, true)
  assert.match(m, /\n {2}x1\(\["platform-build \(not shown\)"\]\)\n/)
})
