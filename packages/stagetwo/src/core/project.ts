// A StageTwo project: one folder for a migration over many repositories. stagetwo.toml says
// which repositories (folders on this computer), which platform, and the names the team chose for
// secrets and runners there; todo.toml keeps what has been done by hand. A folder without
// stagetwo.toml is a project of one repository: itself, as before.

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parse, stringify } from 'smol-toml'
import { StageTwoError, ioError } from './errors.ts'
import { slug } from './model.ts'
import { scan } from './scan.ts'
import { targetById, type TargetId } from './targets.ts'

export const PROJECT_FILE = 'stagetwo.toml'
export const TODO_FILE = 'todo.toml'

export type Repo = {
  name: string
  /** absolute */
  path: string
  /** as written in stagetwo.toml */
  written: string
  /**
   * the shared library this folder is: the `library` key, else the name a fetched server loads it by
   * when its address ends in this folder's name, else its name
   */
  library: string
  /** the library key is set: plan leaves the name as it is */
  named?: true
  exists: boolean
}

/** A runner label (Jenkins label, TeamCity agent name) -> the runner to use, per platform. */
export type Runners = Record<string, Partial<Record<TargetId, string>>>

/** A shared library's name -> where it lives on the new platform, per platform. */
export type Libraries = Record<string, Partial<Record<TargetId, string>>>

export type Project = {
  root: string
  /** whether stagetwo.toml exists; false: a folder opened as a project of itself */
  file: boolean
  name: string
  to?: TargetId
  repos: Repo[]
  secrets: Record<string, string>
  runners: Runners
  libraries: Libraries
}

export const configError = (message: string) => new StageTwoError('STAGETWO_CONFIG', 11, message)

