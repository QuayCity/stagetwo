// StageTwo against the real Jenkins of testbed/ (start it with testbed/up.sh jenkins). Skipped
// unless STAGETWO_TESTBED=1: CI does not run build servers.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

const main = path.join(import.meta.dirname, '../src/cli/main.ts')
const testbed = path.join(import.meta.dirname, '../../../testbed')
const skip = process.env.STAGETWO_TESTBED !== '1' && 'set STAGETWO_TESTBED=1 with the testbed running'

function stagetwo(args: string[], cwd: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [main, ...args, '--output-type', 'json'], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
  assert.equal(r.status, 0, r.stderr || r.stdout)
  return JSON.parse(r.stdout).result
}

test('Jenkins: fetch every job, then plan and convert them', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-testbed-'))
  try {
    stagetwo(['init', '.', '--to', 'github'], dir)
    const token = process.env.STAGETWO_TOKEN ?? fs.readFileSync(path.join(testbed, '.jenkins-token'), 'utf8').trim()
    const fetched = stagetwo(['fetch', process.env.STAGETWO_JENKINS ?? 'http://localhost:18080', '--user', 'admin'], dir, { STAGETWO_TOKEN: token })
    assert.equal(fetched.server, 'jenkins')
    assert.deepEqual(fetched.saved.sort(), [
      'jobs/legacy/jobs/archive/jobs/old-installer/config.xml',
      'jobs/legacy/jobs/billing/config.xml',
      'jobs/legacy/jobs/nightly-scripted/config.xml',
      'jobs/orders/jobs/build/config.xml',
      'jobs/orders/jobs/deploy/config.xml',
      'jobs/orders/jobs/nightly/config.xml',
      'jobs/orders/jobs/test/config.xml',
      'jobs/shop/jobs/reporting-db/config.xml',
    ])
    assert.deepEqual(fetched.elsewhere.map((e: { job: string }) => e.job).sort(), ['apps/hello-api', 'shop/shop-db'])
    assert.deepEqual(fetched.skipped, [{ job: 'legacy/billing-matrix', type: 'matrix-project' }])
    // the folder's library is in the API, the global one is not
    assert.deepEqual(fetched.libraries, [{ name: 'orders-steps', url: 'http://gitea:3000/stagetwo/pipeline-library.git', version: 'main', folder: 'orders' }])
    assert.deepEqual(fetched.undefinedLibraries, ['build-lib'])

    // the library's repository, as fetch says: clone it and add it; its name comes from the server
    const clone = spawnSync('git', ['clone', '-q', `${process.env.STAGETWO_GITEA ?? 'http://localhost:3000'}/stagetwo/pipeline-library.git`, path.join(dir, 'pipeline-library')], { encoding: 'utf8' })
    assert.equal(clone.status, 0, clone.stderr)
    stagetwo(['add-repo', 'pipeline-library'], dir)

    const plan = stagetwo(['plan', '--to', 'github'], dir)
    const status = Object.fromEntries(plan.pipelines.map((p: { path: string; status: { github: string } }) => [p.path.replace(/^.*?jobs\/(.*)\/config\.xml$/, '$1').replaceAll('/jobs/', '/'), p.status.github]))
    assert.deepEqual(status, {
      'legacy/archive/old-installer': 'converted',
      'legacy/billing': 'partial',
      'legacy/nightly-scripted': 'manual',
      'orders/build': 'partial',
      'orders/deploy': 'partial',
      'orders/nightly': 'partial',
      'orders/test': 'partial',
      'shop/reporting-db': 'partial',
      // the library's steps: dotnetBuild keeps its if (args.get('test', true)) to do
      'vars/dotnetBuild.groovy': 'partial',
      'vars/notifyTeam.groovy': 'converted',
    })
    const notes = plan.pipelines.flatMap((p: { notes: { what: string }[] }) => p.notes.map((n) => n.what)).join('\n')
    assert.match(notes, /The build step 'MsBuildBuilder' needs converting by hand/)
    assert.match(notes, /Create the secret SHOP_SQL_PASSWORD/)
    // Converted now: the jobs that start each other, the approval, the test results, the files of
    // the build, and the time limits. Only the approval's condition is left to check.
    assert.doesNotMatch(notes, /starts when|The step '(input|junit|copyArtifacts)'|BuildTrigger|BuildTimeoutWrapper|The timeout around/)
    assert.match(notes, /Jenkins only asked for the approval in 'Approve' when expression/)
    // the calls to the folder's library convert; only the global one is missing
    assert.doesNotMatch(notes, /The step '(dotnetBuild|notifyTeam)'|shared library 'orders-steps'/)
    assert.match(notes, /Add the repository of the shared library 'build-lib'/)
    const github = plan.pipelines.flatMap((p: { target_notes: { github: { topic?: string }[] } }) => p.target_notes.github.map((n) => n.topic))
    assert.ok(github.includes('approval'), 'create the environment on GitHub')

    for (const to of ['github', 'azure-devops', 'gitlab']) {
      const r = stagetwo(['convert', '--to', to, '--output-dir', path.join(dir, `out-${to}`)], dir)
      assert.ok(r.written.length >= 7, `${to}: ${r.written.length} files`)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
