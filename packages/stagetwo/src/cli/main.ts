#!/usr/bin/env node
// The `stagetwo` command line: a thin layer over the core. The CI contract: with
// --output-type json, one JSON object per command on stdout; progress on stderr; stable exit
// codes (0 done, 2 usage mistake, the rest from core/errors.ts); never prompts.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseArgs, type ParseArgsConfig } from 'node:util'
import { asStageTwoError, ioError, type StageTwoError } from '../core/errors.ts'
import { convert, plan, type ConvertResult, type PlanResult } from '../core/convert.ts'
import { fetchServer, type FetchResult } from '../core/fetch.ts'
import { addRepo, initProject, openProject, PROJECT_FILE, removeRepo, setDone, type Project } from '../core/project.ts'
import { graph, mermaid } from '../core/graph.ts'
import { helpFor, type Help } from '../core/help.ts'
import type { Note } from '../core/model.ts'
import { isGroup, overview, overviewHtml, pipelinesText, rewriteText, totalsText, type Counts, type Overview, type OverviewGroup, type OverviewRow } from '../core/overview.ts'
import { scan, scanTable } from '../core/scan.ts'
import { TARGETS, targetById, type TargetId } from '../core/targets.ts'
import { VERSION } from '../version.ts'

type OptionSpec = { type: 'string' | 'boolean'; short?: string; multiple?: boolean; default?: string; help: string; value?: string }
type Values = Record<string, string | boolean | string[] | undefined>

type Ctx = {
  /** the folder to work on: the positional argument, or --project-dir */
  root: string
  json: boolean
}

/** What a command returns: the JSON result and the text shown without --output-type json. */
type Answer = [result: unknown, text: string]

type Command = {
  help: string
  aliases?: string[]
  options?: Record<string, OptionSpec>
  positional?: { name: string; help: string }
  run(ctx: Ctx, v: Values, positional: string | undefined): Promise<Answer>
}

const GLOBAL: Record<string, OptionSpec> = {
  'project-dir': { type: 'string', short: 'C', default: '.', help: 'Project folder (with stagetwo.toml), or a repository', value: 'DIR' },
  'output-type': { type: 'string', default: 'text', help: 'text or json', value: 'TYPE' },
  help: { type: 'boolean', short: 'h', help: 'Show help' },
  version: { type: 'boolean', short: 'V', help: 'Show the version' },
}

const REPO: OptionSpec = { type: 'string', multiple: true, help: 'Only this repository of the project (repeatable)', value: 'NAME' }
const PIPELINE: OptionSpec = { type: 'string', multiple: true, help: 'Only this pipeline, as scan lists it (repeatable)', value: 'PATH' }
const list = (v: Values, key: string) => (v[key] as string[] | undefined) ?? []
const where = (ctx: Ctx, dir: string | undefined) => (dir ? path.resolve(dir) : ctx.root)

