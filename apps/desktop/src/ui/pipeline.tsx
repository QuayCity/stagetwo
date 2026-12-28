// StageTwo's own components: the parts the LiftOff primitives do not cover (design/components.md).

import { Bell, ChevronRight, Copy, ExternalLink, FileWarning, GitBranch, KeyRound, Library, Puzzle, Server, ShieldQuestion, type LucideIcon } from 'lucide-react'
import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent } from 'react'
import { helpFor, helpTopic, type Done, type Help, type Note, type PlanPipeline, type Target, type TargetId } from '../api'
import { Checkbox, IconButton, cx } from './controls'
import { Badge } from './display'

const SOURCE: Record<string, string> = { jenkins: 'Jenkins', teamcity: 'TeamCity' }
const FORMAT: Record<string, string> = { declarative: 'declarative', scripted: 'scripted', freestyle: 'freestyle job', 'kotlin-dsl': 'Kotlin DSL', xml: 'XML', library: 'shared library', unknown: 'not recognised' }

/** The source platform and format, as text: no vendor logos or colours. */
export function SourceBadge({ source, format }: { source: string; format: string }) {
  return <Badge>{SOURCE[source] ?? source} · {FORMAT[format] ?? format}</Badge>
}

/** The platform to convert to, as a radio group that looks like a segmented control; arrow keys move. */
export function TargetPicker({ targets, value, onChange }: { targets: Target[]; value: TargetId; onChange: (t: TargetId) => void }) {
  const ready = targets.filter((t) => t.ready)
  const move = (e: KeyboardEvent) => {
    const i = ready.findIndex((t) => t.id === value)
    const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? i - 1 : null
    if (next === null) return
    e.preventDefault()
    const id = ready[(next + ready.length) % ready.length].id
    onChange(id)
    // Focus moves with the choice, as in any radio group.
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-target="${id}"]`)?.focus()
  }
  return (
    <div role="radiogroup" aria-label="Convert to" onKeyDown={move} className="inline-flex h-8 rounded-md border border-border bg-surface p-0.5">
      {targets.map((t) => {
        const on = t.id === value
        return (
          <button key={t.id} data-target={t.id} role="radio" aria-checked={on} disabled={!t.ready} tabIndex={on ? 0 : -1} onClick={() => onChange(t.id)}
            title={t.ready ? undefined : `${t.name} comes in a later version`}
            className={cx('rounded-sm px-3 text-sm whitespace-nowrap', on ? 'bg-accent-subtle font-medium text-accent' : 'text-muted hover:text-fg', 'disabled:cursor-not-allowed disabled:opacity-50')}>
            {t.name}
          </button>
        )
      })}
    </div>
  )
}

export type CodePaneHandle = { reveal(line: number): void }

/**
 * A read-only file with line numbers. `marked` lines get the marker colour; clicking one calls
 * onMarker. `reveal` scrolls a line into view and shows it as the current one.
 */
export const CodePane = forwardRef<CodePaneHandle, { label: string; text: string | null; marked?: Set<number>; onMarker?: (line: number) => void; current?: number }>(
  function CodePane({ label, text, marked, onMarker, current }, ref) {
    const box = useRef<HTMLDivElement>(null)
    const reveal = (line: number) => box.current?.querySelector(`[data-line="${line}"]`)?.scrollIntoView({ block: 'center' })
    useImperativeHandle(ref, () => ({ reveal }))
    useEffect(() => {
      if (current) reveal(current)
    }, [current, text])
    const lines = text?.replace(/\n$/, '').split('\n') ?? []
    return (
      <section aria-label={label} className="flex min-h-0 min-w-0 flex-1 flex-col rounded-md border border-border bg-surface-sunken">
        <h2 className="border-b border-border px-3 py-1.5 text-xs font-semibold text-muted">{label}</h2>
        <div ref={box} tabIndex={0} className="min-h-0 flex-1 overflow-auto py-1 font-mono text-sm">
          {text === null
            ? [0, 1, 2, 3].map((i) => <div key={i} aria-hidden className="mx-3 my-1.5 h-3 animate-pulse rounded-sm bg-border" />)
            : lines.map((l, i) => {
                const n = i + 1
                const mark = marked?.has(n)
                return (
                  <div key={n} data-line={n} onClick={mark && onMarker ? () => onMarker(n) : undefined}
                    className={cx('flex min-w-max', mark && 'bg-diff-change', mark && onMarker && 'cursor-pointer', current === n && 'outline-2 -outline-offset-2 outline-focus')}>
                    <span aria-hidden className="w-12 shrink-0 pr-3 text-right text-muted select-none">{n}</span>
                    <span className="pr-4 whitespace-pre">{l || ' '}</span>
                  </div>
                )
              })}
        </div>
      </section>
    )
  },
)

const KIND: Record<Note['kind'], [string, LucideIcon]> = {
  secret: ['Secret', KeyRound],
  runner: ['Runner', Server],
  trigger: ['Trigger', Bell],
  plugin: ['Plugin step', Puzzle],
  condition: ['Condition', ShieldQuestion],
  'shared-library': ['Shared library', Library],
  other: ['Other', FileWarning],
}

export type ListedNote = Note & { repo: string; pipeline: string; id: string; done?: { by: string; on: string } }

type NoteProps = {
  /** ticking off; without it the list has no checkboxes */
  onDone?: (note: ListedNote, done: boolean) => void
  onLine?: (note: ListedNote) => void
  showPipeline?: boolean
  showRepo?: boolean
}

/**
 * The to-do list: split by where it is fixed, then notes of the same sort together (four secrets
 * to create are one group), each group with how to fix it on the target.
 */
export function NoteList({ notes, target, level = 3, ...props }: NoteProps & {
  notes: ListedNote[]
  /** the platform the help is for; without it there is no help */
  target?: TargetId
  /** the group headings' level: one below the heading the list sits under */
  level?: 2 | 3
}) {
  const Heading = level === 2 ? 'h2' : 'h3'
  const sections: [string, ListedNote[]][] = [
    ['In the written files', notes.filter((n) => n.where === 'file')],
    ['On the new platform', notes.filter((n) => n.where === 'server')],
  ]
  return (
    <div className="flex flex-col gap-4">
      {sections.filter(([, list]) => list.length).map(([title, list]) => (
        <section key={title} aria-label={title}>
          <Heading className="mb-1 text-xs font-semibold text-muted">{title}</Heading>
          <ul className="divide-y divide-border rounded-md border border-border bg-surface">
            {bySort(list).map((group) => <NoteGroup key={group[0].id} notes={group} target={target} {...props} />)}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** Notes with the same help, in the order the first of each appears. */
function bySort(notes: ListedNote[]): ListedNote[][] {
  const groups = new Map<string, ListedNote[]>()
  for (const n of notes) {
    const topic = helpTopic(n)
    groups.set(topic, [...(groups.get(topic) ?? []), n])
  }
  return [...groups.values()]
}

function NoteGroup({ notes, target, ...props }: NoteProps & { notes: ListedNote[]; target?: TargetId }) {
  const several = notes.length > 1
  // For several, the help without one note's names: the snippets and commands below have them all.
  const help = target ? helpFor(several ? { ...notes[0], what: '', subject: undefined, line: undefined } : notes[0], target) : undefined
  const [kind, Icon] = KIND[notes[0].kind]
  const left = notes.filter((n) => !n.done).length
  return (
    <li className="px-3 py-2">
      {several && help && (
        <p className={cx('mb-1.5 flex items-center gap-2 text-sm font-medium', !left && 'text-muted')}>
          <Icon aria-label={kind} className="size-4 shrink-0 text-muted" />
          {help.title}
          <span className="text-xs font-normal text-muted">{left} of {notes.length} left</span>
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {notes.map((n) => <NoteRow key={n.id} note={n} icon={!several || !help} {...props} />)}
      </ul>
      {help && target && <HowToFix notes={notes} help={help} target={target} several={several} />}
    </li>
  )
}

function NoteRow({ note: n, icon, onDone, onLine, showPipeline = true, showRepo = false }: NoteProps & { note: ListedNote; icon: boolean }) {
  const [kind, Icon] = KIND[n.kind]
  const name = /secret ([A-Z0-9_]+)/.exec(n.what)?.[1]
  return (
    <li className="flex items-start gap-3">
      {onDone && <Checkbox checked={!!n.done} onChange={(v) => onDone(n, v)} ariaLabel={`Done: ${n.what}`} />}
      {icon && <Icon aria-label={kind} className="mt-0.5 size-4 shrink-0 text-muted" />}
      <div className={cx('min-w-0 flex-1 text-sm', n.done && 'text-muted line-through')}>
        <p>{n.what}</p>
        {(showPipeline || n.line || n.done) && (
          <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted">
            {showPipeline && <span className="inline-flex items-center gap-1"><GitBranch aria-hidden className="size-3" />{showRepo ? `${n.repo}: ` : ''}{n.pipeline}</span>}
            {n.line && (onLine
              ? <button className="text-accent underline-offset-2 hover:underline" onClick={() => onLine(n)}>line {n.line}</button>
              : <span>line {n.line}</span>)}
            {n.done && <span className="no-underline">done by {n.done.by} on {n.done.on}</span>}
          </p>
        )}
      </div>
      {name && <IconButton size="sm" label={`Copy ${name}`} icon={Copy} onClick={() => navigator.clipboard.writeText(name)} />}
    </li>
  )
}

/** What the platform's way is, the steps, a snippet and the commands to copy, and its documentation. */
function HowToFix({ notes, help, target, several }: { notes: ListedNote[]; help: Help; target: TargetId; several: boolean }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  // A snippet or command per note when they differ (one runner label each); the text is the first's.
  const all = notes.map((n) => helpFor(n, target))
  const unique = (xs: (string | undefined)[]) => [...new Set(xs.filter((x): x is string => !!x))]
  const snippets = unique(all.map((h) => h.snippet?.code))
  const commands = unique(all.map((h) => h.command))
  return (
    <div className="mt-1.5">
      <button aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="inline-flex items-center gap-1 text-xs font-medium text-accent underline-offset-2 hover:underline">
        <ChevronRight aria-hidden className={cx('size-3.5 transition-transform', open && 'rotate-90')} />
        How to fix{several ? ' these' : ''}
      </button>
      {open && (
        <div id={id} className="mt-2 flex flex-col gap-3 rounded-md bg-surface-sunken p-3 text-sm">
          {!several && <p className="font-medium">{help.title}</p>}
          <p>{help.text}</p>
          {help.steps && <ol className="list-decimal space-y-1 pl-5">{help.steps.map((s) => <li key={s}>{s}</li>)}</ol>}
          {help.snippet && <CodeBlock label={help.snippet.label} code={snippets.join('\n\n')} />}
          {commands.length > 0 && <CodeBlock label={commands.length > 1 ? 'Commands' : 'Command'} code={commands.join('\n')} />}
          {help.docs && (
            <a href={help.docs.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 self-start text-accent underline-offset-2 hover:underline">
              {help.docs.label}<ExternalLink aria-hidden className="size-3.5" /><span className="sr-only"> (opens in the browser)</span>
            </a>
          )}
        </div>
      )}
    </div>
  )
}

function CodeBlock({ label, code }: { label: string; code: string }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-xs text-muted">{label}</span>
        <IconButton size="sm" label={`Copy: ${label}`} icon={Copy} onClick={() => navigator.clipboard.writeText(code)} />
      </div>
      <pre className="overflow-x-auto rounded-md border border-border bg-surface p-2 font-mono text-xs">{code}</pre>
    </div>
  )
}

/** A pipeline's notes for one platform: the ones that hold everywhere, and that platform's own. */
export const notesFor = (p: PlanPipeline, target: TargetId) => ({ repo: p.repo, path: p.path, notes: [...p.notes, ...(p.target_notes[target] ?? [])] })

/** Stable ids for notes; `done` from todo.toml (matched by repository, pipeline and text). */
export function listNotes(pipelines: { repo: string; path: string; notes: Note[] }[], done: Done[] = []): ListedNote[] {
  return pipelines.flatMap((p) =>
    p.notes.map((n, i) => {
      const d = done.find((x) => x.repo === p.repo && x.pipeline === p.path && x.note === n.what)
      return { ...n, repo: p.repo, pipeline: p.path, id: `${p.repo}#${p.path}#${n.kind}#${n.line ?? ''}#${n.what}#${i}`, ...(d ? { done: { by: d.by, on: d.on } } : {}) }
    }),
  )
}
