// The overview: how much work each migration is and how far along it is, from what plan already
// says. Per repository; a copy of a Jenkins or TeamCity server per job, grouped by folder or project.
// The CLI, its HTML page and the app all count with this, so they cannot disagree.

import type { PlanPipeline, PlanResult } from './convert.ts'
import { effort, type Status } from './model.ts'
import { targetById, type TargetId } from './targets.ts'

export type Counts = { pipelines: number; groovy: number; plugin: number; setup: number; done: number; total: number }
/** A repository, or a job of a server copy. `unreadable`: a repository's pipelines that could not be read. */
export type OverviewRow = { label: string; repo: string; pipeline?: string; status?: Status | 'unsupported'; unreadable?: number; counts: Counts }
/** A server copy, a Jenkins folder or a TeamCity project. */
export type OverviewGroup = { label: string; repo: string; counts: Counts; rows: OverviewRow[]; groups: OverviewGroup[] }
export type Overview = { project: string; target: TargetId; date: string; repos: number; counts: Counts; items: (OverviewRow | OverviewGroup)[] }

export const isGroup = (x: OverviewRow | OverviewGroup): x is OverviewGroup => 'rows' in x

const zero = (): Counts => ({ pipelines: 0, groovy: 0, plugin: 0, setup: 0, done: 0, total: 0 })

function add(a: Counts, b: Counts): Counts {
  for (const k of Object.keys(a) as (keyof Counts)[]) a[k] += b[k]
  return a
}

function count(p: PlanPipeline, r: PlanResult, to: TargetId): Counts {
  const c = { ...zero(), pipelines: 1 }
  for (const n of [...p.notes, ...(p.target_notes[to] ?? [])]) {
    c[effort(n)]++
    c.total++
    if (r.done.some((d) => d.repo === p.repo && d.pipeline === p.path && d.note === n.what)) c.done++
  }
  return c
}

// The same shapes as fetch saves (not jenkins-job.ts's isJobConfig: that pulls in node:fs, and the app's window loads this file).
const JENKINS_JOB = /^(jobs\/[^/]+\/)+config\.xml$/
const TEAMCITY_JOB = /^\.teamcity\/([^/]+)\/buildTypes\/([^/]+)\.xml$/

/** The folders a job sits in and its own name, when the path is a job of a server copy. */
function jobPlace(p: PlanPipeline): { folders: string[]; name: string } | undefined {
  if (JENKINS_JOB.test(p.path)) {
    // jobs/<a>/jobs/<b>/jobs/<job>/config.xml
    const names = p.path.split('/').filter((_, i) => i % 2 === 1)
    return { folders: names.slice(0, -1), name: names.at(-1)! }
  }
  const tc = TEAMCITY_JOB.exec(p.path)
  return tc ? { folders: [tc[1]], name: p.name ?? tc[2] } : undefined
}

const byLabel = <T extends { label: string }>(a: T, b: T) => a.label.localeCompare(b.label)

function sort(g: OverviewGroup): OverviewGroup {
  g.rows.sort(byLabel)
  g.groups.sort(byLabel).forEach(sort)
  return g
}

export function overview(r: PlanResult, to: TargetId, date = new Date().toISOString().slice(0, 10)): Overview {
  const items: (OverviewRow | OverviewGroup)[] = []
  const total = zero()
  for (const repo of r.repos) {
    const ps = r.pipelines.filter((p) => p.repo === repo.name)
    const places = ps.map(jobPlace)
    if (ps.length && places.every(Boolean)) {
      const root: OverviewGroup = { label: repo.name, repo: repo.name, counts: zero(), rows: [], groups: [] }
      ps.forEach((p, i) => {
        const { folders, name } = places[i]!
        const c = count(p, r, to)
        let g = root
        add(g.counts, c)
        for (const f of folders) {
          let next = g.groups.find((x) => x.label === f)
          if (!next) g.groups.push((next = { label: f, repo: repo.name, counts: zero(), rows: [], groups: [] }))
          g = next
          add(g.counts, c)
        }
        g.rows.push({ label: name, repo: repo.name, pipeline: p.path, ...(p.status[to] ? { status: p.status[to] } : {}), counts: c })
      })
      items.push(sort(root))
      add(total, root.counts)
    } else {
      const c = ps.map((p) => count(p, r, to)).reduce(add, zero())
      const unreadable = ps.filter((p) => p.status[to] === 'unsupported').length
      items.push({ label: repo.name, repo: repo.name, ...(unreadable ? { unreadable } : {}), counts: c })
      add(total, c)
    }
  }
  return { project: r.project.name, target: to, date, repos: r.repos.length, counts: total, items }
}

/* ---------- the HTML page ---------- */

