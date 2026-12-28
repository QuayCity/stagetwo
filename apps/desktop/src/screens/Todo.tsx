// S23 To do: everything left to do by hand, over all repositories. In a project, what is ticked off
// goes in todo.toml next to stagetwo.toml (with who and when), so the team shares it; a repository
// opened on its own keeps its ticks on this computer.

import { CheckCircle2 } from 'lucide-react'
import { useState } from 'react'
import { api, type Done, type PlanResult, type TargetId } from '../api'
import { Button } from '../ui/controls'
import { EmptyState, InlineAlert } from '../ui/display'
import { useToast } from '../ui/overlays'
import { listNotes, NoteList, notesFor, type ListedNote } from '../ui/pipeline'

const key = (root: string) => `stagetwo:done:${root}`

function loadLocal(root: string): Done[] {
  try {
    return JSON.parse(localStorage.getItem(key(root)) ?? '[]')
  } catch {
    return []
  }
}

/** Only the to-dos of one repository, or of one pipeline in it (from the Overview). */
export type TodoFilter = { repo: string; pipeline?: string }

export function Todo({ root, file, plan, target, showRepo, filter, onLine, onChanged, onClearFilter }: {
  root: string; file: boolean; plan: PlanResult | null; target: TargetId; showRepo: boolean; filter?: TodoFilter
  onLine: (repo: string, pipeline: string, line: number) => void; onChanged: () => void; onClearFilter: () => void
}) {
  const [local, setLocal] = useState(() => loadLocal(root))
  const toast = useToast()
  const done = file ? (plan?.done ?? []) : local
  const shown = (plan?.pipelines ?? []).filter((p) => !filter || (p.repo === filter.repo && (!filter.pipeline || p.path === filter.pipeline)))
  const notes = listNotes(shown.map((p) => notesFor(p, target)), done)
  const left = notes.filter((n) => !n.done).length
  const mark = async (n: ListedNote, on: boolean) => {
    const item = { repo: n.repo, pipeline: n.pipeline, note: n.what }
    if (file) {
      try {
        await api.setDone(root, item, on)
        onChanged()
      } catch (e) {
        toast({ tone: 'danger', title: (e as Error).message })
      }
      return
    }
    const next = local.filter((d) => !(d.repo === item.repo && d.pipeline === item.pipeline && d.note === item.note))
    if (on) next.push({ ...item, by: 'you', on: new Date().toISOString().slice(0, 10) })
    setLocal(next)
    try {
      localStorage.setItem(key(root), JSON.stringify(next))
    } catch {
      /* storage unavailable: kept until the app closes */
    }
  }
  return (
    <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      <header>
        <h1 className="text-xl">To do by hand</h1>
        {filter && (
          <p className="flex items-center gap-2 text-sm">
            <span>for {filter.pipeline ? `${filter.repo}: ${filter.pipeline}` : filter.repo}</span>
            <Button size="sm" onClick={onClearFilter}>Show all</Button>
          </p>
        )}
        {plan && <p className="text-sm text-muted">{left} of {notes.length} left. Fix the first group in the written files; set up the second on the new platform.</p>}
      </header>
      {!file && plan && notes.length > 0 && (
        <InlineAlert tone="info" title="Kept on this computer">In a project the list is kept in todo.toml, next to stagetwo.toml, so the whole team sees what is done.</InlineAlert>
      )}
      {!plan ? null : notes.length ? <NoteList notes={notes} target={target} onDone={mark} onLine={(n) => onLine(n.repo, n.pipeline, n.line!)} showRepo={showRepo} level={2} /> : <EmptyState icon={CheckCircle2} text="Nothing to do by hand." />}
    </main>
  )
}
