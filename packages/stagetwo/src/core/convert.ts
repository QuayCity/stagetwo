// plan and convert: every pipeline in every repository of a project read into the model, then
// judged for (plan) or written for (convert) a target. The CLI and the desktop app both call these.
// A folder without stagetwo.toml is a project of one repository: itself (project.ts).

import * as fs from 'node:fs'
import * as path from 'node:path'
import { StageTwoError, ioError } from './errors.ts'
import { SERVER_FILE } from './fetch.ts'
import { readJenkins } from './jenkins.ts'
import { isJobConfig, readJenkinsJob } from './jenkins-job.ts'
import { inline, libraryStep, readLibraryStep } from './library.ts'
import { jobSteps, status, type Names, type Note, type Pipeline, type Status } from './model.ts'
import { openProject, readDone, type Done, type Project, type Repo } from './project.ts'
import { scan, type Found } from './scan.ts'
import { TARGETS, WRITERS, targetById, type File, type TargetId } from './targets.ts'
import { readTeamCityKotlin, readTeamCityXml } from './teamcity.ts'

export type Entry = {
  repo: string
  found: Found
  /** undefined when the file could not be read */
  pipeline?: Pipeline
  /** why there is no pipeline */
  problem?: string
}

export type RepoInfo = { name: string; path: string; exists: boolean; pipelines: number; problem?: string }

export type PlanPipeline = {
  repo: string
  /** relative to the repository */
  path: string
  source: Found['source']
  format: Found['format']
  /** from scan: stage or build names, and the database tools it calls */
  units: string[]
  unit: Found['unit']
  database: Found['database']
  name?: string
  /** per target: converted, partial, manual; 'unsupported' when the file could not be read */
  status: Partial<Record<TargetId, Status | 'unsupported'>>
  /** the file each target writes it to, relative to the repository */
  files: Partial<Record<TargetId, string>>
  /** what is left to do by hand, whatever the platform */
  notes: Note[]
  /** and what is left for one platform in particular */
  target_notes: Partial<Record<TargetId, Note[]>>
  /** the jobs (TeamCity build types, Jenkins stages) and which ones each waits for */
  jobs: { id: string; name: string; needs: string[] }[]
  /** other pipelines, by name, that this one runs after or takes files from */
  links: Link[]
  problem?: string
}

export type Link = { kind: 'after' | 'download'; pipeline: string }

export type PlanResult = {
  root: string
  project: { name: string; file: boolean; to?: TargetId }
  targets: TargetId[]
  repos: RepoInfo[]
  pipelines: PlanPipeline[]
  /** notes ticked off in todo.toml */
  done: Done[]
}

export type Selection = { repos?: string[]; only?: string[] }

