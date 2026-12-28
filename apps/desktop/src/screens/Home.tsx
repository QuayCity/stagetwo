// S20 Start: a new migration project, an existing project or repository, or one of the recent ones.

import { FolderOpen, FolderPlus, FolderX, History, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type ProjectView, type Recent, type Target, type TargetId } from '../api'
import { VERSION } from '../../../../packages/stagetwo/src/version.ts'
import logo from '../assets/logo.svg'
import { Button, Field, IconButton, Input, RadioGroup } from '../ui/controls'
import { EmptyState, InlineAlert } from '../ui/display'
import { Dialog } from '../ui/overlays'

export function Home({ onOpen, onCreated, targets, error }: { onOpen: (root: string) => void; onCreated: (p: ProjectView) => void; targets: Target[]; error?: string }) {
  const [recent, setRecent] = useState<Recent[] | null>(null)
  const [creating, setCreating] = useState(false)
  useEffect(() => {
    api.recent().then(setRecent, () => setRecent([]))
  }, [])
  const pick = async () => {
    const root = await api.pickFolder()
    if (root) onOpen(root)
  }
  const forget = async (root: string) => {
    await api.forget(root)
    setRecent((r) => r?.filter((x) => x.root !== root) ?? null)
  }
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-8 overflow-y-auto px-4 py-12">
      <header className="flex items-center gap-4">
        <img src={logo} alt="" className="size-14" />
        <div>
          <h1 className="text-display">StageTwo</h1>
          <p className="text-muted">Move your pipelines from Jenkins and TeamCity to another platform.</p>
          <p className="text-xs text-muted">Version {VERSION}</p>
        </div>
      </header>
      {error && <InlineAlert tone="danger" title="That folder could not be opened">{error}</InlineAlert>}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="lg" icon={FolderPlus} onClick={() => setCreating(true)}>New project…</Button>
          <Button size="lg" icon={FolderOpen} onClick={pick}>Open…</Button>
        </div>
        <p className="text-sm text-muted">
          A project is a folder for one migration: the repositories to move, the names for secrets and runners on the new platform,
          and what is left to do. Open also takes a single repository. Nothing is written until you choose to.
        </p>
      </div>
      <section aria-labelledby="recent">
        <h2 id="recent" className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">Recent</h2>
        {recent === null ? null : recent.length === 0 ? (
          <EmptyState icon={History} text="Projects and repositories you open show up here." />
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border bg-surface">
            {recent.map((r) => (
              <li key={r.root} className="flex items-center gap-2 pr-1">
                <button disabled={!r.exists} onClick={() => onOpen(r.root)} className="flex min-w-0 flex-1 flex-col items-start px-3 py-2 text-left hover:bg-surface-sunken disabled:cursor-not-allowed">
                  <span className="flex items-center gap-1.5 font-medium">{!r.exists && <FolderX aria-label="Folder not found" className="size-4 text-muted" />}{r.name}</span>
                  <span className="max-w-full truncate text-xs text-muted">{r.exists ? r.root : `${r.root} (not found)`}</span>
                </button>
                <IconButton size="sm" label={`Remove ${r.name} from the list`} icon={X} onClick={() => forget(r.root)} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <NewProject open={creating} onOpenChange={setCreating} targets={targets} onCreated={onCreated} />
    </main>
  )
}

/** A folder, a name and a platform: stagetwo.toml is written in the folder. */
function NewProject({ open, onOpenChange, targets, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; targets: Target[]; onCreated: (p: ProjectView) => void }) {
  const [folder, setFolder] = useState('')
  const [name, setName] = useState('')
  const [to, setTo] = useState<TargetId>('github')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const choose = async () => {
    const f = await api.pickFolder()
    if (!f) return
    setFolder(f)
    if (!name) setName(f.split(/[\\/]/).at(-1) ?? '')
  }
  const create = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const p = await api.init(folder, name, to)
      onOpenChange(false)
      onCreated(p)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New project" description="One folder for the migration. Add the repositories after."
      submitting={busy} footer={<>
        <Button onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!folder || !name.trim()} onClick={create}>Create project</Button>
      </>}>
      <div className="flex flex-col gap-4">
        <Field label="Folder" help="An empty folder, or the folder of a repository (it becomes the first one)">
          {(a) => (
            <div className="flex gap-2">
              <Input {...a} mono readOnly value={folder} placeholder="Choose a folder" className="flex-1" />
              <Button onClick={choose}>Choose…</Button>
            </div>
          )}
        </Field>
        <Field label="Name">{(a) => <Input {...a} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <RadioGroup name="to" legend="Move to" value={to} onChange={setTo} options={targets.filter((t) => t.ready).map((t) => ({ value: t.id, label: t.name }))} />
        {error && <InlineAlert tone="danger" title="The project could not be created">{error}</InlineAlert>}
      </div>
    </Dialog>
  )
}
