// The window: project tabs, the workspace sidebar, the screen, the status bar. A project is a folder
// with stagetwo.toml and its repositories, or one repository opened as a project of itself.

import { useEffect, useState } from 'react'
import { api, ApiError, type PlanResult, type ProjectView, type Target, type TargetId } from './api'
import { Home } from './screens/Home'
import { Mappings } from './screens/Mappings'
import { Overview } from './screens/Overview'
import { Pipeline } from './screens/Pipeline'
import { Pipelines } from './screens/Pipelines'
import { Repositories } from './screens/Repositories'
import { Todo, type TodoFilter } from './screens/Todo'
import { Write } from './screens/Write'
import { RepoTabs, Sidebar, StatusBar, TitleBar, type Workspace } from './ui/shell'

type View = { workspace: Workspace; pipeline?: { repo: string; path: string }; line?: number; filter?: TodoFilter }
type Open = ProjectView & { plan: PlanResult | null; error?: string; view: View; target: TargetId }

export function App() {
  const [projects, setProjects] = useState<Open[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [targets, setTargets] = useState<Target[]>([])
  const [openError, setOpenError] = useState<string>()

  useEffect(() => {
    api.targets().then(setTargets, () => setTargets([]))
  }, [])

  const update = (root: string, f: (p: Open) => Open) => setProjects((all) => all.map((p) => (p.root === root ? f(p) : p)))
  const read = (root: string) => {
    update(root, (p) => ({ ...p, plan: null, error: undefined }))
    api.plan(root).then(
      (plan) => update(root, (p) => ({ ...p, plan })),
      (e: ApiError) => update(root, (p) => ({ ...p, error: e.message })),
    )
  }
  const add = (view: ProjectView) => {
    setOpenError(undefined)
    const first: Workspace = view.repos.length ? 'Pipelines' : 'Repositories'
    setProjects((all) => (all.some((p) => p.root === view.root) ? all : [...all, { ...view, plan: null, view: { workspace: first }, target: view.to ?? 'github' }]))
    setActive(view.root)
    read(view.root)
  }
  const open = async (root: string) => {
    if (projects.some((p) => p.root === root)) return setActive(root)
    try {
      add(await api.open(root))
    } catch (e) {
      setOpenError((e as Error).message)
    }
  }
  const close = (root: string) => {
    const rest = projects.filter((p) => p.root !== root)
    setProjects(rest)
    if (active === root) setActive(rest.at(-1)?.root ?? null)
  }
  /** The repositories changed (added, removed, the folder became a project): read it all again. */
  const changed = (view: ProjectView) => {
    update(view.root, (p) => ({ ...p, ...view }))
    read(view.root)
  }

  const project = projects.find((p) => p.root === active)
  const go = (view: View) => project && update(project.root, (p) => ({ ...p, view }))
  const target = project?.target ?? 'github'
  const setTarget = (t: TargetId) => project && update(project.root, (p) => ({ ...p, target: t }))
  const todo = project?.plan?.pipelines.reduce((n, p) => n + p.notes.length + (p.target_notes[target]?.length ?? 0), 0)
  const pipeline = project?.view.pipeline ? project.plan?.pipelines.find((p) => p.repo === project.view.pipeline!.repo && p.path === project.view.pipeline!.path) : undefined
  const several = (project?.repos.length ?? 0) > 1

  return (
    <div className="flex h-full flex-col">
      <TitleBar tabs={<RepoTabs repos={projects} active={active} onSwitch={setActive} onClose={close} onAdd={() => setActive(null)} />} />
      {!project ? (
        <Home onOpen={open} onCreated={add} targets={targets} error={openError} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <Sidebar workspace={project.view.workspace} onWorkspace={(w) => go({ workspace: w })} counts={{ 'To do': todo, Repositories: several ? project.repos.length : undefined }} />
          {project.view.workspace === 'Overview' ? (
            <Overview plan={project.plan} error={project.error} targets={targets} target={target}
              onOpen={(filter) => go({ workspace: 'To do', filter })} onReload={() => read(project.root)} />
          ) : project.view.workspace === 'Repositories' ? (
            <Repositories project={project} plan={project.plan} onChanged={changed} />
          ) : project.view.workspace === 'Pipelines' && pipeline ? (
            <Pipeline key={`${project.root}|${pipeline.repo}|${pipeline.path}`} root={project.root} pipeline={pipeline} showRepo={several} targets={targets} target={target} line={project.view.line}
              onTarget={setTarget} onBack={() => go({ workspace: 'Pipelines' })} />
          ) : project.view.workspace === 'Pipelines' ? (
            <Pipelines plan={project.plan} error={project.error} targets={targets} target={target} showRepo={several}
              onOpen={(repo, path) => go({ workspace: 'Pipelines', pipeline: { repo, path } })} onReload={() => read(project.root)} onRepos={() => go({ workspace: 'Repositories' })} />
          ) : project.view.workspace === 'To do' ? (
            <Todo key={project.root} root={project.root} file={project.file} plan={project.plan} target={target} showRepo={several} filter={project.view.filter} onChanged={() => read(project.root)}
              onClearFilter={() => go({ workspace: 'To do' })}
              onLine={(repo, path, line) => go({ workspace: 'Pipelines', pipeline: { repo, path }, line })} />
          ) : project.view.workspace === 'Write' ? (
            <Write root={project.root} targets={targets} target={target} showRepo={several} onTarget={setTarget} onWritten={() => read(project.root)} />
          ) : (
            <Mappings root={project.root} file={project.file} plan={project.plan} targets={targets} onSaved={() => read(project.root)} onRepos={() => go({ workspace: 'Repositories' })} />
          )}
        </div>
      )}
      {project && (
        <StatusBar
          path={project.root}
          branch={project.repos.length === 1 ? (project.repos[0].branch ?? undefined) : undefined}
          target={targets.find((t) => t.id === target)?.name ?? target}
          task={project.plan || project.error ? undefined : 'Reading pipelines…'}
        />
      )}
    </div>
  )
}
