// Typed wrappers over the desktop app's commands (packages/stagetwo/src/host/commands.ts), reached
// through the bridge in electron/preload.ts. Outside the app (plain browser: screenshots, UI tests)
// the same signatures answer from src/fake.json, which the core wrote (scripts/fake-data.ts).

import type { ConvertResult, PlanResult, Preview } from '../../../packages/stagetwo/src/core/convert.ts'
import type { FetchResult } from '../../../packages/stagetwo/src/core/fetch.ts'
import type { Done, Libraries, Runners } from '../../../packages/stagetwo/src/core/project.ts'
import type { Target, TargetId } from '../../../packages/stagetwo/src/core/targets.ts'
import type { ProjectView, Recent } from '../../../packages/stagetwo/src/host/commands.ts'
import fake from './fake.json'

export type { ConvertResult, Done, FetchResult, PlanResult, Preview, ProjectView, Recent, Runners, Target, TargetId }
export type { PlanPipeline } from '../../../packages/stagetwo/src/core/convert.ts'
export type { Note } from '../../../packages/stagetwo/src/core/model.ts'
// The help for to-dos is plain data, the same the CLI shows: the window loads it directly.
export { helpFor, helpTopic, type Help } from '../../../packages/stagetwo/src/core/help.ts'
// So is the overview: counted from the plan the window already has, the same as `stagetwo overview`.
export { donePercent, isGroup, overview, overviewHtml, pipelinesText, rewriteText, totalsText, type Counts, type Overview, type OverviewGroup, type OverviewRow } from '../../../packages/stagetwo/src/core/overview.ts'
export type ErrorReport = { code: string; exit_code: number; message: string }
export type Mappings = { secrets: Record<string, string>; runners: Runners; libraries: Libraries }

type Bridge = {
  invoke(name: string, args?: Record<string, unknown>): Promise<{ ok: true; value: unknown } | { ok: false; error: ErrorReport }>
  pickFolder(): Promise<string | null>
  saveFile(name: string, text: string): Promise<string | null>
  setTheme(theme: 'system' | 'light' | 'dark'): Promise<void>
}
const bridge = (window as unknown as { stagetwo?: Bridge }).stagetwo

/** True inside the desktop app, false in a plain browser. */
export const inDesktop = bridge !== undefined
/** The VS Code panel comes later; the theme menu already asks. */
export const inVsCode = false
export const ask = (message: string): Promise<boolean> => Promise.resolve(window.confirm(message))
export const setNativeTheme = (theme: 'system' | 'light' | 'dark') => void bridge?.setTheme(theme)

export class ApiError extends Error {
  readonly report: ErrorReport
  constructor(report: ErrorReport) {
    super(report.message)
    this.report = report
  }
}

async function call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!bridge) return fakeCall(name, args) as T
  const r = await bridge.invoke(name, args)
  if (!r.ok) throw new ApiError(r.error)
  return r.value as T
}

export const api = {
  targets: () => call<Target[]>('targets'),
  recent: () => call<Recent[]>('recent'),
  open: (root: string) => call<ProjectView>('open', { root }),
  init: (root: string, name: string, to: TargetId) => call<ProjectView>('init', { root, name, to }),
  forget: (root: string) => call<void>('forget', { root }),
  fetch: (root: string, url: string, user: string, token: string) => call<FetchResult>('fetch', { root, url, user, token }),
  addRepo: (root: string, path: string) => call<ProjectView>('addRepo', { root, path }),
  removeRepo: (root: string, name: string) => call<ProjectView>('removeRepo', { root, name }),
  mappings: (root: string) => call<Mappings>('mappings', { root }),
  saveMappings: (root: string, mappings: Mappings) => call<Mappings>('saveMappings', { root, mappings }),
  setDone: (root: string, item: { repo: string; pipeline: string; note: string }, done: boolean) => call<Done[]>('setDone', { root, ...item, done }),
  plan: (root: string) => call<PlanResult>('plan', { root }),
  preview: (root: string, to: TargetId) => call<Preview>('preview', { root, to }),
  source: (root: string, repo: string, path: string) => call<string>('source', { root, repo, path }),
  convert: (root: string, to: TargetId, force: boolean) => call<ConvertResult>('convert', { root, to, force }),
  /** A folder from the system's picker; in a browser, the next sample folder. */
  pickFolder: async (): Promise<string | null> => (bridge ? bridge.pickFolder() : (Object.keys(folders).find((r) => !opened.has(r)) ?? null)),
  /** Saves a file where the person chooses; null when they cancel. In a browser, a download. */
  saveFile: async (name: string, text: string): Promise<string | null> => {
    if (bridge) return bridge.saveFile(name, text)
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/html' }))
    a.download = name
    a.click()
    URL.revokeObjectURL(a.href)
    return name
  },
}