const COMMANDS: Record<string, Command> = {
  init: {
    help: 'Start a migration project: writes stagetwo.toml in the folder. A folder that holds pipelines itself becomes its first repository; add-repo adds others.',
    positional: { name: 'DIR', help: 'Folder for the project (instead of --project-dir); made when it is not there' },
    options: {
      name: { type: 'string', help: 'Project name (default: the folder name)', value: 'NAME' },
      to: { type: 'string', help: 'The platform to convert to [default: github]', value: 'TARGET' },
    },
    async run(ctx, v, dir) {
      const p = initProject(where(ctx, dir), { ...(v.name ? { name: v.name as string } : {}), ...(v.to ? { to: target(v.to as string) } : {}) })
      return [p, [`Wrote ${path.join(p.root, PROJECT_FILE)}`, ...reposText(p), '', 'Next: stagetwo add-repo <folder>, then stagetwo plan'].join('\n')]
    },
  },
  repos: {
    help: 'List the repositories of the project, and whether each folder is there.',
    async run(ctx) {
      const p = openProject(ctx.root)
      return [p, [`${p.name}${p.file ? '' : ' (no stagetwo.toml: this folder only)'}`, ...reposText(p)].join('\n')]
    },
  },
  'add-repo': {
    help: 'Add a repository (a folder on this computer) to the project.',
    positional: { name: 'FOLDER', help: 'The repository: relative to the project folder, or absolute' },
    options: { name: { type: 'string', help: 'Name in the project (default: the folder name)', value: 'NAME' } },
    async run(ctx, v, folder) {
      if (!folder) throw new UsageError('add-repo needs the folder of a repository')
      const p = addRepo(ctx.root, folder, v.name as string | undefined)
      return [p, reposText(p).join('\n')]
    },
  },
  'remove-repo': {
    help: 'Take a repository out of the project (its folder stays as it is).',
    positional: { name: 'NAME', help: 'The repository, as stagetwo repos lists it' },
    async run(ctx, _v, name) {
      if (!name) throw new UsageError('remove-repo needs the name of a repository')
      const p = removeRepo(ctx.root, name)
      return [p, reposText(p).join('\n')]
    },
  },
  fetch: {
    help: 'Read the jobs of a Jenkins or TeamCity server through its API, and save them in the project as files that plan and convert read like any repository. Reads only, never secrets. The API token comes from STAGETWO_TOKEN, so it stays out of your shell history.',
    positional: { name: 'URL', help: 'The server, as you open it in a browser' },
    options: {
      user: { type: 'string', help: 'Jenkins: the user the token belongs to (or STAGETWO_USER); TeamCity needs only the token', value: 'USER' },
      folder: { type: 'string', help: 'Where in the project to save it [default: servers/<host>]', value: 'DIR' },
    },
    async run(ctx, v, url) {
      if (!url) throw new UsageError('fetch needs the address of the server')
      const user = (v.user as string | undefined) ?? process.env.STAGETWO_USER
      const r = await fetchServer(ctx.root, url, {
        ...(user ? { user } : {}),
        ...(process.env.STAGETWO_TOKEN ? { token: process.env.STAGETWO_TOKEN } : {}),
        ...(v.folder ? { folder: v.folder as string } : {}),
        progress: (line) => process.stderr.write(`  ${line}\n`),
      })
      return [r, fetchText(r)]
    },
  },
  scan: {
    help: 'Find the Jenkins and TeamCity pipelines in a repository. Lists each pipeline with its stages or builds and the database tools it calls.',
    positional: { name: 'DIR', help: 'Folder to scan (instead of --project-dir)' },
    async run(ctx, _v, dir) {
      const r = scan(where(ctx, dir))
      return [r, scanTable(r)]
    },
  },
  plan: {
    help: 'Read every pipeline of the project and say how much of it converts, for each platform StageTwo writes for (or one, with --to). Writes nothing. Lists what is left to do by hand.',
    positional: { name: 'DIR', help: 'Project or repository folder (instead of --project-dir)' },
    options: {
      to: { type: 'string', help: 'Only this platform (stagetwo targets lists them)', value: 'TARGET' },
      repo: REPO,
      pipeline: PIPELINE,
    },
    async run(ctx, v, dir) {
      const to = v.to === undefined ? undefined : target(v.to as string)
      const r = plan(where(ctx, dir), { to, repos: list(v, 'repo'), only: list(v, 'pipeline') })
      return [r, planText(r)]
    },
  },
  graph: {
    help: 'Draw the pipelines of the project as a Mermaid flowchart: the jobs inside each, and which pipeline runs after or takes files from which. Put it in a ```mermaid block in any markdown file, and GitHub, Azure DevOps and GitLab draw it. With --to, each pipeline is outlined by how far it converts.',
    positional: { name: 'DIR', help: 'Project or repository folder (instead of --project-dir)' },
    options: {
      to: { type: 'string', help: 'Outline each pipeline by its status for this platform', value: 'TARGET' },
      repo: REPO,
      pipeline: PIPELINE,
    },
    async run(ctx, v, dir) {
      const to = v.to === undefined ? undefined : target(v.to as string)
      const sel = { repos: list(v, 'repo'), only: list(v, 'pipeline') }
      const r = plan(where(ctx, dir), { to, ...sel })
      const text = mermaid(r, to, Boolean(sel.repos.length || sel.only.length))
      return [{ root: r.root, ...graph(r), mermaid: text }, text]
    },
  },
  convert: {
    help: "Write the pipelines for another platform, into each repository. Never overwrites a file without --force; use --output-dir to write them somewhere else first and look.",
    positional: { name: 'DIR', help: 'Project or repository folder (instead of --project-dir)' },
    options: {
      to: { type: 'string', help: "The platform to write for (default: the project's)", value: 'TARGET' },
      repo: REPO,
      pipeline: PIPELINE,
      'output-dir': { type: 'string', help: 'Write the files under this folder instead (per repository when there are several)', value: 'DIR' },
      force: { type: 'boolean', help: 'Overwrite files that are there already' },
    },
    async run(ctx, v, dir) {
      const root = where(ctx, dir)
      const to = v.to !== undefined ? target(v.to as string) : openProject(root).to
      if (!to) throw new UsageError('convert needs --to (or project.to in stagetwo.toml); stagetwo targets lists the platforms')
      const r = convert(root, to, {
        repos: list(v, 'repo'),
        only: list(v, 'pipeline'),
        outputDir: v['output-dir'] === undefined ? undefined : path.resolve(v['output-dir'] as string),
        force: v.force === true,
      })
      return [r, convertText(r)]
    },
  },
  todo: {
    help: "List what is left to do by hand for the project's platform (or --to), explain how to do item N with --explain, and tick items off with --done or --undo. The list is kept in todo.toml, next to stagetwo.toml.",
    options: {
      to: { type: 'string', help: "The platform (default: the project's)", value: 'TARGET' },
      done: { type: 'string', multiple: true, help: 'Mark item N done (repeatable)', value: 'N' },
      undo: { type: 'string', multiple: true, help: 'Mark item N not done (repeatable)', value: 'N' },
      explain: { type: 'string', help: 'How to do item N on the platform', value: 'N' },
    },
    async run(ctx, v) {
      const to = v.to !== undefined ? target(v.to as string) : openProject(ctx.root).to
      if (!to) throw new UsageError('todo needs --to (or project.to in stagetwo.toml)')
      let items = todoItems(plan(ctx.root, { to }), to)
      const pick = (n: string) => {
        const item = items[Number(n) - 1]
        if (!item || !/^\d+$/.test(n)) throw new UsageError(`there is no item ${n}; stagetwo todo lists them`)
        return item
      }
      for (const [key, done] of [['done', true], ['undo', false]] as const) {
        for (const n of list(v, key)) setDone(ctx.root, pick(n), done)
      }
      if (list(v, 'done').length || list(v, 'undo').length) items = todoItems(plan(ctx.root, { to }), to)
      if (v.explain !== undefined) {
        const item = pick(v.explain as string)
        const help = helpFor(item.source, to)
        return [{ target: to, item: { ...item, source: undefined }, help }, helpText(item, help, to)]
      }
      return [{ target: to, items: items.map(({ source, ...i }) => i) }, todoText(items, to)]
    },
  },
  overview: {
    help: "How much work each migration is and how far it is: per repository (and per job of a server, by folder) the pipelines, what to rewrite by hand (Groovy code, plugin steps), what to set up, and how much is done. For the project's platform (or --to); --html writes it as one page to open or send.",
    positional: { name: 'DIR', help: 'Project or repository folder (instead of --project-dir)' },
    options: {
      to: { type: 'string', help: "The platform (default: the project's)", value: 'TARGET' },
      repo: REPO,
      html: { type: 'string', help: 'Also write the overview as an HTML page to this file', value: 'FILE' },
    },
    async run(ctx, v, dir) {
      const root = where(ctx, dir)
      const to = v.to !== undefined ? target(v.to as string) : openProject(root).to
      if (!to) throw new UsageError('overview needs --to (or project.to in stagetwo.toml)')
      const o = overview(plan(root, { to, repos: list(v, 'repo') }), to)
      if (v.html === undefined) return [o, overviewText(o)]
      const file = path.resolve(v.html as string)
      try {
        fs.writeFileSync(file, overviewHtml(o))
      } catch (e) {
        throw ioError(`Could not write ${file}: ${(e as Error).message}`)
      }
      return [{ ...o, html: file }, `${overviewText(o)}\n\nWrote ${file}`]
    },
  },
  targets: {
    help: 'List the platforms StageTwo writes pipelines for.',
    async run() {
      const width = Math.max(...TARGETS.map((t) => t.id.length)) + 2
      const text = TARGETS.map((t) => `${t.id.padEnd(width)} ${t.name.padEnd(24)} ${t.writes}${t.ready ? '' : '   (coming)'}`).join('\n')
      return [TARGETS, text]
    },
  },
}

