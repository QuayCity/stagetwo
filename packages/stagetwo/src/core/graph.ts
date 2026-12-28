// The project as a picture: its pipelines, the jobs inside each, and which pipeline runs after or
// takes files from which. Both read the links plan found. The CLI writes it as Mermaid, which
// GitHub, Azure DevOps and GitLab draw in any markdown; the desktop app draws the same edges itself.

import type { PlanPipeline, PlanResult } from './convert.ts'
import type { TargetId } from './targets.ts'

/** from and to: a pipeline of the project (keyOf), or the bare name of one outside it */
export type Edge = { from: string; to: string; kind: 'after' | 'download' }
export type Graph = { edges: Edge[]; outside: string[] }

export const keyOf = (p: Pick<PlanPipeline, 'repo' | 'path'>) => `${p.repo}|${p.path}`

/** The links of every pipeline, each to the pipeline it names: of the same repository first. */
export function graph(r: PlanResult): Graph {
  const edges: Edge[] = []
  const outside = new Set<string>()
  for (const p of r.pipelines) {
    for (const l of p.links) {
      const q = r.pipelines.find((x) => x.repo === p.repo && x.name === l.pipeline) ?? r.pipelines.find((x) => x.name === l.pipeline)
      if (!q) outside.add(l.pipeline)
      edges.push({ from: q ? keyOf(q) : l.pipeline, to: keyOf(p), kind: l.kind })
    }
  }
  return { edges, outside: [...outside] }
}

/** Colour by status for one platform: the outline only, so it reads on light and dark pages. */
const CLASSES: Record<string, string> = {
  converted: 'stroke:#17734a,stroke-width:2px',
  partial: 'stroke:#8f5300,stroke-width:2px',
  manual: 'stroke:#b42d25,stroke-width:2px',
  unsupported: 'stroke:#7d8c98,stroke-dasharray:4 3',
  outside: 'stroke:#7d8c98,stroke-dasharray:4 3,color:#4f5f6c',
}

const quote = (s: string) => `"${s.replace(/"/g, '#quot;')}"`

/**
 * A Mermaid flowchart; with `to`, each pipeline outlined by how far it converts for that platform.
 * `some`: the plan holds some of the project's pipelines only, so one they link to may be in it.
 */
export function mermaid(r: PlanResult, to?: TargetId, some = false): string {
  const several = new Set(r.pipelines.map((p) => p.repo)).size > 1
  const id = new Map<string, string>(r.pipelines.map((p, i) => [keyOf(p), `p${i + 1}`]))
  const { edges, outside } = graph(r)
  outside.forEach((name, i) => id.set(name, `x${i + 1}`))
  const lines = ['flowchart LR']
  r.pipelines.forEach((p) => {
    const me = id.get(keyOf(p))!
    const label = quote(several ? `${p.repo}: ${p.path}` : p.path)
    // One job is the pipeline itself; several are drawn inside it, with what each waits for.
    if (p.jobs.length < 2) return lines.push(`  ${me}[${label}]`)
    // Job ids are slugs ('migrate-database'): numbered here, as Mermaid ids.
    const job = (jobId: string) => `${me}_${p.jobs.findIndex((j) => j.id === jobId) + 1}`
    lines.push(`  subgraph ${me}[${label}]`)
    for (const j of p.jobs) lines.push(`    ${job(j.id)}[${quote(j.name)}]`)
    for (const j of p.jobs) for (const n of j.needs) lines.push(`    ${job(n)} --> ${job(j.id)}`)
    lines.push('  end')
  })
  for (const name of outside) lines.push(`  ${id.get(name)}([${quote(`${name} (${some ? 'not shown' : 'not in the project'})`)}])`)
  for (const e of edges) lines.push(`  ${id.get(e.from)} ${e.kind === 'after' ? '-->' : '-. files .->'} ${id.get(e.to)}`)
  const classes = Object.keys(CLASSES)
    .map((c) => [c, c === 'outside' ? outside.map((n) => id.get(n)) : to ? r.pipelines.filter((p) => p.status[to] === c).map((p) => id.get(keyOf(p))) : []] as const)
    .filter(([, ids]) => ids.length)
  for (const [c] of classes) lines.push(`  classDef ${c} ${CLASSES[c]}`)
  for (const [c, ids] of classes) lines.push(`  class ${ids.join(',')} ${c}`)
  return lines.join('\n')
}