function folder(dir: string): string {
  const abs = path.resolve(dir)
  let stat: fs.Stats
  try {
    stat = fs.statSync(abs)
  } catch {
    throw ioError(`${abs} does not exist`)
  }
  if (!stat.isDirectory()) throw ioError(`${abs} is not a folder`)
  return abs
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

function readTable(file: string): Record<string, unknown> {
  try {
    return parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
  } catch (e) {
    throw configError(`${file} could not be read: ${(e as Error).message}`)
  }
}

const strings = (v: unknown, where: string): Record<string, string> => {
  if (v === undefined) return {}
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw configError(`${where} must be a table`)
  for (const [k, x] of Object.entries(v)) if (typeof x !== 'string') throw configError(`${where}.${k} must be a string`)
  return Object.fromEntries(Object.entries(v)) // a plain object: the parser's tables have no prototype
}

export function openProject(dir: string): Project {
  const root = folder(dir)
  const file = path.join(root, PROJECT_FILE)
  if (!fs.existsSync(file)) {
    const name = path.basename(root)
    return { root, file: false, name, repos: [{ name, path: root, written: '.', library: name, exists: true }], secrets: {}, runners: {}, libraries: {} }
  }
  const t = readTable(file)
  const project = (t.project ?? {}) as Record<string, unknown>
  const to = project.to
  if (to !== undefined && (typeof to !== 'string' || !targetById(to))) throw configError(`${PROJECT_FILE}: project.to must be github, azure-devops or gitlab, not '${String(to)}'`)
  const repos: Repo[] = []
  const list = t.repos ?? []
  if (!Array.isArray(list)) throw configError(`${PROJECT_FILE}: repos must be a list of [[repos]] tables`)
  for (const [i, r] of list.entries()) {
    const written = (r as Record<string, unknown>)?.path
    if (typeof written !== 'string' || !written) throw configError(`${PROJECT_FILE}: repos ${i + 1} has no path`)
    const abs = path.resolve(root, written)
    let name = typeof (r as Record<string, unknown>).name === 'string' ? ((r as Record<string, unknown>).name as string) : path.basename(abs)
    for (let n = 2; repos.some((x) => x.name === name); n++) name = `${path.basename(abs)}-${n}`
    const library = (r as Record<string, unknown>).library
    if (library !== undefined && (typeof library !== 'string' || !library)) throw configError(`${PROJECT_FILE}: repos ${i + 1}: library must be text`)
    repos.push({ name, path: abs, written, library: library ?? name, ...(library !== undefined ? { named: true as const } : {}), exists: isDir(abs) })
  }
  const runners: Runners = {}
  const rt = t.runners ?? {}
  if (typeof rt !== 'object' || Array.isArray(rt)) throw configError(`${PROJECT_FILE}: runners must be a table`)
  for (const [label, v] of Object.entries(rt as Record<string, unknown>)) {
    const per = strings(v, `runners.${label}`)
    for (const k of Object.keys(per)) if (!targetById(k)) throw configError(`${PROJECT_FILE}: runners.${label}.${k}: use github, azure-devops or gitlab`)
    runners[label] = per as Partial<Record<TargetId, string>>
  }
  const libraries: Libraries = {}
  const lt = t.libraries ?? {}
  if (typeof lt !== 'object' || Array.isArray(lt)) throw configError(`${PROJECT_FILE}: libraries must be a table`)
  for (const [lib, v] of Object.entries(lt as Record<string, unknown>)) {
    const per = strings(v, `libraries.${lib}`)
    for (const k of Object.keys(per)) if (!targetById(k)) throw configError(`${PROJECT_FILE}: libraries.${lib}.${k}: use github, azure-devops or gitlab`)
    libraries[lib] = per as Partial<Record<TargetId, string>>
  }
  return {
    root,
    file: true,
    name: typeof project.name === 'string' ? project.name : path.basename(root),
    ...(to ? { to: to as TargetId } : {}),
    repos,
    secrets: strings(t.secrets, 'secrets'),
    runners,
    libraries,
  }
}

/** The file `stagetwo init` writes: commented, so it explains itself. */
function template(name: string, to: TargetId, repos: string[]): string {
  const q = (s: string) => JSON.stringify(s)
  return [
    '# A StageTwo migration project: the repositories to move, and the names chosen for the new platform.',
    '',
    '[project]',
    `name = ${q(name)}`,
    '# The platform to convert to: github, azure-devops or gitlab.',
    `to = ${q(to)}`,
    '',
    '# The repositories, as folders on this computer: relative to this file, or absolute.',
    ...(repos.length ? repos.flatMap((r) => ['[[repos]]', `path = ${q(r)}`, '']) : ['# [[repos]]', '# path = "../shop"', '']),
    '# Secret names on the new platform, by the Jenkins credential or the TeamCity parameter:',
    '# "shop-db-url" = "SHOP_DB_URL"',
    '[secrets]',
    '',
    '# Runners on the new platform, by Jenkins label or TeamCity agent name:',
    '# [runners.windows]',
    '# github = "windows-latest"',
    '# azure-devops = "windows-latest"',
    '# gitlab = "windows"',
    '',
    '# Shared libraries, by name: where each lives on the new platform. A [[repos]] folder is the',
    '# library called by its `library` key, else by its name.',
    '# [libraries.shop-steps]',
    '# github = "quaycity/shop-steps"',
    '',
  ].join('\n')
}

/** Creates stagetwo.toml. A folder that holds pipelines itself becomes the project's first repository. */
export function initProject(dir: string, opts: { name?: string; to?: TargetId } = {}): Project {
  fs.mkdirSync(path.resolve(dir), { recursive: true })
  const root = folder(dir)
  const file = path.join(root, PROJECT_FILE)
  if (fs.existsSync(file)) throw new StageTwoError('STAGETWO_EXISTS', 21, `${file} is there already`)
  const own = scan(root).pipelines.length ? ['.'] : []
  fs.writeFileSync(file, template(opts.name ?? slug(path.basename(root)), opts.to ?? 'github', own))
  return openProject(root)
}

function writeTable(root: string, change: (t: Record<string, unknown>) => void): Project {
  const file = path.join(root, PROJECT_FILE)
  if (!fs.existsSync(file)) throw configError(`${root} has no ${PROJECT_FILE}: run stagetwo init there first`)
  const t = readTable(file)
  change(t)
  fs.writeFileSync(file, stringify(t) + '\n')
  return openProject(root)
}

/** Adds a repository, written relative to the project when it is near, else absolute. */
export function addRepo(dir: string, repo: string, name?: string): Project {
  const project = openProject(dir)
  const abs = folder(path.resolve(project.root, repo))
  if (project.repos.some((r) => r.path === abs)) throw configError(`${abs} is in the project already`)
  if (name && project.repos.some((r) => r.name === name)) throw configError(`there is a repository called ${name} already`)
  const rel = path.relative(project.root, abs)
  const written = (!rel || (!path.isAbsolute(rel) && rel.split(path.sep).filter((s) => s === '..').length <= 2) ? rel || '.' : abs).split(path.sep).join('/')
  return writeTable(project.root, (t) => {
    const list = Array.isArray(t.repos) ? t.repos : []
    list.push({ path: written, ...(name ? { name } : {}) })
    t.repos = list
  })
}

export function removeRepo(dir: string, name: string): Project {
  const project = openProject(dir)
  const repo = project.repos.find((r) => r.name === name)
  if (!repo) throw configError(`no repository called ${name} in the project; stagetwo repos lists them`)
  return writeTable(project.root, (t) => {
    t.repos = (Array.isArray(t.repos) ? t.repos : []).filter((r) => path.resolve(project.root, String((r as { path?: unknown }).path)) !== repo.path)
  })
}

/** Replaces the [secrets] and [runners] tables, and [libraries] when given; empty names are left out. */
export function saveMappings(dir: string, m: { secrets: Record<string, string>; runners: Runners; libraries?: Libraries }): Project {
  const clean = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '' && !(typeof v === 'object' && v && !Object.keys(v).length)))
  return writeTable(folder(dir), (t) => {
    t.secrets = clean(m.secrets)
    t.runners = clean(Object.fromEntries(Object.entries(m.runners).map(([k, v]) => [k, clean(v)])))
    if (m.libraries) t.libraries = clean(Object.fromEntries(Object.entries(m.libraries).map(([k, v]) => [k, clean(v)])))
  })
}

/* ---------------- todo.toml ---------------- */

/** A note someone has done: matched by repository, pipeline and its text. */
export type Done = { repo: string; pipeline: string; note: string; by: string; on: string }

export function readDone(dir: string): Done[] {
  const file = path.join(path.resolve(dir), TODO_FILE)
  if (!fs.existsSync(file)) return []
  const list = readTable(file).done
  return Array.isArray(list) ? (list as Done[]).filter((d) => typeof d?.note === 'string') : []
}

/** Marks a note done or not; needs a project file, so the list lives next to it. */
export function setDone(dir: string, item: { repo: string; pipeline: string; note: string }, done: boolean, by = os.userInfo().username): Done[] {
  const project = openProject(dir)
  if (!project.file) throw configError(`${project.root} has no ${PROJECT_FILE}: run stagetwo init there to keep a to-do list`)
  const same = (d: Done) => d.repo === item.repo && d.pipeline === item.pipeline && d.note === item.note
  const list = readDone(project.root).filter((d) => !same(d))
  // Only what matches it again: callers may pass a whole to-do item.
  if (done) list.push({ repo: item.repo, pipeline: item.pipeline, note: item.note, by, on: new Date().toISOString().slice(0, 10) })
  fs.writeFileSync(path.join(project.root, TODO_FILE), '# What has been done by hand, written by StageTwo.\n\n' + stringify({ done: list }) + '\n')
  return list
}