function target(id: string): TargetId {
  const t = targetById(id)
  if (!t) throw new UsageError(`--to must be one of ${TARGETS.map((x) => x.id).join(', ')}, not '${id}'`)
  return t.id
}

function reposText(p: Project): string[] {
  if (!p.repos.length) return ['  no repositories yet']
  const width = Math.max(...p.repos.map((r) => r.name.length)) + 2
  return p.repos.map((r) => `  ${r.name.padEnd(width)} ${r.path}${r.exists ? '' : '   (not found)'}`)
}

/** A pipeline as people see it: with its repository when the project has several. */
const label = (repo: string, file: string, several: boolean) => (several ? `${repo}: ${file}` : file)

const STATUS: Record<string, string> = { converted: 'converted', partial: 'partly converted', manual: 'by hand', unsupported: 'could not be read' }

function notesText(notes: (Note & { pipeline: string })[]): string[] {
  if (!notes.length) return []
  const line = (n: Note & { pipeline: string }) => `    ${n.pipeline}${n.line ? ` line ${n.line}` : ''}: ${n.what}`
  const file = notes.filter((n) => n.where === 'file')
  const server = notes.filter((n) => n.where === 'server')
  return [
    '',
    `To do by hand: ${notes.length}`,
    ...(file.length ? ['  In the written files', ...file.map(line)] : []),
    ...(server.length ? ['  On the new platform', ...server.map(line)] : []),
  ]
}

