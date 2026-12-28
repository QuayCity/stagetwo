// The pipeline model as a GitHub Actions workflow: .github/workflows/<name>.yml. A shared library's
// steps are composite actions (.github/actions/<step>/action.yml) or reusable workflows.

import { BUILT_INS, fileOf, jobSteps, needsWindows, refersTo, scriptText, type Agent, type Condition, type Job, type Note, type Pipeline, type Step, type Variable } from './model.ts'
import type { LibraryAt, RunnerFor } from './targets.ts'
import { yaml, type Yaml } from './yaml.ts'

/** The actions the workflows use; one place to move them to a new version. */
export const ACTIONS = { checkout: 'actions/checkout@v7', upload: 'actions/upload-artifact@v7' }

/** Jenkins' variables in GitHub's words. */
const BUILT_IN: Record<(typeof BUILT_INS)[number], string> = {
  BRANCH_NAME: '${{ github.head_ref || github.ref_name }}',
  BUILD_NUMBER: '${{ github.run_number }}',
  BUILD_ID: '${{ github.run_id }}',
  BUILD_URL: '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}',
  GIT_COMMIT: '${{ github.sha }}',
  GIT_BRANCH: '${{ github.head_ref || github.ref_name }}',
  WORKSPACE: '${{ github.workspace }}',
  JOB_NAME: '${{ github.workflow }}',
  CHANGE_ID: '${{ github.event.pull_request.number }}',
  TAG_NAME: "${{ startsWith(github.ref, 'refs/tags/') && github.ref_name || '' }}",
}

export const github = {
  files: (ps: Pipeline[], runner: RunnerFor = () => undefined, at: LibraryAt = () => undefined) =>
    ps.map((p) => ({ path: githubPath(p), text: p.shared?.shape === 'steps' ? writeAction(p, at) : writeGithub(p, runner, ps, at), pipelines: [p.path] })),
  notes(p: Pipeline, all: Pipeline[]): Note[] {
    const here = (name: string) => all.some((q) => q.name === name)
    const notes: Note[] = []
    for (const j of p.jobs) if (j.approval) notes.push({ kind: 'other', topic: 'approval', where: 'server', what: `Create the environment '${j.approval.environment}' with required reviewers (Settings, Environments): the job ${j.name} waits for their approval.`, line: j.approval.line, subject: j.approval.environment })
    for (const t of p.triggers) if (t.kind === 'after' && !here(t.pipeline)) notes.push({ kind: 'trigger', topic: 'upstream', where: 'file', what: `On Jenkins this pipeline starts when ${t.pipeline} finishes, which is not in this repository: a workflow can only wait for one in its own. Start it from that one.`, ...(t.line ? { line: t.line } : {}) })
    for (const s of p.jobs.flatMap(jobSteps)) if (s.kind === 'download' && !here(s.from)) notes.push({ kind: 'other', topic: 'artifact-dependency', where: 'file', what: `The files come from ${s.from}, which is not in this repository: add --repo OWNER/REPO to gh run download, with a token that may read it.`, line: s.line })
    for (const j of p.jobs) {
      if (callOf(j, p)) continue
      const sole = soleCall(j)
      for (const s of jobSteps(j)) {
        if (s.kind !== 'library' || s.shape !== 'jobs') continue
        const what = (sole && callBlocked(j, sole, p)) || `The library step '${s.step}' runs whole jobs, so on GitHub Actions it can only be called from a job of its own: move it into one.`
        notes.push({ kind: 'shared-library', topic: 'library-call', where: 'file', what, line: s.line })
      }
    }
    // Steps of a composite action cannot have timeout-minutes.
    if (p.shared?.shape === 'steps') {
      for (const s of p.jobs.flatMap(jobSteps)) if ((s.kind === 'script' || s.kind === 'database') && s.timeout) notes.push({ kind: 'other', topic: 'library-timeout', where: 'file', what: `A step of a composite action cannot have a time limit, so its ${s.timeout} minutes are not carried over: put the time limit on the jobs that call '${p.shared.step}'.`, line: s.line })
    }
    return notes
  },
}

/** A library step is the library's action or reusable workflow, by the step's name; a pipeline is a workflow. */
function githubPath(p: Pipeline): string {
  if (p.shared?.shape === 'steps') return `.github/actions/${p.shared.step}/action.yml`
  return `.github/workflows/${p.shared?.step ?? p.name}.yml`
}