const STATUS: Record<string, string> = { converted: 'converted', partial: 'partly converted', manual: 'by hand', unsupported: 'could not be read' }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** "9 (6 Groovy, 3 plugin)", or "0". */
export const rewriteText = (c: Counts) => (c.groovy + c.plugin ? `${c.groovy + c.plugin} (${c.groovy} Groovy, ${c.plugin} plugin)` : '0')
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`
/** "3 repositories, 8 pipelines, 61 to-dos, 14 done" */
export const totalsText = (o: Overview) => [many(o.repos, 'repository', 'repositories'), many(o.counts.pipelines, 'pipeline', 'pipelines'), many(o.counts.total, 'to-do', 'to-dos'), `${o.counts.done} done`].join(', ')
/** A repository's Pipelines cell: "4", or "4, 1 could not be read". */
export const pipelinesText = (r: OverviewRow) => (r.unreadable ? `${r.counts.pipelines}, ${r.unreadable} could not be read` : String(r.counts.pipelines))
export const donePercent = (c: Counts) => (c.total ? Math.round((c.done / c.total) * 100) : 0)

const CSS = `
:root { --bg: #fff; --fg: #1a1d21; --muted: #5d6670; --line: #dde1e6; --bar: #e6e9ed; --done: #2f855a; }
@media (prefers-color-scheme: dark) { :root { --bg: #15181c; --fg: #e8eaed; --muted: #9aa3ad; --line: #2c3238; --bar: #2c3238; --done: #48bb78; } }
* { box-sizing: border-box; }
body { margin: 0; padding: 24px 16px; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, sans-serif; }
main { max-width: 960px; margin: 0 auto; }
h1 { font-size: 20px; margin: 0 0 4px; }
p { color: var(--muted); margin: 0 0 16px; }
.scroll { overflow-x: auto; }
table { width: 100%; min-width: 560px; border-collapse: collapse; table-layout: fixed; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; overflow-wrap: anywhere; }
th { color: var(--muted); font-weight: 500; }
col.name { width: 34%; }
details { border-bottom: 1px solid var(--line); }
details details { margin-left: 16px; border-bottom: 0; }
summary { cursor: pointer; padding: 6px 8px; font-weight: 600; }
summary span { color: var(--muted); font-weight: 400; }
.bar { height: 6px; background: var(--bar); border-radius: 3px; margin-top: 4px; }
.bar div { height: 6px; background: var(--done); border-radius: 3px; }
.muted { color: var(--muted); }
`

const COLS = '<colgroup><col class="name"><col><col><col><col></colgroup>'

function cells(c: Counts, first: string): string {
  return `<td>${first}</td><td>${esc(rewriteText(c))}</td><td>${c.setup}</td><td>${c.done} of ${c.total}<div class="bar"><div style="width:${donePercent(c)}%"></div></div></td>`
}

function rowHtml(r: OverviewRow): string {
  const first = r.status ? `<span class="muted">${STATUS[r.status]}</span>` : esc(pipelinesText(r))
  return `<tr><td>${esc(r.label)}</td>${cells(r.counts, first)}</tr>`
}

function groupHtml(g: OverviewGroup, folder: boolean): string {
  const c = g.counts
  const rows = g.rows.length ? `<table>${COLS}<tbody>${g.rows.map(rowHtml).join('')}</tbody></table>` : ''
  return `<details open><summary>${esc(g.label)}${folder ? '/' : ''} <span>${c.pipelines} pipelines, ${esc(rewriteText(c))} to rewrite, ${c.setup} to set up, ${c.done} of ${c.total} done</span></summary>${rows}${g.groups.map((x) => groupHtml(x, true)).join('')}</details>`
}

/** One page to open from disk or send: no scripts, nothing from the web. */
export function overviewHtml(o: Overview): string {
  const platform = targetById(o.target)?.name ?? o.target
  const repos = o.items.filter((x) => !isGroup(x)) as OverviewRow[]
  const groups = o.items.filter(isGroup)
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>Overview: ${esc(o.project)}</title><style>${CSS}</style></head><body><main>`,
    `<h1>${esc(o.project)}</h1>`,
    `<p>Overview for ${esc(platform)}, ${esc(o.date)}: ${totalsText(o)}</p>`,
    '<div class="scroll">',
    `<table>${COLS}<thead><tr><th>Repository / job</th><th>Pipelines</th><th>Rewrite by hand</th><th>Set up</th><th>Done</th></tr></thead><tbody>${repos.map(rowHtml).join('')}</tbody></table>`,
    ...groups.map((g) => groupHtml(g, false)),
    '</div></main></body></html>',
    '',
  ].join('\n')
}