function planText(r: PlanResult): string {
  const several = r.repos.length > 1
  const missing = r.repos.filter((x) => x.problem).map((x) => `Skipped ${x.name}: ${x.problem}`)
  if (!r.pipelines.length) return [...missing, `No Jenkins or TeamCity pipelines found in ${several ? 'the repositories of ' : ''}${r.root}`].join('\n')
  const names = r.targets.map((t) => targetById(t)!.name)
  const shown = r.pipelines.map((p) => label(p.repo, p.path, several))
  const width = Math.max(...shown.map((s) => s.length)) + 2
  const cols = names.map((n) => Math.max(n.length, 16) + 2)
  const head = ['Pipeline'.padEnd(width), ...names.map((n, i) => n.padEnd(cols[i]))].join(' ').trimEnd()
  const rows = r.pipelines.map((p, k) => [shown[k].padEnd(width), ...r.targets.map((t, i) => STATUS[p.status[t]!].padEnd(cols[i]))].join(' ').trimEnd() + (p.problem ? `  ${p.problem}` : ''))
  // With one platform, its own notes too; with all of them, the ones that hold everywhere.
  const one = r.targets.length === 1 ? r.targets[0] : undefined
  const notes = r.pipelines.flatMap((p, k) => [...p.notes, ...(one ? (p.target_notes[one] ?? []) : [])].map((n) => ({ ...n, pipeline: shown[k] })))
  const hint = one ? [] : ['', 'Add --to <target> for what is left to set up on that platform.']
  return [...missing, head, ...rows, ...notesText(notes), ...hint].join('\n')
}

function convertText(r: ConvertResult): string {
  const n = r.written.length
  const several = new Set(r.written.map((w) => w.repo)).size > 1
  return [
    n ? `Wrote ${n} file${n === 1 ? '' : 's'}` : 'Nothing to write',
    ...r.written.map((w) => `  ${several ? `${w.repo}: ` : ''}${w.path}   (${w.file})`),
    ...r.skipped.map((s) => `Skipped ${s.repo}: ${s.path}: ${s.problem}`),
    ...notesText(r.notes.map((x) => ({ ...x, pipeline: label(x.repo, x.pipeline, several) }))),
  ].join('\n')
}

function fetchText(r: FetchResult): string {
  const n = r.saved.length
  const what = r.server === 'jenkins' ? `job${n === 1 ? '' : 's'} from Jenkins` : `build configuration${n === 1 ? '' : 's'} from TeamCity`
  return [
    `Saved ${n} ${what} in ${r.folder}${r.added ? ', and added it to the project' : ''}`,
    ...(r.elsewhere.length ? ['', 'These jobs take their Jenkinsfile from a repository: clone it and add it with stagetwo add-repo', ...r.elsewhere.map((e) => `  ${e.job}   ${e.url ?? '(no repository in the job)'}${e.script ? ` (${e.script})` : ''}`)] : []),
    ...(r.libraries.length ? ['', 'These shared libraries are set on folders: clone them and add them with stagetwo add-repo', ...r.libraries.map((l) => `  ${l.name}   ${l.url ?? '(no repository in the folder)'}${l.version ? ` (${l.version})` : ''}`)] : []),
    ...(r.unreadFolders.length ? ['', 'Could not read the settings of these folders, so their shared libraries are not listed: ' + r.unreadFolders.join(', ')] : []),
    ...(r.undefinedLibraries.length ? ['', `${r.unreadFolders.length ? 'Not found on the folders StageTwo could read' : 'Global libraries are not in the API'}: add their repositories with stagetwo add-repo (${r.undefinedLibraries.join(', ')})`] : []),
    ...(r.skipped.length ? ['', 'Not converted: StageTwo does not read these kinds of jobs', ...r.skipped.map((s) => `  ${s.job}   (${s.type})`)] : []),
    '',
    'Next: stagetwo plan',
  ].join('\n')
}

