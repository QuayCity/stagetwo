// What the desktop app's screens call (through electron/main.ts). Each command is a thin call into
// the core, so the app and the CLI can never disagree about a pipeline.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { convert, plan, preview } from '../core/convert.ts'
import { ioError } from '../core/errors.ts'
import { fetchServer } from '../core/fetch.ts'
import { addRepo, initProject, openProject, removeRepo, saveMappings, setDone, type Libraries, type Project, type Runners } from '../core/project.ts'
import { scan } from '../core/scan.ts'
import { TARGETS, targetById, type TargetId } from '../core/targets.ts'

export type Host = {
  /** where the app keeps its own files (recent projects) */
  configDir: string
}

/** An open project, as the window shows it. */
export type ProjectView = {
  root: string
  name: string
  /** false: a repository opened as a project of itself, without stagetwo.toml */
  file: boolean
  to?: TargetId
  repos: { name: string; path: string; written: string; exists: boolean; branch: string | null }[]
}
export type Recent = { name: string; root: string; exists: boolean }

type Args = Record<string, unknown>
export type Command = (args: Args, host: Host) => unknown

const text = (a: Args, key: string): string => {
  const v = a[key]
  if (typeof v !== 'string' || !v) throw ioError(`${key} is missing`)
  return v
}
const target = (a: Args, key = 'to'): TargetId => {
  const t = targetById(text(a, key))
  if (!t) throw ioError(`unknown target ${String(a[key])}`)
  return t.id
}
const strings = (a: Args, key: string): string[] => (Array.isArray(a[key]) ? (a[key] as unknown[]).filter((x): x is string => typeof x === 'string') : [])

/** The branch checked out, from .git/HEAD (no git program needed); null when not on a branch. */
function branch(root: string): string | null {
  try {
    return /^ref: refs\/heads\/(.+)$/m.exec(fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8'))?.[1] ?? null
  } catch {
    return null
  }
}

const view = (p: Project): ProjectView => ({
  root: p.root,
  name: p.name,
  file: p.file,
  ...(p.to ? { to: p.to } : {}),
  repos: p.repos.map((r) => ({ ...r, branch: r.exists ? branch(r.path) : null })),
})

const recentFile = (host: Host) => path.join(host.configDir, 'recent.json')

function readRecent(host: Host): string[] {
  try {
    const v = JSON.parse(fs.readFileSync(recentFile(host), 'utf8'))
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function remember(host: Host, root: string): void {
  fs.mkdirSync(host.configDir, { recursive: true })
  fs.writeFileSync(recentFile(host), JSON.stringify([root, ...readRecent(host).filter((r) => r !== root)].slice(0, 10), null, 2))
}

export const commands: Record<string, Command> = {
  targets: () => TARGETS,

  recent: (_a, host): Recent[] => readRecent(host).map((root) => ({ root, name: path.basename(root), exists: fs.existsSync(root) })),

  /** A project folder (with stagetwo.toml) or a repository; remembered as recent. */
  open: (a, host): ProjectView => {
    const p = openProject(text(a, 'root'))
    remember(host, p.root)
    return view(p)
  },

  /** A new stagetwo.toml in the folder (made when it is not there). */
  init: (a, host): ProjectView => {
    const p = initProject(text(a, 'root'), { ...(typeof a.name === 'string' && a.name ? { name: a.name } : {}), to: target(a) })
    remember(host, p.root)
    return view(p)
  },

  forget: (a, host) => {
    const root = text(a, 'root')
    fs.mkdirSync(host.configDir, { recursive: true })
    fs.writeFileSync(recentFile(host), JSON.stringify(readRecent(host).filter((r) => r !== root), null, 2))
  },

  /** A Jenkins or TeamCity server's jobs saved in the project; the token is used for this call only. */
  fetch: (a) => fetchServer(text(a, 'root'), text(a, 'url'), { ...(typeof a.user === 'string' && a.user ? { user: a.user } : {}), ...(typeof a.token === 'string' && a.token ? { token: a.token } : {}) }),

  addRepo: (a) => view(addRepo(text(a, 'root'), text(a, 'path'))),
  removeRepo: (a) => view(removeRepo(text(a, 'root'), text(a, 'name'))),

  /** The project's [secrets], [runners] and [libraries], as the Mappings screen edits them. */
  mappings: (a) => {
    const p = openProject(text(a, 'root'))
    return { secrets: p.secrets, runners: p.runners, libraries: p.libraries }
  },
  saveMappings: (a) => {
    const m = a.mappings as { secrets?: Record<string, string>; runners?: Runners; libraries?: Libraries } | undefined
    const p = saveMappings(text(a, 'root'), { secrets: m?.secrets ?? {}, runners: m?.runners ?? {}, ...(m?.libraries ? { libraries: m.libraries } : {}) })
    return { secrets: p.secrets, runners: p.runners, libraries: p.libraries }
  },

  setDone: (a) => setDone(text(a, 'root'), { repo: text(a, 'repo'), pipeline: text(a, 'pipeline'), note: text(a, 'note') }, a.done === true),

  plan: (a) => plan(text(a, 'root'), { repos: strings(a, 'repos') }),

  preview: (a) => preview(text(a, 'root'), target(a), { repos: strings(a, 'repos'), only: strings(a, 'only') }),

  /** A pipeline's source text, for the side-by-side view. Only files scan finds as pipelines. */
  source: (a) => {
    const project = openProject(text(a, 'root'))
    const repo = project.repos.find((r) => r.name === text(a, 'repo'))
    if (!repo) throw ioError(`${String(a.repo)} is not a repository of the project`)
    const s = scan(repo.path)
    const file = text(a, 'path')
    if (!s.pipelines.some((p) => p.path === file)) throw ioError(`${file} is not a pipeline in ${s.root}`)
    return fs.readFileSync(path.join(s.root, file), 'utf8')
  },

  convert: (a) => convert(text(a, 'root'), target(a), { repos: strings(a, 'repos'), force: a.force === true }),
}
