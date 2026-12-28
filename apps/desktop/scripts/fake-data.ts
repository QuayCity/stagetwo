// Writes src/fake.json: what the core says about the test folders, for the screens in a plain
// browser (npm run dev, screenshots, UI tests). Run it again after changing the core or the fixtures:
//   node scripts/fake-data.ts
// Four folders: the migration project over the three test repositories, one repository alone,
// jobs read from a Jenkins server (one runs after another: the diagram's arrows), and a shared
// library with a repository that uses it.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { commands } from '../../../packages/stagetwo/src/host/commands.ts'

const fixtures = path.resolve(import.meta.dirname, '../../../packages/stagetwo/test/fixtures')
const host = { configDir: fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP ?? '/tmp'), 'bl-fake-')) }
const shown = '/home/you/repos'
// Paths as on a reader's machine, not this one; no todo.toml of this machine either.
const local = (v: unknown) => JSON.parse(JSON.stringify(v).replaceAll(JSON.stringify(fixtures).slice(1, -1), shown).replaceAll('\\\\', '/'))

const folders: Record<string, unknown> = {}
for (const name of ['project', 'full', 'jenkins-server', 'library-project']) {
  const root = path.join(fixtures, name)
  const plan = commands.plan({ root }, host) as { pipelines: { repo: string; path: string }[]; done: unknown[] }
  plan.done = []
  folders[`${shown}/${name}`] = {
    project: local(commands.open({ root }, host)),
    plan: local(plan),
    mappings: commands.mappings({ root }, host),
    preview: Object.fromEntries(['github', 'azure-devops', 'gitlab'].map((to) => [to, local(commands.preview({ root, to }, host))])),
    sources: Object.fromEntries(plan.pipelines.map((p) => [`${p.repo}/${p.path}`, commands.source({ root, repo: p.repo, path: p.path }, host)])),
  }
}
fs.rmSync(host.configDir, { recursive: true, force: true })
fs.writeFileSync(path.join(import.meta.dirname, '../src/fake.json'), JSON.stringify({ targets: commands.targets({}, host), folders }, null, 1) + '\n')