type TodoItem = { n: number; repo: string; pipeline: string; note: string; where: Note['where']; topic?: string; line?: number; done?: { by: string; on: string }; source: Note }

/** The notes for one platform, numbered in plan order, with what todo.toml says is done. */
function todoItems(r: PlanResult, to: TargetId): TodoItem[] {
  const items: TodoItem[] = []
  for (const p of r.pipelines) {
    for (const note of [...p.notes, ...(p.target_notes[to] ?? [])]) {
      const d = r.done.find((x) => x.repo === p.repo && x.pipeline === p.path && x.note === note.what)
      items.push({ n: items.length + 1, repo: p.repo, pipeline: p.path, note: note.what, where: note.where, ...(note.topic ? { topic: note.topic } : {}), ...(note.line ? { line: note.line } : {}), ...(d ? { done: { by: d.by, on: d.on } } : {}), source: note })
    }
  }
  return items
}

function todoText(items: TodoItem[], to: TargetId): string {
  const left = items.filter((i) => !i.done).length
  const several = new Set(items.map((i) => i.repo)).size > 1
  return [
    `To do by hand for ${targetById(to)!.name}: ${left} of ${items.length} left`,
    ...items.map((i) => `  [${i.done ? 'x' : ' '}] ${String(i.n).padStart(2)}  ${label(i.repo, i.pipeline, several)}${i.line ? ` line ${i.line}` : ''}: ${i.note}${i.done ? `   (${i.done.by}, ${i.done.on})` : ''}`),
    ...(left ? ['', 'How to do one: stagetwo todo --explain N'] : []),
  ].join('\n')
}

/** One item and how to do it: what it means on the platform, the steps, a snippet, a command, a link. */
function overviewText(o: Overview): string {
  const rows: string[][] = [['Repository', 'Pipelines', 'Rewrite by hand', 'Set up', 'Done']]
  const counts = (x: Counts) => [rewriteText(x), String(x.setup), `${x.done} of ${x.total}`]
  const row = (r: OverviewRow, indent: string) => rows.push([indent + r.label, r.status ? STATUS[r.status] : pipelinesText(r), ...counts(r.counts)])
  const group = (g: OverviewGroup, indent: string, folder: boolean) => {
    rows.push([`${indent}${g.label}${folder ? '/' : ''}`, String(g.counts.pipelines), ...counts(g.counts)])
    for (const r of g.rows) row(r, indent + '  ')
    for (const x of g.groups) group(x, indent + '  ', true)
  }
  for (const x of o.items) isGroup(x) ? group(x, '', false) : row(x, '')
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)))
  return [
    `Overview for ${targetById(o.target)!.name}: ${totalsText(o)}`,
    '',
    ...rows.map((r) => r.map((cell, i) => (i < r.length - 1 ? cell.padEnd(widths[i]) : cell)).join('   ').trimEnd()),
  ].join('\n')
}

function helpText(item: TodoItem, help: Help, to: TargetId): string {
  const indent = (text: string) => text.split('\n').map((l) => `    ${l}`).join('\n')
  return [
    `${item.n}. ${item.note}`,
    `   ${item.pipeline}${item.line ? ` line ${item.line}` : ''}`,
    '',
    `${help.title}, on ${targetById(to)!.name}`,
    `  ${help.text}`,
    ...(help.steps?.length ? ['', ...help.steps.map((s, i) => `  ${i + 1}. ${s}`)] : []),
    ...(help.snippet ? ['', `  ${help.snippet.label}:`, indent(help.snippet.code)] : []),
    ...(help.command ? ['', '  Command:', indent(help.command)] : []),
    ...(help.docs ? ['', `  ${help.docs.label}: ${help.docs.url}`] : []),
    '',
    `When it is done: stagetwo todo --done ${item.n}`,
  ].join('\n')
}

