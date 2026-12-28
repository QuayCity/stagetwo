// S21 Pipelines: every pipeline in the repository, with how far it converts for each platform; as a
// table, or as a diagram of how they hang together.

import { Database, FolderSearch, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import type { PlanPipeline, PlanResult, Target, TargetId } from '../api'
import { Button, cx } from '../ui/controls'
import { DataTable, type Column } from '../ui/data'
import { Badge, ConversionPill, EmptyState, InlineAlert } from '../ui/display'
import { PipelineGraph } from '../ui/graph'
import { notesFor, SourceBadge } from '../ui/pipeline'

export function Pipelines({ plan, error, targets, target, showRepo, onOpen, onReload, onRepos }: {
  plan: PlanResult | null; error?: string; targets: Target[]; target: TargetId; showRepo: boolean
  onOpen: (repo: string, path: string) => void; onReload: () => void; onRepos: () => void
}) {
  const columns: Column<PlanPipeline>[] = [
    ...(showRepo ? [{ header: 'Repository', cell: (p: PlanPipeline) => <span className="font-medium whitespace-nowrap">{p.repo}</span> }] : []),
    { header: 'Pipeline', cell: (p) => <span className="font-mono text-sm whitespace-nowrap">{p.path}</span> },
    { header: 'Source', cell: (p) => <SourceBadge source={p.source} format={p.format} />, className: 'whitespace-nowrap' },
    { header: 'Stages or builds', cell: (p) => <span title={p.units.join(', ')}>{p.units.length} {p.unit}{p.units.length === 1 ? '' : 's'}</span>, className: 'whitespace-nowrap' },
    { header: 'Database', cell: (p) => <DatabaseSteps tools={p.database} />, className: 'whitespace-nowrap' },
    ...targets.map((t): Column<PlanPipeline> => ({
      header: t.name,
      className: 'whitespace-nowrap',
      cell: (p) => {
        const s = p.status[t.id]
        if (!t.ready) return <span className="text-xs text-muted">Later</span>
        const open = notesFor(p, t.id).notes.filter((n) => n.where === 'file').length
        return s ? <ConversionPill state={s} detail={p.problem ?? (open ? `${open} thing${open === 1 ? '' : 's'} to fix in the written file` : undefined)} /> : null
      },
    })),
  ]
  const [diagram, setDiagram] = useState(false)
  const counts = plan && {
    all: plan.pipelines.length,
    ready: plan.pipelines.filter((p) => !p.problem).length,
  }
  return (
    <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      <header className="flex items-center gap-3">
        <div className="flex-1">
          <h1 className="text-xl">Pipelines</h1>
          {counts && <p className="text-sm text-muted">{counts.all} found, {counts.ready} can be converted now. Open one to see it next to its converted file.</p>}
        </div>
        <div role="group" aria-label="Show as" className="inline-flex h-8 rounded-md border border-border bg-surface p-0.5">
          {(['Table', 'Diagram'] as const).map((v) => {
            const on = (v === 'Diagram') === diagram
            return <button key={v} aria-pressed={on} onClick={() => setDiagram(v === 'Diagram')} className={cx('rounded-sm px-3 text-sm', on ? 'bg-accent-subtle font-medium text-accent' : 'text-muted hover:text-fg')}>{v}</button>
          })}
        </div>
        <Button icon={RefreshCw} onClick={onReload} loading={!plan && !error}>Read again</Button>
      </header>
      {error && <InlineAlert tone="danger" title="The repository could not be read" action={<Button size="sm" onClick={onReload}>Try again</Button>}>{error}</InlineAlert>}
      {!error && diagram && plan?.pipelines.length ? (
        <PipelineGraph plan={plan} target={target} showRepo={showRepo} onOpen={onOpen} />
      ) : !error && (
        <div className="overflow-x-auto rounded-md border border-border bg-surface">
          <DataTable caption="Pipelines in this project" columns={columns} rows={plan?.pipelines ?? []} rowKey={(p) => `${p.repo}|${p.path}`} loading={!plan}
            onSelect={(p) => !p.problem && onOpen(p.repo, p.path)}
            empty={<EmptyState icon={FolderSearch} text="No Jenkinsfiles or TeamCity settings in the repositories of this project." action={<Button onClick={onRepos}>Go to Repositories</Button>} />} />
        </div>
      )}
      {plan?.pipelines.some((p) => p.problem) && (
        <p className="text-sm text-muted">Pipelines that could not be read are listed with the reason; the others can be opened.</p>
      )}
    </main>
  )
}

/** The database tools a pipeline deploys with. */
function DatabaseSteps({ tools }: { tools: string[] }) {
  if (!tools.length) return <span className="text-xs text-muted">None</span>
  return <span className="inline-flex items-center gap-1"><Database aria-hidden className="size-3.5 text-muted" />{tools.map((t) => <Badge key={t}>{t}</Badge>)}</span>
}
