// S22 Pipeline: the source next to the file it converts to, with the parts that need a hand marked on
// both sides and linked: click a marker in the converted file to see the source line it came from.

import { ArrowLeft, CheckCircle2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError, type PlanPipeline, type Preview, type Target, type TargetId } from '../api'
import { Button } from '../ui/controls'
import { ConversionPill, EmptyState, InlineAlert } from '../ui/display'
import { CodePane, listNotes, NoteList, notesFor, SourceBadge, TargetPicker, type CodePaneHandle } from '../ui/pipeline'

export function Pipeline({ root, pipeline, showRepo, targets, target, line, onTarget, onBack }: {
  root: string; pipeline: PlanPipeline; showRepo: boolean; targets: Target[]; target: TargetId
  /** a source line to show first (from the To do list) */
  line?: number
  onTarget: (t: TargetId) => void; onBack: () => void
}) {
  const [source, setSource] = useState<string | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [error, setError] = useState<string>()
  const [current, setCurrent] = useState<number | undefined>(line)
  const sourcePane = useRef<CodePaneHandle>(null)

  useEffect(() => {
    let live = true
    setSource(null)
    setError(undefined)
    api.source(root, pipeline.repo, pipeline.path).then((s) => live && setSource(s), (e: ApiError) => live && setError(e.message))
    return () => void (live = false)
  }, [root, pipeline.repo, pipeline.path])
  useEffect(() => {
    let live = true
    setPreview(null)
    // All of them, as Write would: on GitLab the file a pipeline lands in depends on the others.
    api.preview(root, target).then((p) => live && setPreview(p), (e: ApiError) => live && setError(e.message))
    return () => void (live = false)
  }, [root, target])

  const output = preview?.outputs.find((o) => o.repo === pipeline.repo && o.path === pipeline.files[target])
  // Output lines of each marker (the comment block and its step), and the source line it points at.
  const markers = useMemo(() => {
    const map = new Map<number, number>()
    if (!output) return map
    const lines = output.text.split('\n')
    lines.forEach((l, i) => {
      const m = /# Not converted \(.* line (\d+)\)/.exec(l)
      if (!m) return
      for (let j = i; j < lines.length && (j === i || !/^\s*# Not converted/.test(lines[j])); j++) {
        map.set(j + 1, Number(m[1]))
        if (j > i && /^\s*run: /.test(lines[j])) break
      }
    })
    return map
  }, [output])
  const sourceMarked = useMemo(() => new Set(pipeline.notes.filter((n) => n.where === 'file' && n.line).map((n) => n.line!)), [pipeline.notes])
  const show = (line: number) => {
    setCurrent(line)
    sourcePane.current?.reveal(line)
  }
  const status = pipeline.status[target]
  const notes = listNotes([notesFor(pipeline, target)])

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      <header className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" icon={ArrowLeft} onClick={onBack}>Pipelines</Button>
        <h1 className="font-mono text-lg break-all">{showRepo ? `${pipeline.repo}: ` : ''}{pipeline.path}</h1>
        <SourceBadge source={pipeline.source} format={pipeline.format} />
        {status && <ConversionPill state={status} />}
        <span className="flex-1" />
        <TargetPicker targets={targets} value={target} onChange={onTarget} />
      </header>
      {error && <InlineAlert tone="danger" title="This pipeline could not be shown">{error}</InlineAlert>}
      <div className="flex min-h-[420px] flex-1 flex-col gap-3 min-[1100px]:flex-row">
        <CodePane ref={sourcePane} label={pipeline.path} text={source} marked={sourceMarked} current={current} />
        <CodePane label={output ? `${output.path} (not written yet)` : 'Converted'} text={output?.text ?? null}
          marked={new Set(markers.keys())} onMarker={(l) => show(markers.get(l)!)} />
      </div>
      <section aria-label="What to do by hand">
        <h2 className="mb-2 text-lg">To do by hand</h2>
        {notes.length
          ? <NoteList notes={notes} target={target} showPipeline={false} onLine={(n) => show(n.line!)} />
          : <EmptyState icon={CheckCircle2} text="Nothing to do by hand for this pipeline." />}
      </section>
    </main>
  )
}