/** Where a library's actions and workflows are called from: OWNER/<library> until the project says. */
const location = (at: LibraryAt, library: string) => at(library) ?? `OWNER/${library}`

/**
 * all: the pipelines of the same repository: a workflow can wait for, and download from, those.
 * A library step that runs whole jobs is a reusable workflow: called by others, not started itself.
 */
export function writeGithub(p: Pipeline, runner: RunnerFor = () => undefined, all: Pipeline[] = [p], at: LibraryAt = () => undefined): string {
  const on: { [k: string]: Yaml } = {}
  for (const t of p.triggers) {
    if (t.kind === 'push' || t.kind === 'pull-request') {
      const k = t.kind === 'push' ? 'push' : 'pull_request'
      on[k] = t.branches.length ? { branches: t.branches } : null
    } else if (t.kind === 'schedule') ((on.schedule as Yaml[]) ??= []).push({ cron: t.cron })
  }
  const after = p.triggers.flatMap((t) => (t.kind === 'after' && all.some((q) => q.name === t.pipeline) ? [t.pipeline] : []))
  if (after.length) on.workflow_run = { workflows: after, types: ['completed'] }
  const inputs: { [k: string]: Yaml } = {}
  for (const q of p.parameters) {
    inputs[q.name] = {
      description: q.description ?? q.name,
      type: q.type,
      ...(q.default !== undefined ? { default: q.type === 'boolean' ? q.default === 'true' : q.default } : {}),
      ...(q.type === 'choice' ? { options: q.choices ?? [] } : {}),
    }
  }
  if (p.shared) on.workflow_call = p.parameters.length ? { inputs } : null
  else if (p.parameters.length || p.triggers.some((t) => t.kind === 'manual')) on.workflow_dispatch = p.parameters.length ? { inputs } : null

  // Variables are defined where they are used: the workflow for the pipeline's own, plus the
  // parameters and Jenkins' variables any script refers to.
  const scripts = scriptText(p)
  const env: { [k: string]: Yaml } = {}
  for (const q of p.parameters) if (refersTo(scripts, q.name)) env[q.name] = paramRef(q.name, q.default)
  for (const b of BUILT_INS) if (refersTo(scripts, b) && !p.env.some((v) => v.name === b)) env[b] = BUILT_IN[b]
  for (const v of p.env) env[v.name] = varValue(v, p)

  const jobs: { [k: string]: Yaml } = {}
  const names = { artifacts: 0, tests: 0 }
  for (const job of p.jobs) jobs[job.id] = writeJob(job, p, runner, after.length > 0, names, at)

  return yaml({ name: p.name, on, ...(Object.keys(env).length ? { env } : {}), jobs }, `Converted from ${p.path}.`)
}

type Names = { artifacts: number; tests: number }

type LibraryCall = Extract<Step, { kind: 'library' }>

/** The job's only step, when it calls a library step that runs whole jobs. */
function soleCall(job: Job): LibraryCall | undefined {
  const steps = jobSteps(job)
  const s = steps[0]
  return steps.length === 1 && s.kind === 'library' && s.shape === 'jobs' && job.groups.some((g) => g.steps.includes(s)) ? s : undefined
}

/**
 * Why that job cannot call the reusable workflow, if it cannot: a calling job takes no approval,
 * time limit, agent or variables, and its `with:` has no env context.
 */
function callBlocked(job: Job, call: LibraryCall, p: Pipeline): string | undefined {
  const lead = `The library step '${call.step}' runs whole jobs, so on GitHub Actions its job calls a reusable workflow`
  if (job.approval || job.timeout) return `${lead}, and such a job cannot have an approval or a time limit: move them into the library's workflow, or the call into a job of its own.`
  // A calling job has no runs-on: the workflow runs on the library's own runner.
  const agent = job.agent ?? p.agent
  if (agent.kind !== 'any') return `${lead}, which runs on the library's runner, not on ${agent.kind === 'label' ? `the agent '${agent.label}'` : `the image ${agent.image}`}: set it in the library's workflow, or give the workflow an input for it.`
  if (p.env.length || job.groups.some((g) => g.env.length)) return `${lead}, which does not get the variables of the pipeline or the stage: pass them as inputs of the library step.`
  if (call.inputs.some((v) => 'text' in v.value && inputText(v.value.text, p, false) === undefined)) return `${lead}, whose inputs cannot read variables: pass a value, or a parameter.`
  return undefined
}

