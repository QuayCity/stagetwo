// S25 Mappings: the names the project chooses on the new platform. Every secret and runner label the
// pipelines use is listed, with what StageTwo would call it, and can be given another name. Saved in
// stagetwo.toml ([secrets], [runners], [libraries]); every file and to-do follows.

import { ArrowRightLeft, Save } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api, type Mappings as M, type PlanResult, type Target } from '../api'
import { Button, Input } from '../ui/controls'
import { EmptyState, InlineAlert } from '../ui/display'
import { useToast } from '../ui/overlays'
import { Section } from '../ui/shell'

/** What a credential's secret is called without a mapping (core/model.ts secretName). */
const defaultName = (id: string) => id.replace(/^env\./, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'SECRET'

/** The shape of a library's location where it is not owner/repository. */
const LOCATION: Record<string, string> = { gitlab: 'group/project', 'azure-devops': 'project/repository' }

export function Mappings({ root, file, plan, targets, onSaved, onRepos }: {
  root: string; file: boolean; plan: PlanResult | null; targets: Target[]; onSaved: () => void; onRepos: () => void
}) {
  const [saved, setSaved] = useState<M | null>(null)
  const [draft, setDraft] = useState<M | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  useEffect(() => {
    api.mappings(root).then((m) => (setSaved(m), setDraft(m)), () => setDraft({ secrets: {}, runners: {}, libraries: {} }))
  }, [root])

  // What the pipelines use: secrets and runner labels, from the notes about them, plus what is mapped already.
  const found = useMemo(() => {
    const notes = (plan?.pipelines ?? []).flatMap((p) => [...p.notes, ...Object.values(p.target_notes).flat()])
    const secrets = new Set([...notes.filter((n) => n.kind === 'secret' && n.subject).map((n) => n.subject!), ...Object.keys(saved?.secrets ?? {})])
    const labels = new Set([...notes.filter((n) => n.kind === 'runner' && n.subject).map((n) => n.subject!), ...Object.keys(saved?.runners ?? {})])
    // A library's name: the subject of its location note, or the part before @ in its version note.
    const libs = new Set([...notes.filter((n) => (n.topic === 'library-location' || n.topic === 'library-version') && n.subject).map((n) => n.subject!.split('@')[0]!), ...Object.keys(saved?.libraries ?? {})])
    return { secrets: [...secrets].sort(), labels: [...labels].sort(), libraries: [...libs].sort() }
  }, [plan, saved])

  if (!file) {
    return (
      <main className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
        <h1 className="text-xl">Mappings</h1>
        <EmptyState icon={ArrowRightLeft} text="Names for secrets and runners are kept in a project's stagetwo.toml. Make this repository a project first." action={<Button onClick={onRepos}>Go to Repositories</Button>} />
      </main>
    )
  }
  const dirty = JSON.stringify(saved) !== JSON.stringify(draft)
  const save = async () => {
    if (!draft) return
    setBusy(true)
    try {
      const m = await api.saveMappings(root, draft)
      setSaved(m)
      setDraft(m)
      toast({ tone: 'success', title: 'Saved in stagetwo.toml. The pipelines are read again with the new names.' })
      onSaved()
    } catch (e) {
      toast({ tone: 'danger', title: (e as Error).message })
    } finally {
      setBusy(false)
    }
  }
  const ready = targets.filter((t) => t.ready)
  return (
    <main className="flex min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
      <header className="flex flex-wrap items-center gap-3">
        <div className="flex-1">
          <h1 className="text-xl">Mappings</h1>
          <p className="text-sm text-muted">The names on the new platform. Leave a field empty for the name StageTwo makes.</p>
        </div>
        <Button variant="primary" icon={Save} loading={busy} disabled={!dirty} onClick={save}>Save</Button>
      </header>
      {!draft ? null : (
        <>
          <Section title="Secrets">
            {found.secrets.length ? (
              <div className="overflow-x-auto rounded-md border border-border bg-surface">
                <table className="w-full border-collapse text-sm">
                  <caption className="sr-only">Secret names</caption>
                  <thead className="bg-surface-sunken"><tr>
                    <th scope="col" className="h-8 px-3 text-left text-xs font-semibold text-muted">Credential or parameter</th>
                    <th scope="col" className="h-8 px-3 text-left text-xs font-semibold text-muted">Secret on the new platform</th>
                  </tr></thead>
                  <tbody>
                    {found.secrets.map((id) => (
                      <tr key={id} className="border-b border-border">
                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">{id}</td>
                        <td className="px-3 py-1.5">
                          <Input mono aria-label={`Secret name for ${id}`} placeholder={defaultName(id)} value={draft.secrets[id] ?? ''}
                            onChange={(e) => setDraft({ ...draft, secrets: { ...draft.secrets, [id]: e.target.value } })} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="text-sm text-muted">The pipelines use no secrets.</p>}
          </Section>
          <Section title="Runners">
            {found.labels.length ? (
              <div className="overflow-x-auto rounded-md border border-border bg-surface">
                <table className="w-full border-collapse text-sm">
                  <caption className="sr-only">Runners per platform</caption>
                  <thead className="bg-surface-sunken"><tr>
                    <th scope="col" className="h-8 px-3 text-left text-xs font-semibold text-muted">Label or agent</th>
                    {ready.map((t) => <th key={t.id} scope="col" className="h-8 px-3 text-left text-xs font-semibold text-muted">{t.name}</th>)}
                  </tr></thead>
                  <tbody>
                    {found.labels.map((label) => (
                      <tr key={label} className="border-b border-border">
                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">{label}</td>
                        {ready.map((t) => (
                          <td key={t.id} className="px-3 py-1.5">
                            <Input mono aria-label={`${t.name} runner for ${label}`} placeholder="self-hosted, by label" value={draft.runners[label]?.[t.id] ?? ''}
                              onChange={(e) => setDraft({ ...draft, runners: { ...draft.runners, [label]: { ...draft.runners[label], [t.id]: e.target.value } } })} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="text-sm text-muted">The pipelines ask for no particular agents.</p>}
            <InlineAlert tone="info" title="A hosted runner by its name">For example windows-latest on GitHub Actions or Azure DevOps; on GitLab, a runner tag.</InlineAlert>
          </Section>
          <Section title="Libraries">
            {found.libraries.length ? (
              <div className="overflow-x-auto rounded-md border border-border bg-surface">
                <table className="w-full border-collapse text-sm">
                  <caption className="sr-only">Libraries per platform</caption>
                  <thead className="bg-surface-sunken"><tr>
                    <th scope="col" className="h-8 px-3 text-left text-xs font-semibold text-muted">Shared library</th>
                    {ready.map((t) => <th key={t.id} scope="col" className="h-8 px-3 text-left text-xs font-semibold text-muted">{t.name}</th>)}
                  </tr></thead>
                  <tbody>
                    {found.libraries.map((lib) => (
                      <tr key={lib} className="border-b border-border">
                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">{lib}</td>
                        {ready.map((t) => (
                          <td key={t.id} className="px-3 py-1.5">
                            <Input mono aria-label={`${t.name} location for ${lib}`} placeholder={LOCATION[t.id] ?? 'owner/repository'} value={draft.libraries[lib]?.[t.id] ?? ''}
                              onChange={(e) => setDraft({ ...draft, libraries: { ...draft.libraries, [lib]: { ...draft.libraries[lib], [t.id]: e.target.value } } })} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="text-sm text-muted">The pipelines use no shared libraries.</p>}
            <InlineAlert tone="info" title="Where the library is kept after the move">The repository that holds the converted library's files, so a call can point at it.</InlineAlert>
          </Section>
        </>
      )}
    </main>
  )
}