/** The project's repositories, each with its pipelines read; `repos` and `only` narrow it down. */
export function load(root: string, sel: Selection = {}): { project: Project; repos: RepoInfo[]; entries: Entry[] } {
  const project = openProject(root)
  for (const r of sel.repos ?? []) if (!project.repos.some((x) => x.name === r)) throw ioError(`${r} is not a repository of the project; stagetwo repos lists them`)
  const chosen = project.repos.filter((r) => !sel.repos?.length || sel.repos.includes(r.name))
  const wanted = (sel.only ?? []).map((p) => p.replace(/\\/g, '/').replace(/^\.\//, ''))
  const scans = new Map(project.repos.filter((r) => r.exists).map((r) => [r, scan(r.path).pipelines]))
  const { versions, urls } = serverLibraries(project.repos.filter((r) => r.exists))
  // a library repository without a library key: the one library the server loads from an address that ends in its name
  for (const r of project.repos.filter((x) => !x.named)) {
    const by = [...urls].filter(([, url]) => /([^/:]+?)(?:\.git)?\/*$/.exec(url)?.[1] === r.name)
    if (by.length === 1) r.library = by[0][0]
  }
  const names: Names = { secrets: project.secrets, libraryUrls: Object.fromEntries(urls) }
  const libraries = readLibraries(scans, names)
  names.libraries = [...libraries.values()].flat().flatMap((e) => (e.pipeline?.shared ? [{ ...libraryStep(e.pipeline), ...(versions.has(e.pipeline.shared.library) ? { version: versions.get(e.pipeline.shared.library) } : {}) }] : []))
  const repos: RepoInfo[] = []
  const entries: Entry[] = []
  for (const repo of chosen) {
    if (!repo.exists) {
      repos.push({ name: repo.name, path: repo.path, exists: false, pipelines: 0, problem: `${repo.path} does not exist` })
      continue
    }
    const found = scans.get(repo)!.filter((f) => !wanted.length || wanted.includes(f.path))
    repos.push({ name: repo.name, path: repo.path, exists: true, pipelines: found.length })
    entries.push(...readRepo(repo, found, names, libraries.get(repo)))
  }
  for (const w of wanted) if (!entries.some((e) => e.found.path === w)) throw ioError(`${w} is not a pipeline in ${chosen.map((r) => r.name).join(', ')}; run stagetwo scan to list them`)
  const pipelines = entries.flatMap((e) => (e.pipeline ? [e.pipeline] : []))
  linkStarts(pipelines)
  versionNotes(libraries, pipelines)
  return { project, repos, entries }
}

/** The default version and the repository of each library that a fetched server's folders set, from its stagetwo-server.json. */
function serverLibraries(repos: Repo[]): { versions: Map<string, string>; urls: Map<string, string> } {
  const versions = new Map<string, string>()
  const urls = new Map<string, string>()
  for (const r of repos) {
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(r.path, SERVER_FILE), 'utf8')) as { libraries?: { name?: string; version?: string; url?: string }[] }
      for (const l of saved.libraries ?? []) {
        if (l.name && l.version) versions.set(l.name, l.version)
        if (l.name && l.url) urls.set(l.name, l.url)
      }
    } catch {
      // not a server's copy
    }
  }
  return { versions, urls }
}

/**
 * The steps of every shared library in the project, chosen or not: the pipelines call them. Read
 * twice: once for each step's shape and inputs, then with those, so a step's calls to the others
 * of its library are known and can be copied in.
 */
function readLibraries(scans: Map<Repo, Found[]>, names: Names): Map<Repo, Entry[]> {
  const libs = [...scans].map(([r, found]) => [r, found.filter((f) => f.format === 'library')] as const).filter(([, found]) => found.length)
  const once = libs.flatMap(([r, found]) => readRepo(r, found, names)).flatMap((e) => (e.pipeline?.shared ? [libraryStep(e.pipeline)] : []))
  const out = new Map<Repo, Entry[]>()
  for (const [r, found] of libs) {
    const read = readRepo(r, found, { ...names, libraries: once })
    inline(read.flatMap((e) => (e.pipeline ? [e.pipeline] : [])))
    out.set(r, read)
  }
  return out
}

/** The library's first step (by path), where its repository-wide to-dos go. */
const firstStep = (ps: Pipeline[]) => ps.filter((p) => p.shared).sort((a, b) => (a.path < b.path ? -1 : 1))[0]

/** Each version of a library the pipelines call must be there: a to-do per version, on the first of its steps that are read. */
function versionNotes(libraries: Map<Repo, Entry[]>, ps: Pipeline[]): void {
  const refs = new Map<string, Set<string>>()
  for (const s of ps.filter((p) => !p.shared).flatMap((p) => p.jobs.flatMap(jobSteps))) if (s.kind === 'library') refs.set(s.library, (refs.get(s.library) ?? new Set()).add(s.ref))
  for (const [repo, entries] of libraries) {
    const first = firstStep(entries.flatMap((e) => (e.pipeline && ps.includes(e.pipeline) ? [e.pipeline] : [])))
    for (const ref of [...(refs.get(repo.library) ?? [])].sort()) first?.notes.push({ kind: 'other', topic: 'library-version', where: 'server', what: `Push the converted files of '${repo.library}' and put the tag (or branch) ${ref} on that commit: the pipelines that use it call that version.`, subject: `${repo.library}@${ref}` })
  }
}

/**
 * A Jenkins job that starts others when it succeeds (Build other projects): on the new platforms
 * the others wait for it, so each gets a trigger. A job that is not in the project keeps a note.
 */
function linkStarts(ps: Pipeline[]): void {
  for (const p of ps) {
    for (const s of p.starts ?? []) {
      const q = ps.find((x) => x.name === s.pipeline)
      if (!q) p.notes.push({ kind: 'trigger', topic: 'downstream', where: 'file', what: `On Jenkins this job starts ${s.pipeline} when it succeeds, which is not in the project: start that one from here.`, line: s.line })
      else if (!q.triggers.some((t) => t.kind === 'after' && t.pipeline === p.name)) q.triggers.push({ kind: 'after', pipeline: p.name, line: s.line })
    }
  }
}

/** done: the repository's files read already (its library steps), taken as they are. */
function readRepo(repo: Repo, found: Found[], names: Names, done: Entry[] = []): Entry[] {
  const entries = found.map((f): Entry => {
    const read = done.find((e) => e.found.path === f.path)
    if (read) return read
    try {
      const text = fs.readFileSync(path.join(repo.path, f.path), 'utf8')
      const pipeline =
        f.format === 'library' ? readLibraryStep(text, f.path, repo.library, names)
        : f.source === 'jenkins' ? (isJobConfig(f.path) ? readJenkinsJob(text, f.path, names) : readJenkins(text, f.path, repo.name, names))
        : f.format === 'xml' ? readTeamCityXml(text, f.path, names)
        : readTeamCityKotlin(text, f.path, names)
      return { repo: repo.name, found: f, pipeline }
    } catch (e) {
      return { repo: repo.name, found: f, problem: `Could not be read: ${(e as Error).message}` }
    }
  })
  // Two pipelines of one repository with the same name would write the same file.
  const taken = new Set<string>()
  for (const e of entries) {
    if (!e.pipeline) continue
    let name = e.pipeline.name
    for (let i = 2; taken.has(name); i++) name = `${e.pipeline.name}-${i}`
    taken.add(name)
    e.pipeline.name = name
  }
  return entries
}

const isLabelNote = (n: Note) => n.kind === 'runner' && n.where === 'server' && n.subject !== undefined

/**
 * A pipeline's notes for one target: the reader's (but a runner label the project maps for this
 * target needs no note) and the writer's own.
 */
function targetNotes(p: Pipeline, t: TargetId, project: Project, all: Pipeline[]): Note[] {
  const labels = p.notes.filter((n) => isLabelNote(n) && !project.runners[n.subject!]?.[t])
  // A library's first step (by path) says where the library lives, until the project says so.
  const lib = p.shared?.library
  const location: Note[] = lib && firstStep(all) === p && !project.libraries[lib]?.[t] ? [{ kind: 'other', topic: 'library-location', where: 'server', what: `Set where the shared library '${lib}' lives on ${targetById(t)!.name} ([libraries.${lib}] in stagetwo.toml, or Mappings in the app): the written files say OWNER/${lib} until then.`, subject: lib }] : []
  return [...labels, ...location, ...(WRITERS[t].notes?.(p, all) ?? [])]
}

const runner = (project: Project, t: TargetId) => (label: string) => project.runners[label]?.[t]
const libraryAt = (project: Project, t: TargetId) => (lib: string) => project.libraries[lib]?.[t]

function byRepo(entries: Entry[]): Map<string, Pipeline[]> {
  const m = new Map<string, Pipeline[]>()
  for (const e of entries) if (e.pipeline) m.set(e.repo, [...(m.get(e.repo) ?? []), e.pipeline])
  return m
}

export function plan(root: string, opts: Selection & { to?: TargetId } = {}): PlanResult {
  const { project, repos, entries } = load(root, opts)
  const targets = opts.to ? [opts.to] : TARGETS.map((t) => t.id)
  const groups = byRepo(entries)
  // The files of each repository per target, to tell each pipeline which file it lands in.
  const written = new Map<string, Record<string, File[]>>()
  for (const [repo, ps] of groups) written.set(repo, Object.fromEntries(targets.map((t) => [t, WRITERS[t].files(ps, runner(project, t), libraryAt(project, t))])))
  return {
    root: project.root,
    project: { name: project.name, file: project.file, ...(project.to ? { to: project.to } : {}) },
    targets,
    repos,
    done: project.file ? readDone(project.root) : [],
    pipelines: entries.map((e) => {
      const st: PlanPipeline['status'] = {}
      const files: PlanPipeline['files'] = {}
      const extra: PlanPipeline['target_notes'] = {}
      const p = e.pipeline
      for (const t of targets) {
        if (!p) {
          st[t] = 'unsupported'
          continue
        }
        extra[t] = targetNotes(p, t, project, groups.get(e.repo) ?? [p])
        st[t] = status(p, extra[t])
        // With several pipelines on GitLab: its own child file, not the root that starts them.
        const holding = written.get(e.repo)![t].filter((f) => f.pipelines.includes(p.path))
        files[t] = (holding.find((f) => f.pipelines.length === 1) ?? holding[0])?.path
      }
      return {
        repo: e.repo,
        path: e.found.path,
        source: e.found.source,
        format: e.found.format,
        units: e.found.units,
        unit: e.found.unit,
        database: e.found.database,
        ...(p ? { name: p.name } : {}),
        status: st,
        files,
        notes: p ? p.notes.filter((n) => !isLabelNote(n)) : [],
        target_notes: extra,
        jobs: p ? p.jobs.map((j) => ({ id: j.id, name: j.name, needs: j.needs })) : [],
        links: p ? linksOf(p) : [],
        ...(e.problem ? { problem: e.problem } : {}),
      }
    }),
  }
}

function linksOf(p: Pipeline): Link[] {
  const all: Link[] = [
    ...p.triggers.flatMap((t) => (t.kind === 'after' ? [{ kind: 'after' as const, pipeline: t.pipeline }] : [])),
    ...p.jobs.flatMap(jobSteps).flatMap((s) => (s.kind === 'download' ? [{ kind: 'download' as const, pipeline: s.from }] : [])),
  ]
  return all.filter((l, i) => all.findIndex((x) => x.kind === l.kind && x.pipeline === l.pipeline) === i)
}

/** A file to write; `pipelines` are the source files it holds (GitLab's root file holds several). */
export type Output = {
  repo: string
  /** relative to the repository */
  path: string
  text: string
  exists: boolean
  pipelines: string[]
  /** what is in the file now, when it exists: to show what overwriting it would change */
  current?: string
}

export type Skipped = { repo: string; path: string; problem: string }
export type ListedNote = Note & { repo: string; pipeline: string }

export type Preview = { root: string; outputs: Output[]; skipped: Skipped[]; notes: ListedNote[] }

/** Where a repository's files go: into the repository, or under --output-dir (per repository when there are several). */
function destination(project: Project, repo: RepoInfo, outputDir: string | undefined, several: boolean): string {
  if (!outputDir) return repo.path
  const out = path.resolve(project.root, outputDir)
  return several ? path.join(out, repo.name) : out
}

/** The files convert would write, in memory: what the app shows before anything is written. */
export function preview(root: string, to: TargetId, opts: Selection & { outputDir?: string } = {}): Preview {
  const { project, repos, entries } = load(root, opts)
  const groups = byRepo(entries)
  const outputs: Output[] = []
  for (const repo of repos) {
    const ps = groups.get(repo.name)
    if (!ps) continue
    const dest = destination(project, repo, opts.outputDir, project.repos.length > 1)
    for (const f of WRITERS[to].files(ps, runner(project, to), libraryAt(project, to))) {
      const there = path.join(dest, f.path)
      outputs.push(fs.existsSync(there) ? { repo: repo.name, ...f, exists: true, current: fs.readFileSync(there, 'utf8') } : { repo: repo.name, ...f, exists: false })
    }
  }
  const skipped = [
    ...repos.flatMap((r) => (r.problem ? [{ repo: r.name, path: '.', problem: r.problem }] : [])),
    ...entries.flatMap((e) => (e.pipeline ? [] : [{ repo: e.repo, path: e.found.path, problem: e.problem! }])),
  ]
  const notes = entries.flatMap((e) => (e.pipeline ? [...e.pipeline.notes.filter((n) => !isLabelNote(n)), ...targetNotes(e.pipeline, to, project, groups.get(e.repo) ?? [e.pipeline])].map((n) => ({ ...n, repo: e.repo, pipeline: e.found.path })) : []))
  return { root: project.root, outputs, skipped, notes }
}

export type ConvertResult = { root: string; written: { repo: string; path: string; file: string }[]; skipped: Skipped[]; notes: ListedNote[] }

/** Writes the files. Refuses to overwrite any file that is there already, unless force. */
export function convert(root: string, to: TargetId, opts: Selection & { outputDir?: string; force?: boolean } = {}): ConvertResult {
  const { root: abs, outputs, skipped, notes } = preview(root, to, opts)
  const { project, repos } = load(root, opts)
  const where = (o: Output) => path.join(destination(project, repos.find((r) => r.name === o.repo)!, opts.outputDir, project.repos.length > 1), o.path)
  const there = outputs.filter((o) => o.exists)
  if (there.length && !opts.force) {
    const list = there.map((o) => (project.repos.length > 1 ? `${o.repo}: ${o.path}` : o.path)).join(', ')
    throw new StageTwoError('STAGETWO_EXISTS', 21, `these files are there already: ${list}; use --force to overwrite them`)
  }
  for (const o of outputs) {
    fs.mkdirSync(path.dirname(where(o)), { recursive: true })
    fs.writeFileSync(where(o), o.text)
  }
  return { root: abs, written: outputs.map((o) => ({ repo: o.repo, path: o.path, file: where(o) })), skipped, notes }
}
