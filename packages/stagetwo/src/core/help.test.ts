import assert from 'node:assert/strict'
import * as path from 'node:path'
import { test } from 'node:test'
import { plan } from './convert.ts'
import { HELP_ALIASES, HELP_TOPICS, helpFor, helpTopic } from './help.ts'
import type { Note } from './model.ts'
import { TARGETS } from './targets.ts'

const fixtures = path.join(import.meta.dirname, '../../test/fixtures')
const note = (topic: string, what = 'x', kind: Note['kind'] = 'other'): Note => ({ kind, topic, where: 'file', what })

test('every help entry says something for every platform, with a link to its documentation', () => {
  for (const topic of HELP_TOPICS) {
    for (const t of TARGETS) {
      const h = helpFor(note(topic), t.id)
      assert.ok(h.title && h.text, `${topic} on ${t.id}`)
      if (h.docs) assert.match(h.docs.url, /^https:\/\//, `${topic} on ${t.id}`)
    }
  }
  for (const [alias, topic] of Object.entries(HELP_ALIASES)) assert.ok(HELP_TOPICS.includes(topic), `${alias} -> ${topic}`)
})

test('help fills in the names from the note', () => {
  const secret = note('secret', 'Create the secret SHOP_SQL_PASSWORD: the password of the Jenkins credential \'shop-sql\'.', 'secret')
  assert.equal(helpFor(secret, 'github').command, 'gh secret set SHOP_SQL_PASSWORD')
  assert.match(helpFor(secret, 'gitlab').command!, /^glab variable set SHOP_SQL_PASSWORD /)
  const runner = { ...note('runner-label', "Make a runner available for the Jenkins label 'dotnet'.", 'runner'), subject: 'dotnet' }
  assert.equal(helpFor(runner, 'github').snippet!.code, '[runners.dotnet]\ngithub = "ubuntu-latest"')
  const up = note('upstream', 'On Jenkins this job starts when orders/build finishes: start it from that pipeline, or add a trigger.', 'trigger')
  assert.match(helpFor(up, 'github').snippet!.code, /workflows: \[orders-build\]/)
})

test('a step without help of its own gets its family\'s, then its kind\'s', () => {
  assert.equal(helpTopic(note('jenkins-step:input')), 'approval')
  assert.equal(helpTopic(note('jenkins-publisher:JUnitResultArchiver')), 'test-results')
  assert.equal(helpTopic(note('jenkins-step:fooBar')), 'plugin-step')
  assert.match(helpFor(note('jenkins-step:fooBar'), 'github').text, /no counterpart for 'fooBar'/)
  assert.equal(helpTopic(note('jenkins-wrapper:Xvfb')), 'setting')
  assert.equal(helpTopic({ kind: 'condition' }), 'condition')
})

test('the notes of every fixture have a topic with help', () => {
  for (const fixture of ['shop', 'full', 'teamcity', 'jenkins-server', 'library-project']) {
    for (const p of plan(path.join(fixtures, fixture)).pipelines) {
      for (const n of [...p.notes, ...Object.values(p.target_notes).flat()]) {
        // The generic "not carried over" notes have no topic: they get the help of their kind.
        if (!n.topic) assert.match(n.what, /^Not carried over|is not carried over|\(.*\) is not carried over/, `${fixture} ${p.path}: ${n.what}`)
        if (n.topic?.startsWith('library-')) assert.equal(helpTopic(n), n.topic, `${fixture} ${p.path}: help of its own`)
        for (const t of TARGETS) assert.ok(helpFor(n, t.id).text)
      }
    }
  }
})
