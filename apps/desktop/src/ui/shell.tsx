import { FolderGit2, GitBranch, LayoutDashboard, ListTodo, PanelLeftClose, PanelLeftOpen, Plus, Workflow, FileOutput, ArrowRightLeft, X, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { IconButton, cx } from './controls'
import { Spinner } from './display'
import { Tooltip } from './overlays'
import { ThemeToggle } from './theme'

export const workspaces = ['Overview', 'Repositories', 'Pipelines', 'To do', 'Write', 'Mappings'] as const
export type Workspace = (typeof workspaces)[number]

const icons: Record<Workspace, LucideIcon> = { Overview: LayoutDashboard, Repositories: FolderGit2, Pipelines: Workflow, 'To do': ListTodo, Write: FileOutput, Mappings: ArrowRightLeft }

/** Title bar: the open repositories on the left, the app's own buttons on the right. */
export function TitleBar({ tabs }: { tabs: ReactNode }) {
  return (
    <header className="flex h-10 shrink-0 items-center gap-3 border-b border-border bg-surface px-2">
      {tabs}
      <div className="flex-1 self-stretch" />
      <ThemeToggle />
    </header>
  )
}

/** One tab per open repository, with a close button, and + for the start page to open another. */
export function RepoTabs({ repos, active, onSwitch, onClose, onAdd }: {
  repos: { name: string; root: string }[]; active: string | null
  onSwitch: (root: string) => void; onClose: (root: string) => void; onAdd: () => void
}) {
  return (
    <nav aria-label="Open projects" className="flex min-w-0 items-center gap-1 overflow-x-auto">
      {repos.map((r) => {
        const current = r.root === active
        return (
          <div key={r.root} className={cx('flex h-7 min-w-0 shrink-0 items-center rounded-md', current ? 'bg-accent-subtle' : 'hover:bg-surface-sunken')}>
            <button aria-current={current ? 'page' : undefined} title={r.root} onClick={() => onSwitch(r.root)}
              className={cx('flex max-w-56 min-w-0 items-center gap-1.5 pr-1 pl-1.5 text-sm', current ? 'font-semibold text-fg' : 'text-muted hover:text-fg')}>
              <FolderGit2 aria-hidden className={cx('size-3.5 shrink-0', current && 'text-accent')} />
              <span className="truncate">{r.name}</span>
            </button>
            <IconButton size="sm" label={`Close ${r.name}`} icon={X} onClick={() => onClose(r.root)} className="size-6 text-muted" />
          </div>
        )
      })}
      <IconButton size="sm" label="Open another project" icon={Plus} onClick={onAdd} className={cx(active === null && 'bg-accent-subtle')} />
    </nav>
  )
}

/** Workspace sidebar: icons only (with tooltips) or icons and names; the choice is remembered per computer. */
export function Sidebar({ workspace, onWorkspace, counts = {} }: {
  workspace: Workspace; onWorkspace: (w: Workspace) => void
  /** a number next to a workspace, e.g. the open to-dos */
  counts?: Partial<Record<Workspace, number>>
}) {
  const [wide, setWide] = useState(() => {
    try {
      return localStorage.getItem('stagetwo:sidebar') === 'wide'
    } catch {
      return false
    }
  })
  const toggle = () => {
    setWide(!wide)
    try {
      localStorage.setItem('stagetwo:sidebar', wide ? 'narrow' : 'wide')
    } catch {
      /* storage unavailable: starts narrow next time */
    }
  }
  const item = 'relative flex h-9 items-center gap-3 rounded-md px-2.5 text-left text-sm hover:bg-surface-sunken hover:text-fg'
  return (
    <aside className={cx('flex shrink-0 flex-col border-r border-border bg-surface p-1.5', wide ? 'w-48' : 'w-12')}>
      <nav aria-label="Workspaces" className="flex flex-col gap-0.5">
        {workspaces.map((w) => {
          const Icon = icons[w]
          const current = w === workspace
          const count = counts[w]
          const label = count ? `${w} (${count})` : w
          const button = (
            // The name comes from the text, hidden or not, so it always holds the visible count: "To do, 4".
            <button key={w} aria-current={current ? 'page' : undefined} onClick={() => onWorkspace(w)}
              className={cx(item, current ? 'bg-accent-subtle font-medium text-fg' : 'text-muted')}>
              <Icon aria-hidden className={cx('size-4 shrink-0', current && 'text-accent')} />
              <span className={wide ? 'flex-1 truncate' : 'sr-only'}>{w}</span>
              {count ? <><span className="sr-only">, </span><span className={cx('rounded-pill bg-warning-subtle text-warning', wide ? 'px-1.5 text-xs' : 'absolute right-0 bottom-0.5 px-1 py-px text-[10px] leading-none font-semibold')}>{count}</span></> : null}
            </button>
          )
          return wide ? button : <Tooltip key={w} label={label} side="right">{button}</Tooltip>
        })}
      </nav>
      <div className="flex-1" />
      <button aria-label={wide ? 'Collapse sidebar' : 'Expand sidebar'} aria-expanded={wide} onClick={toggle} className={cx(item, 'text-muted')}>
        {wide ? <PanelLeftClose aria-hidden className="size-4 shrink-0" /> : <PanelLeftOpen aria-hidden className="size-4 shrink-0" />}
        {wide && <span>Collapse</span>}
      </button>
    </aside>
  )
}

export function StatusBar({ path, branch, target, task }: { path: string; branch?: string; target: string; task?: string }) {
  const sep = <span aria-hidden className="text-border">|</span>
  return (
    <footer className="flex h-[26px] shrink-0 items-center gap-3 border-t border-border bg-surface px-3 text-xs font-normal text-muted">
      <span className="truncate">{path}</span>{sep}
      {branch && <><span className="inline-flex items-center gap-1"><GitBranch aria-hidden className="size-3" />{branch}</span>{sep}</>}
      <span>To {target}</span>
      <span className="flex-1" />
      {task && <Spinner label={task} />}
    </footer>
  )
}

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-xs font-semibold tracking-wide text-muted uppercase">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}