class UsageError extends Error {}

function commandNamed(name: string): [string, Command] | undefined {
  if (COMMANDS[name]) return [name, COMMANDS[name]]
  return Object.entries(COMMANDS).find(([, c]) => c.aliases?.includes(name))
}

function optionLines(opts: Record<string, OptionSpec>): string[] {
  return Object.entries(opts).map(([name, o]) => {
    const head = `${o.short ? `-${o.short}, ` : '    '}--${name}${o.type === 'string' ? ` <${o.value ?? name.toUpperCase()}>` : ''}`
    return `  ${head.padEnd(34)} ${o.help}${o.default !== undefined ? ` [default: ${o.default}]` : ''}`
  })
}

// The logo: a pipeline on a crane hook.
const CRANE = [
  '       |',
  '      [=]',
  '      /J\\',
  '  [ ]-[ ]-[ ]    StageTwo',
  '',
].join('\n')

function help(name?: string): string {
  if (name && COMMANDS[name]) {
    const c = COMMANDS[name]
    return [
      c.help,
      '',
      `Usage: stagetwo ${name} [OPTIONS]${c.positional ? ` [${c.positional.name}]` : ''}`,
      ...(c.positional ? ['', 'Arguments:', `  [${c.positional.name}]  ${c.positional.help}`] : []),
      '',
      'Options:',
      ...optionLines({ ...GLOBAL, ...c.options }),
    ].join('\n')
  }
  return [
    CRANE,
    'Move your pipelines from Jenkins and TeamCity to GitHub Actions, Azure DevOps or GitLab.',
    '',
    'Usage: stagetwo [OPTIONS] <COMMAND>',
    '',
    'Commands:',
    ...Object.entries(COMMANDS).map(([n, c]) => `  ${n.padEnd(22)} ${c.help.split('. ')[0]}`),
    '',
    'Options:',
    ...optionLines(GLOBAL),
  ].join('\n')
}

/** The command's name: the first argument that is neither an option nor an option's value. */
function findCommand(args: string[], options: Record<string, OptionSpec>): string | undefined {
  const takesValue = new Set(Object.entries(options).filter(([, o]) => o.type === 'string').flatMap(([n, o]) => [`--${n}`, ...(o.short ? [`-${o.short}`] : [])]))
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') return args[i + 1]
    if (!a.startsWith('-')) return a
    if (takesValue.has(a)) i++
  }
  return undefined
}

async function main(args: string[]): Promise<number> {
  let json = args.includes('json') // good enough to format a usage error before parsing
  try {
    const name = findCommand(args, GLOBAL)
    const found = name ? commandNamed(name) : undefined
    if (name && !found) throw new UsageError(`unknown command '${name}'; run stagetwo --help`)
    const spec = { ...GLOBAL, ...found?.[1].options } as ParseArgsConfig['options']
    const { values, positionals } = parseArgs({ args, options: spec, allowPositionals: true, strict: true })
    const v = values as Values
    json = v['output-type'] === 'json'
    if (v.version === true) {
      process.stdout.write(`stagetwo ${VERSION}\n`)
      return 0
    }
    if (v.help || !found) {
      process.stdout.write(`${help(found?.[0])}\n`)
      return found || v.help ? 0 : 2
    }
    const outputType = v['output-type']
    if (outputType !== 'text' && outputType !== 'json') throw new UsageError(`--output-type must be text or json, not '${outputType}'`)
    const [, command] = found
    const extra = positionals.slice(1)
    if (extra.length > (command.positional ? 1 : 0)) throw new UsageError(`unexpected argument '${extra.at(-1)}'`)
    const ctx: Ctx = { root: path.resolve(v['project-dir'] as string), json }
    const [result, text] = await command.run(ctx, v, extra[0])
    if (json) process.stdout.write(`${JSON.stringify({ ok: true, result })}\n`)
    else if (text) process.stdout.write(`${text}\n`)
    return 0
  } catch (e) {
    // Usage mistakes: exit 2, like any command line.
    if (e instanceof UsageError || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
      process.stderr.write(`error: ${(e as Error).message}\n`)
      return 2
    }
    const err: StageTwoError = asStageTwoError(e)
    if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: err.report() })}\n`)
    else process.stderr.write(`error: ${err.message}\n`)
    return err.exitCode
  }
}

void main(process.argv.slice(2)).then((code) => {
  process.exitCode = code
})
