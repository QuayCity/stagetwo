// The project's repositories: folders on this computer, with how many pipelines each holds. Adding
// and removing change stagetwo.toml; a repository opened on its own can become a project here.
// Fetch from server saves a Jenkins or TeamCity server's jobs in the project as one more folder.

import { FolderGit2, FolderPlus, FolderX, ServerCog, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api, type FetchResult, type PlanResult, type ProjectView } from '../api'
import { Button, Field, IconButton, Input, PasswordInput } from '../ui/controls'
import { DataTable } from '../ui/data'
import { Badge, EmptyState, InlineAlert } from '../ui/display'
import { Dialog, useToast } from '../ui/overlays'

type Row = ProjectView['repos'][number]

export function Repositories({ project, plan, onChanged }: { project: ProjectView; plan: PlanResult | null; onChanged: (p: ProjectView) => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [fetching, setFetching] = useState(false)
  const run = async (f: () => Promise<ProjectView>, done: string) => {
    setBusy(true)
    try {
      onChanged(await f())
      toast({ tone: 'success', title: done })
    } catch (e) {
      toast({ tone: 'danger', title: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const add = async () => {
    const folder = await api.pickFolder()
    if (folder) await run(() => api.addRepo(project.root, folder), `Added ${folder.split(/[\\/]/).at(-1)}.`)
  }
  const count = (name: string) => plan?.repos.find((r) => r.name === name)?.pipelines
  return (
    <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex-1">
          <h1 className="text-xl">Repositories</h1>
          <p className="text-sm text-muted">{project.file ? `The folders this project moves, from ${project.root}/stagetwo.toml.` : 'This is one repository, opened on its own.'}</p>
        </div>
        {project.file && <Button icon={ServerCog} onClick={() => setFetching(true)}>Fetch from server…</Button>}
        {project.file && <Button variant="primary" icon={FolderPlus} loading={busy} onClick={add}>Add repository…</Button>}
      </header>
      {!project.file && (
        <InlineAlert tone="info" title="Moving more than one repository?"
          action={<Button size="sm" loading={busy} onClick={() => run(() => api.init(project.root, project.name, project.to ?? 'github'), 'This folder is a project now: add the other repositories.')}>Make it a project</Button>}>
          A project keeps the repositories of one migration together, with the names for secrets and runners and what is done. This writes stagetwo.toml in this folder.
        </InlineAlert>
      )}
      <div className="overflow-x-auto rounded-md border border-border bg-surface">
        <DataTable<Row> caption="Repositories in this project" rows={project.repos} rowKey={(r) => r.name}
          empty={<EmptyState icon={FolderGit2} text="No repositories yet. Add the folders of the repositories this migration moves." action={<Button icon={FolderPlus} onClick={add}>Add repository…</Button>} />}
          columns={[
            { header: 'Repository', cell: (r) => <span className="inline-flex items-center gap-1.5 font-medium">{r.exists ? <FolderGit2 aria-hidden className="size-4 text-muted" /> : <FolderX aria-hidden className="size-4 text-danger" />}{r.name}</span>, className: 'whitespace-nowrap' },
            { header: 'Folder', cell: (r) => <span className="font-mono text-sm whitespace-nowrap">{r.written === r.path ? r.path : `${r.written}  (${r.path})`}</span> },
            { header: 'Branch', cell: (r) => (r.branch ? <Badge>{r.branch}</Badge> : null), className: 'whitespace-nowrap' },
            { header: 'Pipelines', className: 'whitespace-nowrap', cell: (r) => (r.exists ? (count(r.name) ?? '…') : <span className="text-danger">Folder not found</span>) },
            { header: 'Actions', className: 'w-12', cell: (r) => (project.file ? <IconButton size="sm" label={`Remove ${r.name} from the project`} icon={Trash2} disabled={busy} onClick={() => run(() => api.removeRepo(project.root, r.name), `Removed ${r.name}; its folder is as it was.`)} /> : null) },
          ]} />
      </div>
      <FetchServer open={fetching} onOpenChange={setFetching} root={project.root} onFetched={async () => onChanged(await api.open(project.root))} />
    </main>
  )
}

/**
 * A server's address, and a token that may read it: its jobs are saved in the project. The token
 * lives in this dialog only, and is gone when it closes.
 */
function FetchServer({ open, onOpenChange, root, onFetched }: { open: boolean; onOpenChange: (o: boolean) => void; root: string; onFetched: () => Promise<void> }) {
  const [url, setUrl] = useState('')
  const [user, setUser] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [result, setResult] = useState<FetchResult>()
  const close = (o: boolean) => {
    if (o) return onOpenChange(o)
    setToken('')
    setResult(undefined)
    setError(undefined)
    onOpenChange(false)
  }
  const go = async () => {
    setBusy(true)
    setError(undefined)
    try {
      const r = await api.fetch(root, url.trim(), user.trim(), token)
      setResult(r)
      setToken('')
      await onFetched()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const n = result?.saved.length ?? 0
  const what = result?.server === 'teamcity' ? `build configuration${n === 1 ? '' : 's'} from TeamCity` : `job${n === 1 ? '' : 's'} from Jenkins`
  return (
    <Dialog open={open} onOpenChange={close} title="Fetch from server" description="StageTwo reads the jobs through the server's API and saves them in the project, as files. It only reads, and never secrets."
      submitting={busy} footer={result ? <Button variant="primary" onClick={() => close(false)}>Done</Button> : <>
        <Button onClick={() => close(false)}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={!url.trim()} onClick={go}>Fetch</Button>
      </>}>
      {result ? (
        <div className="flex flex-col gap-4">
          <InlineAlert tone="success" title={`Saved ${n} ${what}`}>
            In <span className="font-mono">{result.folder}</span>{result.added ? ', now a repository of the project' : ''}. Fetch again any time: the copy is replaced.
          </InlineAlert>
          {result.elsewhere.length > 0 && (
            <section aria-labelledby="fetch-elsewhere">
              <h3 id="fetch-elsewhere" className="text-sm font-semibold">These jobs take their Jenkinsfile from a repository</h3>
              <p className="text-sm text-muted">Clone the repository and add it to the project.</p>
              <ul className="mt-1 text-sm">
                {result.elsewhere.map((e) => <li key={e.job}>{e.job}: <span className="font-mono">{e.url ?? 'no repository in the job'}</span>{e.script ? ` (${e.script})` : ''}</li>)}
              </ul>
            </section>
          )}
          {result.skipped.length > 0 && (
            <section aria-labelledby="fetch-skipped">
              <h3 id="fetch-skipped" className="text-sm font-semibold">Not converted</h3>
              <p className="text-sm text-muted">StageTwo does not read these kinds of jobs.</p>
              <ul className="mt-1 text-sm">{result.skipped.map((s) => <li key={s.job}>{s.job} <span className="text-muted">({s.type})</span></li>)}</ul>
            </section>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label="Server" help="The address you open Jenkins or TeamCity on">{(a) => <Input {...a} mono value={url} placeholder="https://jenkins.example.com" onChange={(e) => setUrl(e.target.value)} />}</Field>
          <Field label="User" help="Jenkins only: the user the API token belongs to">{(a) => <Input {...a} value={user} autoComplete="off" onChange={(e) => setUser(e.target.value)} />}</Field>
          <Field label="API token" help="Used for this fetch only; StageTwo does not keep it">{(a) => <PasswordInput {...a} value={token} autoComplete="off" onChange={(e) => setToken(e.target.value)} />}</Field>
          {error && <InlineAlert tone="danger" title="Nothing was fetched">{error}</InlineAlert>}
        </div>
      )}
    </Dialog>
  )
}