/* ---------- the browser stand-in ---------- */

type FakeFolder = { project: ProjectView; plan: PlanResult; mappings: Mappings; preview: Record<string, Preview>; sources: Record<string, string> }
const folders = fake.folders as unknown as Record<string, FakeFolder>
const opened = new Set<string>()
const written = new Set<string>()
const fail = (code: string, exit_code: number, message: string) => {
  throw new ApiError({ code, exit_code, message })
}

async function fakeCall(name: string, a: Record<string, unknown>): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 150)) // long enough to see the loading states
  const root = a.root as string
  const f = folders[root]
  if (root !== undefined && !f && name !== 'init') fail('STAGETWO_IO', 10, `${root} does not exist`)
  const key = (o: { repo: string; path: string }) => `${root}|${o.repo}|${o.path}`
  switch (name) {
    case 'targets':
      return fake.targets
    case 'recent':
      return Object.values(folders).map((x) => ({ root: x.project.root, name: x.project.root.split('/').at(-1), exists: true }))
    case 'open':
      opened.add(root)
      return f.project
    case 'init':
      return fail('STAGETWO_IO', 10, 'Creating a project works in the desktop app; the browser preview has sample folders only.')
    case 'forget':
      return null
    case 'fetch':
      // What a fetch from a Jenkins with these sample jobs answers; the sample project itself stays as it is.
      return { server: 'jenkins', url: a.url, folder: `${root}/servers/jenkins-example-com`, saved: ['jobs/nightly-backup/config.xml', 'jobs/platform/jobs/deploy/config.xml'], elsewhere: [{ job: 'shop', url: 'https://git.example.com/shop/shop.git', script: 'Jenkinsfile' }], skipped: [{ job: 'maven app', type: 'maven2-moduleset' }], added: true }
    case 'addRepo':
    case 'removeRepo':
      return fail('STAGETWO_IO', 10, 'Changing the repositories works in the desktop app; the browser preview has sample folders only.')
    case 'mappings':
      return f.mappings
    case 'saveMappings':
      f.mappings = a.mappings as Mappings
      return f.mappings
    case 'setDone': {
      const item = { repo: a.repo as string, pipeline: a.pipeline as string, note: a.note as string }
      f.plan.done = f.plan.done.filter((d) => !(d.repo === item.repo && d.pipeline === item.pipeline && d.note === item.note))
      if (a.done) f.plan.done.push({ ...item, by: 'you', on: new Date().toISOString().slice(0, 10) })
      return f.plan.done
    }
    case 'plan':
      return f.plan
    case 'preview': {
      const p = f.preview[a.to as string]
      return { ...p, outputs: p.outputs.map((o) => (written.has(key(o)) ? { ...o, exists: true, current: o.text } : o)) }
    }
    case 'source':
      return f.sources[`${a.repo as string}/${a.path as string}`]
    case 'convert': {
      const p = f.preview[a.to as string]
      const there = p.outputs.filter((o) => written.has(key(o)))
      if (there.length && !a.force) fail('STAGETWO_EXISTS', 21, `these files are there already: ${there.map((o) => o.path).join(', ')}`)
      for (const o of p.outputs) written.add(key(o))
      return { root, written: p.outputs.map((o) => ({ repo: o.repo, path: o.path, file: `${o.repo}/${o.path}` })), skipped: p.skipped, notes: p.notes }
    }
  }
  return fail('STAGETWO_INTERNAL', 1, `unknown command ${name}`)
}
