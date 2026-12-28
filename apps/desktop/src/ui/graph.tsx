// The pipelines as a diagram: one column per step of the chain, a card per pipeline with its jobs,
// and arrows for which pipeline runs after or takes files from which (core/graph.ts, as the CLI).
// The cards are laid out by CSS; the arrows are drawn over them once their places are known.

import { ChevronRight } from 'lucide-react'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { graph, keyOf, type Edge } from '../../../../packages/stagetwo/src/core/graph.ts'
import type { PlanPipeline, PlanResult, TargetId } from '../api'
import { cx } from './controls'
import { ConversionPill } from './display'

/** How far down the chain each item sits: the longest way to it from one nothing comes before. */
function depths(keys: string[], before: (k: string) => string[]): Map<string, number> {
  const d = new Map(keys.map((k) => [k, 0]))
  // ponytail: one pass per item (a cycle stops there), plenty for the pipelines of one project
  for (let pass = 0; pass < keys.length; pass++) {
    for (const k of keys) d.set(k, Math.max(0, ...before(k).map((b) => (d.get(b) ?? 0) + 1)))
  }
  return d
}

function columns<T>(items: T[], key: (t: T) => string, depth: Map<string, number>): T[][] {
  const cols: T[][] = []
  for (const t of items) (cols[depth.get(key(t))!] ??= []).push(t)
  return cols.filter(Boolean)
}

type Line = { d: string; kind: Edge['kind'] }

export function PipelineGraph({ plan, target, showRepo, onOpen }: {
  plan: PlanResult; target: TargetId; showRepo: boolean; onOpen: (repo: string, path: string) => void
}) {
  const { edges, outside } = graph(plan)
  const keys = [...outside, ...plan.pipelines.map(keyOf)]
  // Pipelines with no arrow in or out go in a grid of their own, not down one long first column.
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]))
  const chain = keys.filter((k) => linked.has(k))
  const alone = keys.filter((k) => !linked.has(k))
  const cols = columns(chain, (k) => k, depths(chain, (k) => edges.filter((e) => e.to === k).map((e) => e.from)))
  const byKey = new Map(plan.pipelines.map((p) => [keyOf(p), p]))
  const node = (k: string) => {
    const p = byKey.get(k)
    const into = edges.filter((e) => e.to === k).map((e) => `${e.kind === 'after' ? 'runs after' : 'takes files from'} ${byKey.get(e.from)?.path ?? e.from}`)
    return <li key={k} data-node={k}>{p ? <PipelineCard p={p} target={target} showRepo={showRepo} into={into} onOpen={onOpen} /> : <Outside name={k} />}</li>
  }

  const box = useRef<HTMLDivElement>(null)
  const [lines, setLines] = useState<Line[]>([])
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const { edges } = graph(plan)
    const draw = () => {
      const at = el.getBoundingClientRect()
      const rect = (k: string) => el.querySelector(`[data-node="${CSS.escape(k)}"]`)?.getBoundingClientRect()
      setLines(edges.flatMap((e) => {
        const a = rect(e.from), b = rect(e.to)
        if (!a || !b) return []
        const x1 = a.right - at.left, y1 = a.top + a.height / 2 - at.top
        const x2 = b.left - at.left - 2, y2 = b.top + b.height / 2 - at.top
        const mid = (x1 + x2) / 2
        return [{ d: `M${x1},${y1} C${mid},${y1} ${mid},${y2} ${x2},${y2}`, kind: e.kind }]
      }))
    }
    draw()
    const watch = new ResizeObserver(draw)
    watch.observe(el)
    return () => watch.disconnect()
  }, [plan])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-6 overflow-auto rounded-md border border-border bg-surface-sunken p-6">
        {chain.length > 0 && <div ref={box} className="relative flex w-max items-center gap-16">
          <svg aria-hidden className="pointer-events-none absolute inset-0 size-full overflow-visible text-muted">
            <defs>
              <marker id="graph-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="8" markerHeight="8" orient="auto">
                <path d="M0,0 L8,4 L0,8 z" fill="currentColor" />
              </marker>
            </defs>
            {lines.map((l, i) => (
              <path key={i} d={l.d} fill="none" stroke="currentColor" strokeWidth={1.5} strokeDasharray={l.kind === 'download' ? '5 4' : undefined} markerEnd="url(#graph-arrow)" />
            ))}
          </svg>
          {cols.map((col, i) => (
            <ol key={i} aria-label={i === 0 ? 'Pipelines that start the chain' : `Step ${i + 1} of the chain`} className="relative flex flex-col gap-4">
              {col.map(node)}
            </ol>
          ))}
        </div>}
        {alone.length > 0 && (
          <section className="flex flex-col gap-2">
            {chain.length > 0 && <h2 className="text-sm font-medium text-muted">Not linked to other pipelines</h2>}
            <ul aria-label="Pipelines not linked to others" className="flex flex-wrap gap-4">{alone.map(node)}</ul>
          </section>
        )}
      </div>
      <p className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted">
        <Key dashed={false}>runs after (when that one succeeds)</Key>
        <Key dashed>takes files from</Key>
        <span>Inside a card: the jobs, each after the ones it waits for.</span>
      </p>
    </div>
  )
}

