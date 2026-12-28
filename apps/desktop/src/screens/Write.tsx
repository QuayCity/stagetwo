// S24 Write: the files convert would write, which of them are there already, and writing them.

import { FileOutput, FilePlus2, FileWarning, GitCompare } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, ApiError, type Preview, type Target, type TargetId } from '../api'
import { Button, Checkbox } from '../ui/controls'
import { DataTable } from '../ui/data'
import { Badge, EmptyState, InlineAlert } from '../ui/display'
import { DiffView } from '../ui/diffview'
import { Dialog, useToast } from '../ui/overlays'
import { TargetPicker } from '../ui/pipeline'

type Row = Preview['outputs'][number]

export function Write({ root, targets, target, showRepo, onTarget, onWritten }: {
  root: string; targets: Target[]; target: TargetId; showRepo: boolean; onTarget: (t: TargetId) => void; onWritten: () => void
}) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string>()
  const [force, setForce] = useState(false)
  const [writing, setWriting] = useState(false)
  const [compare, setCompare] = useState<Row | null>(null)
  const toast = useToast()

  const load = () => {
    setPreview(null)
    setError(undefined)
    api.preview(root, target).then(setPreview, (e: ApiError) => setError(e.message))
  }
  useEffect(load, [root, target])

  const there = preview?.outputs.filter((o) => o.exists) ?? []
  const write = async () => {
    setWriting(true)
    try {
      const r = await api.convert(root, target, force)
      toast({ tone: 'success', title: `Wrote ${r.written.length} file${r.written.length === 1 ? '' : 's'}. Commit them when they look right.` })
      setForce(false)
      load()
      onWritten()
    } catch (e) {
      toast({ tone: 'danger', title: (e as Error).message })
    } finally {
      setWriting(false)
    }
  }
  const name = targets.find((t) => t.id === target)?.name ?? target
  return (
    <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex-1">
          <h1 className="text-xl">Write the pipelines</h1>
          <p className="text-sm text-muted">The files go into the repository, next to the old ones. Nothing is committed: look at them in your own tools first.</p>
        </div>
        <TargetPicker targets={targets} value={target} onChange={onTarget} />
      </header>
      {error && <InlineAlert tone="danger" title="Nothing can be written">{error}</InlineAlert>}
      {there.length > 0 && (
        <InlineAlert tone="warning" title={`${there.length} file${there.length === 1 ? ' is' : 's are'} there already`}>
          <Checkbox checked={force} onChange={setForce} label="Overwrite them with the converted version" />
        </InlineAlert>
      )}
      {!error && (
        <div className="overflow-x-auto rounded-md border border-border bg-surface">
          <DataTable<Row> caption={`Files for ${name}`} rows={preview?.outputs ?? []} rowKey={(o) => `${o.repo}|${o.path}`} loading={!preview}
            empty={<EmptyState icon={FileOutput} text="No pipeline here can be converted yet." />}
            columns={[
              ...(showRepo ? [{ header: 'Repository', cell: (o: Row) => <span className="font-medium whitespace-nowrap">{o.repo}</span> }] : []),
              { header: 'File', cell: (o) => <span className="font-mono text-sm whitespace-nowrap">{o.path}</span> },
              { header: 'From', cell: (o) => <span className="font-mono text-sm whitespace-nowrap text-muted">{o.pipelines.join(', ')}</span> },
              { header: 'State', className: 'w-56 whitespace-nowrap', cell: (o) => (o.exists
                ? <span className="inline-flex items-center gap-2 text-xs text-warning">
                    <FileWarning aria-hidden className="size-3.5" />There already
                    <Button size="sm" variant="ghost" icon={GitCompare} onClick={() => setCompare(o)} aria-label={`Compare ${o.path} with the converted version`}>Compare</Button>
                  </span>
                : <span className="inline-flex items-center gap-1 text-xs text-muted"><FilePlus2 aria-hidden className="size-3.5" />New</span>) },
            ]} />
        </div>
      )}
      {preview?.skipped.length ? <p className="text-sm text-muted">Not written: {preview.skipped.map((s) => <Badge key={s.path}>{s.path}</Badge>)} (they could not be read).</p> : null}
      <div>
        <Button variant="primary" icon={FileOutput} loading={writing} disabled={!preview?.outputs.length || (there.length > 0 && !force)} onClick={write}>
          Write {preview?.outputs.length ?? ''} file{preview?.outputs.length === 1 ? '' : 's'}
        </Button>
      </div>
      <Dialog open={compare !== null} onOpenChange={(o) => !o && setCompare(null)} size="lg" title={compare?.path ?? ''}
        description="What overwriting this file would change." footer={<Button onClick={() => setCompare(null)}>Close</Button>}>
        {compare && <DiffView before={compare.current} after={compare.text} beforeLabel="In the repository now" afterLabel="Converted" />}
      </Dialog>
    </main>
  )
}
