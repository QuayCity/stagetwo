// S27 Design (?design): every primitive and StageTwo component, in every state. Build it first,
// look at it in both themes, and keep it up to date: it is the design system check.

import { FileOutput, FolderSearch, Plus, RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { Button, Checkbox, Field, IconButton, Input, RadioGroup, Select, Switch, Textarea } from '../ui/controls'
import { DataTable } from '../ui/data'
import { Badge, Card, CodeBlock, ConversionPill, EmptyState, InlineAlert, Kbd, Spinner, type Conversion } from '../ui/display'
import { Dialog, useToast } from '../ui/overlays'
import { CodePane, listNotes, NoteList, SourceBadge, TargetPicker } from '../ui/pipeline'
import { RepoTabs, Section, Sidebar, StatusBar, TitleBar, type Workspace } from '../ui/shell'
import type { Target, TargetId } from '../api'

const targets: Target[] = [
  { id: 'github', name: 'GitHub Actions', writes: '.github/workflows/<pipeline>.yml', ready: true },
  { id: 'azure-devops', name: 'Azure DevOps Pipelines', writes: 'azure-pipelines.yml', ready: false },
  { id: 'gitlab', name: 'GitLab CI/CD', writes: '.gitlab-ci.yml', ready: false },
]
const notes = listNotes([{ repo: 'shop', path: 'Jenkinsfile', notes: [
  { kind: 'plugin', where: 'file', what: "The step 'slackSend' needs converting by hand.", line: 47 },
  { kind: 'secret', where: 'server', what: "Create the secret SHOP_DB: the Jenkins credential 'shop-db'." },
  { kind: 'runner', where: 'server', what: "Make a runner available for the Jenkins label 'windows'.", line: 1 },
] }])

export function DesignPage() {
  const [ws, setWs] = useState<Workspace>('Pipelines')
  const [target, setTarget] = useState<TargetId>('github')
  const [dialog, setDialog] = useState(false)
  const [check, setCheck] = useState(true)
  const [done, setDone] = useState(new Set<string>())
  const toast = useToast()
  return (
    <div className="flex flex-col gap-10 p-8">
      <h1 className="text-display">StageTwo design system</h1>

      <Section title="Shell">
        <Card className="overflow-hidden">
          <TitleBar tabs={<RepoTabs repos={[{ name: 'shop', root: '/repos/shop' }, { name: 'a-repository-with-a-very-long-name-for-testing', root: '/repos/long' }]} active="/repos/shop" onSwitch={() => {}} onClose={() => {}} onAdd={() => {}} />} />
          <div className="flex h-56">
            <Sidebar workspace={ws} onWorkspace={setWs} counts={{ 'To do': 9 }} />
            <div className="flex-1 p-4 text-muted">{ws}</div>
          </div>
          <StatusBar path="/home/you/repos/shop" branch="main" target="GitHub Actions" task="Reading pipelines…" />
        </Card>
      </Section>

      <Section title="Buttons">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={FileOutput}>Write 2 files</Button>
          <Button icon={RefreshCw}>Read again</Button>
          <Button variant="ghost">Ghost</Button>
          <Button variant="danger">Danger</Button>
          <Button variant="primary" loading>Writing</Button>
          <Button disabled>Disabled</Button>
          <Button size="sm">Small</Button>
          <Button size="lg" variant="primary">Large</Button>
          <IconButton label="Add" icon={Plus} />
          <IconButton label="Add" icon={Plus} variant="secondary" />
        </div>
      </Section>

      <Section title="Form controls">
        <div className="grid max-w-xl gap-4">
          <Field label="Secret name" help="As it will be called on the new platform">{(a) => <Input {...a} mono defaultValue="SHOP_DB_URL" />}</Field>
          <Field label="Runner" error="A runner label cannot be empty">{(a) => <Input {...a} />}</Field>
          <Field label="Target">{(a) => <Select {...a}>{targets.map((t) => <option key={t.id}>{t.name}</option>)}</Select>}</Field>
          <Field label="Step mapping">{(a) => <Textarea {...a} defaultValue="echo 'notify'" />}</Field>
          <Checkbox checked={check} onChange={setCheck} label="Overwrite files that are there already" />
          <Switch checked={check} onChange={setCheck} label="Switch" />
          <RadioGroup name="r" legend="Radio group" value={target} onChange={setTarget} options={targets.map((t) => ({ value: t.id, label: t.name, disabled: !t.ready }))} />
        </div>
      </Section>

      <Section title="Target picker and badges">
        <div className="flex flex-wrap items-center gap-3">
          <TargetPicker targets={targets} value={target} onChange={setTarget} />
          <SourceBadge source="jenkins" format="declarative" />
          <SourceBadge source="teamcity" format="kotlin-dsl" />
          <Badge>flyway</Badge>
          <Badge tone="accent">Accent</Badge>
          <Kbd>Ctrl K</Kbd>
          <Spinner label="Reading pipelines…" />
        </div>
        <div className="flex flex-wrap gap-2">
          {(['converted', 'partial', 'manual', 'failed', 'unsupported'] as Conversion[]).map((s) => <ConversionPill key={s} state={s} detail={s} />)}
        </div>
      </Section>

      <Section title="Alerts and empty states">
        <InlineAlert tone="info" title="Info">Something worth knowing.</InlineAlert>
        <InlineAlert tone="success" title="Wrote 2 files" />
        <InlineAlert tone="warning" title="2 files are there already"><Checkbox checked={false} onChange={() => {}} label="Overwrite them" /></InlineAlert>
        <InlineAlert tone="danger" title="The repository could not be read" action={<Button size="sm">Try again</Button>}>/repos/shop does not exist</InlineAlert>
        <Card><EmptyState icon={FolderSearch} text="No Jenkinsfiles or TeamCity settings in this folder." action={<Button>Open another folder</Button>} /></Card>
      </Section>

      <Section title="Tables">
        <Card>
          <DataTable caption="Pipelines" rows={[{ p: 'Jenkinsfile', s: 'converted' as Conversion }, { p: 'ci/Jenkinsfile.release', s: 'partial' as Conversion }]} rowKey={(r) => r.p} onSelect={() => {}} selectedKey="Jenkinsfile"
            columns={[{ header: 'Pipeline', cell: (r) => <span className="font-mono">{r.p}</span> }, { header: 'GitHub Actions', cell: (r) => <ConversionPill state={r.s} /> }]} />
        </Card>
        <Card><DataTable caption="Loading" rows={[]} rowKey={() => ''} loading columns={[{ header: 'Pipeline', cell: () => null }, { header: 'Status', cell: () => null }]} /></Card>
      </Section>

      <Section title="Code panes and the to-do list">
        <div className="flex h-56 gap-3">
          <CodePane label="Jenkinsfile" text={"pipeline {\n    agent any\n    stages {\n        stage('Notify') {\n            steps { slackSend channel: '#x' }\n        }\n    }\n}"} marked={new Set([5])} current={5} />
          <CodePane label=".github/workflows/shop.yml" text={null} />
        </div>
        <NoteList target="github" notes={notes.map((n) => (done.has(n.id) ? { ...n, done: { by: 'you', on: '2026-10-15' } } : n))} showRepo onDone={(n, on) => setDone((d) => { const x = new Set(d); if (on) x.add(n.id); else x.delete(n.id); return x })} onLine={() => {}} />
      </Section>

      <Section title="Overlays and the rest">
        <div className="flex gap-2">
          <Button onClick={() => setDialog(true)}>Open dialog</Button>
          <Button onClick={() => toast({ tone: 'success', title: 'Wrote 2 files.' })}>Toast</Button>
          <Button onClick={() => toast({ tone: 'danger', title: 'These files are there already.' })}>Error toast</Button>
        </div>
        <Dialog open={dialog} onOpenChange={setDialog} title="A dialog" description="With a description" footer={<Button variant="primary" onClick={() => setDialog(false)}>Done</Button>}>
          <p className="text-sm">Dialog body.</p>
        </Dialog>
        <CodeBlock label="Command" code="stagetwo convert --to github" />
      </Section>
    </div>
  )
}