function PipelineCard({ p, target, showRepo, into, onOpen }: {
  p: PlanPipeline; target: TargetId; showRepo: boolean; into: string[]; onOpen: (repo: string, path: string) => void
}) {
  const state = p.status[target]
  const stages = columns(p.jobs, (j) => j.id, depths(p.jobs.map((j) => j.id), (id) => p.jobs.find((j) => j.id === id)!.needs))
  return (
    <button disabled={!!p.problem} onClick={() => onOpen(p.repo, p.path)} title={p.problem}
      className={cx('flex w-72 flex-col gap-2 rounded-md border border-border bg-surface p-3 text-left shadow-sm', 'enabled:hover:border-border-input disabled:cursor-not-allowed disabled:opacity-70')}>
      <span className="flex items-start gap-2">
        <span className="min-w-0 flex-1">
          {showRepo && <span className="block text-xs text-muted">{p.repo}</span>}
          <span className="block font-mono text-sm">{breakable(p.path)}</span>
        </span>
        {state && <ConversionPill state={state} />}
      </span>
      {p.jobs.length > 1 && (
        <span className="flex flex-wrap items-center gap-1" aria-label="Jobs">
          {stages.map((s, i) => (
            <span key={i} className="flex items-center gap-1">
              {i > 0 && <ChevronRight aria-hidden className="size-3.5 text-muted" />}
              <span className="flex flex-col gap-1">
                {s.map((j) => <span key={j.id} className="rounded-sm bg-surface-sunken px-1.5 text-xs leading-5">{j.name}</span>)}
              </span>
            </span>
          ))}
        </span>
      )}
      {into.length > 0 && <span className="sr-only">{into.join('; ')}</span>}
    </button>
  )
}

/** A path that wraps after its slashes, not in the middle of a name. */
const breakable = (path: string) => path.split('/').map((part, i) => <Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</Fragment>)

/** A pipeline another one names that is not in the project. */
function Outside({ name }: { name: string }) {
  return (
    <span className="flex w-56 flex-col rounded-md border border-dashed border-border-input p-3 text-sm">
      <span className="font-mono">{breakable(name)}</span>
      <span className="text-xs text-muted">Not in the project</span>
    </span>
  )
}

function Key({ dashed, children }: { dashed: boolean; children: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <svg aria-hidden width="28" height="8" className="text-muted"><line x1="0" y1="4" x2="28" y2="4" stroke="currentColor" strokeWidth="1.5" strokeDasharray={dashed ? '5 4' : undefined} /></svg>
      {children}
    </span>
  )
}