/** A job that calls the reusable workflow of a library step: its only step is the call, and nothing blocks it. */
function callOf(job: Job, p: Pipeline): LibraryCall | undefined {
  const call = soleCall(job)
  return call && !callBlocked(job, call, p) ? call : undefined
}

/**
 * A text input with the variables it names ($X, ${X}) as expressions: a parameter as its input, a
 * server variable as GitHub's, any other from env, which only a step can read (env: false gives
 * undefined for those).
 */
function inputText(text: string, p: Pipeline, env: boolean): string | undefined {
  let blocked = false
  const out = text.replace(/\$\{(\w+)\}|\$(\w+)/g, (_, braced: string | undefined, bare: string | undefined) => {
    const name = (braced ?? bare)!
    const param = p.parameters.find((q) => q.name === name)
    if (param) return paramRef(name, param.default)
    if ((BUILT_INS as readonly string[]).includes(name) && !p.env.some((v) => v.name === name)) return BUILT_IN[name as (typeof BUILT_INS)[number]]
    blocked ||= !env
    return `\${{ env.${name} }}`
  })
  return blocked ? undefined : out
}

function writeJob(job: Job, p: Pipeline, runner: RunnerFor, afterRun: boolean, names: Names, at: LibraryAt): Yaml {
  const agent = job.agent ?? p.agent
  const out: { [k: string]: Yaml } = { name: job.name }
  if (job.needs.length) out.needs = job.needs
  // Started by another workflow: only when that one succeeded (workflow_run also fires on failure).
  // A job that calls a reusable workflow has no steps: the when of the call's stage is the job's.
  const call = callOf(job, p)
  const stage = call && job.groups.find((g) => g.steps.includes(call))?.when
  const whens = [...(job.when ? [job.when] : []), ...(stage ? [stage] : [])]
  const conds = [...whens.map(expression), ...(afterRun && !job.needs.length ? ["github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success'"] : [])]
  if (conds.length) out.if = conds.length === 1 ? conds[0] : conds.map((c) => `(${c})`).join(' && ')
  // The reusable workflow gets the secrets it uses from the caller's.
  if (call) return { ...out, uses: `${location(at, call.library)}/.github/workflows/${call.step}.yml@${call.ref}`, ...withOf(call.inputs, [], p, false), secrets: 'inherit' }
  out['runs-on'] = runsOn(agent, needsWindows(job), runner)
  if (agent.kind === 'image') out.container = agent.image
  if (job.approval) out.environment = job.approval.environment
  if (job.timeout) out['timeout-minutes'] = job.timeout
  // gh run download reads other runs: the token needs actions: read, and checkout contents: read.
  if (jobSteps(job).some((s) => s.kind === 'download')) out.permissions = { contents: 'read', actions: 'read' }

  const list: Yaml[] = [{ uses: ACTIONS.checkout }]
  for (const g of job.groups) {
    const cond = g.when ? expression(g.when) : undefined
    for (const s of g.steps) list.push(writeStep(s, g.name, cond, g.env, p, names, at))
    list.push(...postSteps(g.post, g.name, p, names, at, cond))
  }
  list.push(...postSteps(job.post, 'After', p, names, at))
  out.steps = list
  return out
}

function postSteps(post: Job['post'], name: string, p: Pipeline, names: Names, at: LibraryAt, cond?: string): Yaml[] {
  const join = (outcome: string) => (cond ? `${outcome} && (${cond})` : outcome)
  return [
    ...post.always.map((s) => writeStep(s, `${name} (always)`, join('always()'), [], p, names, at)),
    ...post.success.map((s) => writeStep(s, `${name} (on success)`, join('success()'), [], p, names, at)),
    ...post.failure.map((s) => writeStep(s, `${name} (on failure)`, join('failure()'), [], p, names, at)),
  ]
}

/** Artifact names must differ within a run: the first is <pipeline>-artifacts, which other workflows download. */
const nth = (base: string, n: number) => (n > 1 ? `${base}-${n}` : base)

