import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scalar, yaml } from './yaml.ts'

test('scalars are quoted only when YAML would read them as something else', () => {
  for (const s of ['ubuntu-latest', 'npm ci && npm test', "github.ref_name == 'main'", '${{ secrets.X }}', '15 2 * * 1-5', 'a:b']) assert.equal(scalar(s), s, s)
  for (const [s, q] of [['', "''"], ['true', "'true'"], ['on', "'on'"], ['1.5', "'1.5'"], ['* * * * *', "'* * * * *'"], ['a: b', "'a: b'"], ['x #y', "'x #y'"], ["it's: x", "'it''s: x'"], ['-x', "'-x'"], ['end ', "'end '"]]) assert.equal(scalar(s), q, s)
})

test('maps, lists, block scalars, empty values and comments', () => {
  const out = yaml(
    {
      on: { push: null, schedule: [{ cron: '0 2 * * *' }] },
      jobs: { b: { steps: [{ '#': 'first\nsecond', name: 'x', run: 'a\n  b' }, { run: '  indented\n' }], needs: [] } },
    },
    'head',
  )
  assert.equal(
    out,
    [
      '# head',
      'on:',
      '  push:',
      '  schedule:',
      '    - cron: 0 2 * * *',
      'jobs:',
      '  b:',
      '    steps:',
      '      # first',
      '      # second',
      '      - name: x',
      '        run: |-',
      '          a',
      '            b',
      '      - run: |2',
      '            indented',
      '    needs: []',
      '',
    ].join('\n'),
  )
})
