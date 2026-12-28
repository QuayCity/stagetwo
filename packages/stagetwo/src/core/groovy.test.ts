import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dedent, parse } from './groovy.ts'

test('blocks, calls with positional and named arguments, assignments', () => {
  const [p] = parse("pipeline {\n  agent any\n  environment { A = 'x'; B = credentials('id') }\n  stages { stage('Build') { steps { sh script: 'make', label: 'm' } } }\n}\n")
  assert.equal(p.name, 'pipeline')
  const [agent, env, stages] = p.body!
  assert.deepEqual(agent.args.pos, [{ id: 'any' }])
  assert.deepEqual(env.body!.map((n) => [n.name, n.assign]), [['A', { str: 'x', q: 'single' }], ['B', { call: 'credentials', args: { pos: [{ str: 'id', q: 'single' }], named: {} } }]])
  const sh = stages.body![0].body![0].body![0]
  assert.deepEqual(sh.args.named, { script: { str: 'make', q: 'single' }, label: { str: 'm', q: 'single' } })
  assert.equal(sh.line, 4)
})

test('strings: quotes, escapes, GStrings with braces, triple quotes dedented', () => {
  const [a, b, c, d] = parse(`sh 'it''s'\nsh "a \\"b\\" \${x.y('}')} \\$HOME"\nsh '''\n    one\n      two\n'''\nsh 'x//y' // a comment\n`)
  assert.deepEqual(a.args.pos[0], { raw: "'it''s'" }, 'two strings in a row are not DSL') // Groovy has no '' escape
  assert.deepEqual(b.args.pos[0], { str: `a "b" \${x.y('}')} \\$HOME`, q: 'double' })
  assert.deepEqual(c.args.pos[0], { str: 'one\n  two', q: 'single' })
  assert.deepEqual(d.args.pos[0], { str: 'x//y', q: 'single' })
})

test('comments are skipped, also between lines of a block', () => {
  const nodes = parse("/* stage('Old') { } */\nstage('New') {\n  // sh 'no'\n  sh 'yes'\n}\n")
  assert.deepEqual(nodes.map((n) => n.name), ['stage'])
  assert.deepEqual(nodes[0].body!.map((n) => n.args.pos[0]), [{ str: 'yes', q: 'single' }])
})

test('lists and maps', () => {
  const [n] = parse("withCredentials([usernamePassword(credentialsId: 'r', usernameVariable: 'U')]) { sh 'x' }\nchoice(choices: ['a', 'b'], opts: [k: 1, j: 'v'])")
  const list = n.args.pos[0]
  assert.ok('list' in list && 'call' in list.list[0] && list.list[0].call === 'usernamePassword')
  const [, c] = parse("x\nchoice(choices: ['a', 'b'], opts: [k: 1, j: 'v'])")
  assert.deepEqual(c.args.named.choices, { list: [{ str: 'a', q: 'single' }, { str: 'b', q: 'single' }] })
  assert.deepEqual(c.args.named.opts, { map: { k: { num: '1' }, j: { str: 'v', q: 'single' } } })
})

test('code is kept as text: if, def, closures with parameters, expressions', () => {
  const nodes = parse("def v = 1\nif (v > 0) {\n  sh 'a'\n} else {\n  sh 'b'\n}\nlist.each { x -> echo x }\necho 'a' + v\n")
  assert.deepEqual(nodes.map((n) => n.name), ['?', '?', '?', 'echo'])
  assert.equal(nodes[1].text, "if (v > 0) {\n  sh 'a'\n} else {\n  sh 'b'\n}")
  assert.equal(nodes[1].line, 2)
  assert.deepEqual(nodes[3].args.pos[0], { raw: "'a' + v" })
})

test('a block on the next line', () => {
  const [n] = parse("stage('x')\n{\n  sh 'y'\n}\n")
  assert.equal(n.body!.length, 1)
})

test('dedent', () => {
  assert.equal(dedent('\n    a\n      b\n  '), 'a\n  b')
})