/** The folder all the paths are in, if they share one: upload-artifact leaves it out of the artifact. */
export function sharedDir(paths: string[]): string | undefined {
  const dirs = paths.map((x) => x.split('/').slice(0, -1))
  const first = dirs[0] ?? []
  let n = 0
  while (n < first.length && !/[*?[]/.test(first[n]) && dirs.every((d) => d[n] === first[n])) n++
  return n ? first.slice(0, n).join('/') : undefined
}

function writeStep(s: Step, name: string, cond: string | undefined, groupEnv: Variable[], p: Pipeline, names: Names, at: LibraryAt): Yaml {
  const common: { [k: string]: Yaml | undefined } = { name, ...(cond ? { if: cond } : {}) }
  switch (s.kind) {
    case 'script':
    case 'database': {
      const vars = [...groupEnv, ...(s.env ?? [])]
      return {
        ...common,
        ...(s.kind === 'database' ? { '#': `Deploys the database (${s.tool}).` } : {}),
        ...(s.shell !== 'sh' ? { shell: s.shell === 'bat' ? 'cmd' : 'pwsh' } : {}),
        ...(s.dir ? { 'working-directory': s.dir } : {}),
        ...(vars.length ? { env: Object.fromEntries(vars.map((v) => [v.name, varValue(v, p)])) } : {}),
        ...(s.timeout ? { 'timeout-minutes': s.timeout } : {}),
        run: s.text,
      }
    }
    case 'artifact':
      return { ...common, uses: ACTIONS.upload, with: { name: nth(`${p.name}-artifacts`, ++names.artifacts), path: s.paths.join('\n') } }
    case 'test-results':
      // GitHub has no test report of its own: the results are kept with the run.
      return { ...common, '#': 'Test results (JUnit XML), kept with the run. A test report action from the Marketplace can show them.', uses: ACTIONS.upload, with: { name: nth(`${p.name}-test-results`, ++names.tests), path: s.paths.join('\n'), 'if-no-files-found': 'warn' } }
    case 'download': {
      const dir = sharedDir(s.paths)
      return {
        ...common,
        '#': `The artifacts of the last successful run of ${s.from}.`,
        // GH_REPO: gh finds the repository without a checkout, from any folder.
        env: { GH_TOKEN: '${{ github.token }}', GH_REPO: '${{ github.repository }}' },
        run: [`run=$(gh run list --workflow ${s.from}.yml --status success --limit 1 --json databaseId --jq '.[0].databaseId')`, `gh run download "$run" --name ${s.from}-artifacts${dir ? ` --dir ${dir}` : ''}`].join('\n'),
      }
    }
    case 'library':
    case 'unknown':
      // A library step that runs whole jobs needs a job of its own (callOf): here it is a to-do.
      // The stage's variables go on the step: its inputs (env.X) and the action's scripts read them.
      if (s.kind === 'library' && s.shape === 'steps') {
        return {
          name: s.step,
          ...(cond ? { if: cond } : {}),
          uses: `${location(at, s.library)}/.github/actions/${s.step}@${s.ref}`,
          ...(groupEnv.length ? { env: Object.fromEntries(groupEnv.map((v) => [v.name, varValue(v, p)])) } : {}),
          ...withOf(s.inputs, secretsOf(s.steps), p, true),
        }
      }
      return {
        '#': `Not converted (${fileOf(s, p)} line ${s.line}); do this by hand, then remove this step:\n${s.original}`,
        name: `${name}: not converted yet`,
        ...(cond ? { if: cond } : {}),
        run: `echo "Not converted from ${fileOf(s, p)} line ${s.line}: see the comment above this step in the workflow file." && exit 1`,
      }
  }
}

/** The secrets steps (and variables) use, by their names on GitHub. */
function secretsOf(steps: Step[], vars: Variable[] = []): string[] {
  const all = [...vars, ...steps.flatMap((s) => (s.kind === 'script' || s.kind === 'database' ? (s.env ?? []) : []))]
  return [...new Set(all.flatMap((v) => ('secret' in v.value ? [v.value.secret] : [])))]
}

/**
 * A library call's inputs, and the secrets its action needs passed in: `with:`, when there are any.
 * env: whether the call may read env (a step may, a job that calls a workflow is blocked before).
 */
function withOf(inputs: Variable[], secrets: string[], p: Pipeline, env: boolean): { with?: Yaml } {
  const value = (v: Variable) => ('text' in v.value ? (inputText(v.value.text, p, env) ?? v.value.text) : varValue(v, p))
  const w: { [k: string]: Yaml } = Object.fromEntries(inputs.map((v) => [v.name, value(v)]))
  for (const x of secrets) w[x] = `\${{ secrets.${x} }}`
  return Object.keys(w).length ? { with: w } : {}
}

const SHELL = { sh: 'bash', bat: 'cmd', powershell: 'pwsh' } as const

/**
 * A library step that runs steps, as a composite action (.github/actions/<step>/action.yml). It
 * runs in the caller's job, after the caller's checkout. An action cannot read secrets: each one
 * is an input, which the call passes in.
 */
function writeAction(p: Pipeline, at: LibraryAt): string {
  const secrets = secretsOf(p.jobs.flatMap(jobSteps), [...p.env, ...p.jobs.flatMap((j) => j.groups.flatMap((g) => g.env))])
  const inputs: { [k: string]: Yaml } = {}
  for (const q of p.parameters) inputs[q.name] = { description: q.description ?? q.name, required: false, ...(q.default !== undefined ? { default: q.default } : {}) }
  for (const x of secrets) inputs[x] = { description: `The secret ${x}`, required: true }
  const names = { artifacts: 0, tests: 0 }
  const steps: Yaml[] = []
  for (const g of p.jobs.flatMap((j) => j.groups)) {
    const cond = g.when ? expression(g.when) : undefined
    for (const s of g.steps) steps.push(actionStep(s, g.name, cond, g.env, p, names, at))
  }
  return yaml({ name: p.shared!.step, ...(Object.keys(inputs).length ? { inputs } : {}), runs: { using: 'composite', steps } }, `Converted from ${p.path}.`)
}

/** A step of a composite action: every run step names its shell, and variables come from the inputs. */
function actionStep(s: Step, name: string, cond: string | undefined, groupEnv: Variable[], p: Pipeline, names: Names, at: LibraryAt): Yaml {
  if (s.kind !== 'script' && s.kind !== 'database') {
    const out = writeStep(s, name, cond, [], p, names, at) as { [k: string]: Yaml }
    return 'run' in out ? { ...out, shell: 'bash' } : out
  }
  const vars = [...p.env, ...groupEnv, ...(s.env ?? [])]
  const text = [s.text, ...vars.map((v) => ('text' in v.value ? v.value.text : ''))].join('\n')
  const env: { [k: string]: Yaml } = {}
  for (const q of p.parameters) if (refersTo(text, q.name)) env[q.name] = `\${{ inputs.${q.name} }}`
  for (const b of BUILT_INS) if (refersTo(text, b)) env[b] = BUILT_IN[b]
  for (const v of vars) env[v.name] = 'secret' in v.value ? `\${{ inputs.${v.value.secret} }}` : 'parameter' in v.value ? `\${{ inputs.${v.value.parameter} }}` : v.value.text
  return { name, ...(cond ? { if: cond } : {}), shell: SHELL[s.shell], ...(s.dir ? { 'working-directory': s.dir } : {}), run: s.text, ...(Object.keys(env).length ? { env } : {}) }
}

function runsOn(agent: Agent, windows: boolean, runner: RunnerFor): Yaml {
  if (agent.kind === 'label') return runner(agent.label) ?? ['self-hosted', agent.label]
  return windows ? 'windows-latest' : 'ubuntu-latest'
}

function varValue(v: Variable, p: Pipeline): string {
  if ('secret' in v.value) return `\${{ secrets.${v.value.secret} }}`
  if ('parameter' in v.value) {
    const name = v.value.parameter
    return paramRef(name, p.parameters.find((q) => q.name === name)?.default)
  }
  return v.value.text
}

/** On a push there are no inputs: fall back to the parameter's default. */
function paramRef(name: string, dflt: string | undefined): string {
  return dflt !== undefined && dflt !== '' ? `\${{ inputs.${name} || '${dflt.replace(/'/g, "''")}' }}` : `\${{ inputs.${name} }}`
}

const EVENT = { push: 'push', 'pull-request': 'pull_request', schedule: 'schedule', manual: 'workflow_dispatch', after: 'workflow_run' } as const

/** A condition as a GitHub expression. */
export function expression(c: Condition): string {
  if ('branch' in c) {
    const ref = 'github.ref_name'
    if (!/[*?]/.test(c.branch)) return `${ref} == '${c.branch}'`
    return `startsWith(${ref}, '${c.branch.replace(/\*+$/, '')}')` // the reader only passes 'prefix*'
  }
  if ('tag' in c) return "startsWith(github.ref, 'refs/tags/')"
  if ('pullRequest' in c) return "github.event_name == 'pull_request'"
  if ('event' in c) return `github.event_name == '${EVENT[c.event]}'`
  if ('not' in c) return `!(${expression(c.not)})`
  if ('all' in c) return c.all.length ? c.all.map((x) => `(${expression(x)})`).join(' && ') : 'true'
  if ('any' in c) return c.any.length ? c.any.map((x) => `(${expression(x)})`).join(' || ') : 'false'
  return 'true'
}
