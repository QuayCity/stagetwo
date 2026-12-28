// S19 Overview: how much work each repository is and how far along it is, counted from the plan the
// same way as `stagetwo overview`. A server copy has a row per job, folded by folder. A row opens
// its to-dos; Export saves the same as one HTML page.

import { ChevronDown, ChevronRight, Download, LayoutDashboard } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { api, donePercent, isGroup, overview, overviewHtml, pipelinesText, rewriteText, totalsText, type Counts, type OverviewGroup, type OverviewRow, type PlanResult, type Target, type TargetId } from '../api'
import { Button, cx } from '../ui/controls'
import { ConversionPill, EmptyState, InlineAlert } from '../ui/display'
import { useToast } from '../ui/overlays'
import type { TodoFilter } from './Todo'

export function Overview({ plan, error, targets, target, onOpen, onReload }: {
  plan: PlanResult | null; error?: string; targets: Target[]; target: TargetId
  onOpen: (filter: TodoFilter) => void; onReload: () => void
}) {
  const toast = useToast()
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const o = plan && overview(plan, target)
  const platform = targets.find((t) => t.id === target)?.name ?? target
  const toggle = (id: string) => setClosed((s) => {
    const next = new Set(s)
    if (!next.delete(id)) next.add(id)
    return next
  })
  const exportPage = async () => {
    if (!o) return
    try {
      const where = await api.saveFile(`${o.project}-overview.html`, overviewHtml(o))
      if (where) toast({ tone: 'success', title: `Saved ${where}` })
    } catch (e) {
      toast({ tone: 'danger', title: (e as Error).message })
    }
  }

  const rows: ReactNode[] = []
  const row = (r: OverviewRow, depth: number) =>
    rows.push(
      <Line key={`r|${r.repo}|${r.pipeline ?? ''}`} depth={depth} counts={r.counts} onOpen={() => onOpen({ repo: r.repo, ...(r.pipeline ? { pipeline: r.pipeline } : {}) })}
        name={<span className={cx(depth === 0 && 'font-medium')}>{r.label}</span>}
        pipelines={r.status ? <ConversionPill state={r.status} /> : pipelinesText(r)} />,
    )
  const group = (g: OverviewGroup, depth: number, id: string) => {
    const open = !closed.has(id)
    rows.push(
      <Line key={`g|${id}`} depth={depth} counts={g.counts} pipelines={g.counts.pipelines} onOpen={depth ? undefined : () => onOpen({ repo: g.repo })}
        name={
          <button aria-expanded={open} onClick={(e) => { e.stopPropagation(); toggle(id) }} onKeyDown={(e) => e.stopPropagation()} className="inline-flex items-center gap-1 font-medium hover:text-accent">
            {open ? <ChevronDown aria-hidden className="size-3.5" /> : <ChevronRight aria-hidden className="size-3.5" />}
            {depth ? `${g.label}/` : g.label}
          </button>
        } />,
    )
    if (!open) return
    for (const r of g.rows) row(r, depth + 1)
    for (const x of g.groups) group(x, depth + 1, `${id}/${x.label}`)
  }
  for (const x of o?.items ?? []) {
    if (isGroup(x)) group(x, 0, x.repo)
    else row(x, 0)
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      <header className="flex items-center gap-3">
        <div className="flex-1">
          <h1 className="text-xl">Overview</h1>
          {o && <p className="text-sm text-muted">{totalsText(o)}. Open a row for its to-dos.</p>}
        </div>
        <Button icon={Download} onClick={exportPage} disabled={!o}>Export</Button>
      </header>
      {error && <InlineAlert tone="danger" title="The project could not be read" action={<Button size="sm" onClick={onReload}>Try again</Button>}>{error}</InlineAlert>}
      {!error && (
        <div className="overflow-x-auto rounded-md border border-border bg-surface">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">Overview for {platform}</caption>
            <thead className="sticky top-0 bg-surface-sunken">
              <tr>{['Repository', 'Pipelines', 'Rewrite by hand', 'Set up', 'Done'].map((h) => <th key={h} scope="col" className="h-8 px-3 text-left text-xs font-semibold whitespace-nowrap text-muted">{h}</th>)}</tr>
            </thead>
            <tbody>
              {!o ? <tr><td colSpan={5} className="h-8 px-3"><div className="h-3 animate-pulse rounded-sm bg-surface-sunken" /></td></tr>
                : rows.length ? rows
                : <tr><td colSpan={5}><EmptyState icon={LayoutDashboard} text="No repositories in this project yet." /></td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </main>
  )
}

/** One row: a repository (a server copy too) or a job opens its to-dos; a folder only folds. */
function Line({ depth, name, pipelines, counts, onOpen }: { depth: number; name: ReactNode; pipelines: ReactNode; counts: Counts; onOpen?: () => void }) {
  return (
    <tr tabIndex={onOpen ? 0 : undefined} onClick={onOpen} onKeyDown={onOpen && ((e) => e.key === 'Enter' && onOpen())}
      className={cx('h-8 border-b border-border', onOpen && 'cursor-default hover:bg-surface-sunken')}>
      <td className="px-3 whitespace-nowrap" style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>{name}</td>
      <td className="px-3 whitespace-nowrap">{pipelines}</td>
      <td className="px-3 whitespace-nowrap">{rewriteText(counts)}</td>
      <td className="px-3">{counts.setup}</td>
      <td className="px-3 whitespace-nowrap">
        {counts.done} of {counts.total}
        <div aria-hidden className="mt-1 h-1.5 w-24 rounded-pill bg-surface-sunken"><div className="h-1.5 rounded-pill bg-success" style={{ width: `${donePercent(counts)}%` }} /></div>
      </td>
    </tr>
  )
}
