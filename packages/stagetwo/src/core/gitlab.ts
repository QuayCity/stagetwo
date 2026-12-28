// The pipeline model as GitLab CI/CD. GitLab runs one file per project, .gitlab-ci.yml: with one
// pipeline that is the pipeline itself; with several, each is a child pipeline in
// .gitlab/ci/<name>.yml and .gitlab-ci.yml starts them all.
//
// Jenkins stages on one agent share a workspace and GitLab jobs do not, so such stages stay in one
// job (as in the other writers): each group of steps is one script entry, its condition a shell
// `if`. Post steps go to after_script, which runs whatever happened, and check $CI_JOB_STATUS.
// Windows runners run PowerShell, so jobs with bat or PowerShell steps are written in PowerShell.
//
// A shared library's steps are files of its project (.gitlab/templates/<step>.yml) with inputs: a
// job that only calls one includes it, the included job taking the caller's job name and stage.

import { BUILT_INS, fileOf, jobSteps, needsWindows, refersTo, scriptText, type Condition, type Job, type Note, type Pipeline, type Post, type Step, type Variable } from './model.ts'
import type { LibraryAt, RunnerFor } from './targets.ts'
import { yaml, type Yaml } from './yaml.ts'

/** Jenkins' variables in GitLab's words. */
const BUILT_IN: Record<(typeof BUILT_INS)[number], string> = {
  BRANCH_NAME: '$CI_COMMIT_REF_NAME',
  BUILD_NUMBER: '$CI_PIPELINE_IID',
  BUILD_ID: '$CI_PIPELINE_ID',
  BUILD_URL: '$CI_PIPELINE_URL',
  GIT_COMMIT: '$CI_COMMIT_SHA',
  GIT_BRANCH: '$CI_COMMIT_REF_NAME',
  WORKSPACE: '$CI_PROJECT_DIR',
  JOB_NAME: '$CI_PROJECT_NAME',
  CHANGE_ID: '$CI_MERGE_REQUEST_IID',
  TAG_NAME: '$CI_COMMIT_TAG',
}

/** Top-level keys of a GitLab file: never job names. */
const RESERVED = new Set(['image', 'services', 'stages', 'types', 'before_script', 'after_script', 'variables', 'cache', 'include', 'default', 'workflow', 'spec', 'pages'])
const jobKey = (id: string) => (RESERVED.has(id) ? `${id}-job` : id)

export const gitlab = {
  files(all: Pipeline[], runner: RunnerFor = () => undefined, at: LibraryAt = () => undefined) {
    const templates = all.flatMap((p) => (p.shared ? [{ path: templatePath(p.shared.step), text: writeTemplate(p, runner), pipelines: [p.path] }] : []))
    const ps = all.filter((p) => !p.shared)
    if (ps.length <= 1) return [...ps.map((p) => ({ path: '.gitlab-ci.yml', text: writeGitlab(p, runner, at), pipelines: [p.path] })), ...templates]
    const children = ps.map((p) => ({ path: `.gitlab/ci/${p.name}.yml`, text: writeGitlab(p, runner, at), pipelines: [p.path] }))
    const root: { [k: string]: Yaml } = {}
    const params = parameterVariables(ps.flatMap((p) => p.parameters))
    if (Object.keys(params).length) root.variables = params
    const names = new Set(ps.map((p) => p.name))
    for (const [i, p] of ps.entries()) {
      // A pipeline that started after another on Jenkins waits for that child pipeline here.
      const after = [...new Set(p.triggers.flatMap((t) => (t.kind === 'after' && names.has(t.pipeline) && t.pipeline !== p.name ? [jobKey(t.pipeline)] : [])))]
      root[jobKey(p.name)] = { ...(after.length ? { needs: after } : {}), trigger: { include: children[i].path, strategy: 'depend', forward: { pipeline_variables: true } } }
    }
    const text = yaml(root, `Converted from ${ps.map((p) => p.path).join(', ')}: each runs as a child pipeline.`)
    return [{ path: '.gitlab-ci.yml', text, pipelines: ps.map((p) => p.path) }, ...children, ...templates]
  },
  notes(p: Pipeline, all: Pipeline[]): Note[] {
    const notes: Note[] = p.triggers.flatMap((t) =>
      t.kind === 'schedule' ? [{ kind: 'trigger' as const, topic: 'pipeline-schedule', where: 'server' as const, what: `Create a pipeline schedule with the cron '${t.cron}' (Build, Pipeline schedules); the file cannot hold it.` }] : [],
    )
    // Only child pipelines of one .gitlab-ci.yml can wait for each other.
    const own = all.filter((q) => !q.shared)
    const together = own.length > 1
    for (const t of p.triggers) if (t.kind === 'after' && !(together && own.some((q) => q.name === t.pipeline))) notes.push({ kind: 'trigger', topic: 'upstream', where: 'file', what: `On Jenkins this pipeline starts when ${t.pipeline} finishes: start it from that pipeline, with a trigger job, or join them.`, ...(t.line ? { line: t.line } : {}) })
    for (const j of p.jobs) notes.push(...callNotes(j, p))
    // The jobs as written: library steps copied in, and not the included ones, which the library's file defines.
    const jobs = p.jobs.filter((j) => !callOf(j, p)).map((j) => expand(j, p).job)
    for (const s of jobs.flatMap(jobSteps)) if (s.kind === 'download') notes.push({ kind: 'other', topic: 'artifact-dependency', where: 'file', what: `The step takes the files of the last successful run of ${s.from}: fetch them with needs:project (GitLab Premium), or join the pipelines.`, line: s.line })
    for (const j of jobs) {
      if (j.approval) notes.push({ kind: 'other', topic: 'approval', where: 'server', what: `The job ${j.name} waits until someone starts it. To choose who may, protect the environment '${j.approval.environment}' (Operate, Environments; GitLab Premium).`, line: j.approval.line, subject: j.approval.environment })
      const limited = jobSteps(j).find((s) => (s.kind === 'script' || s.kind === 'database') && s.timeout)
      if (limited) notes.push({ kind: 'other', topic: 'timeout', where: 'file', what: `GitLab has no time limit per step: the limit on the steps of ${j.name} is left out. Set the job's timeout: if it matters.`, line: limited.line })
    }
    if (jobs.some((j) => !needsWindows(j) && (j.agent ?? p.agent).kind === 'any')) notes.push({ kind: 'runner', topic: 'image', where: 'file', what: "Jobs without an image run in the runner's default image: add an image: with the tools the scripts need." })
    if (jobs.some((j) => needsWindows(j) && (j.agent ?? p.agent).kind !== 'label')) notes.push({ kind: 'runner', topic: 'windows-runner', where: 'server', what: "Make a Windows runner available with the tag 'windows'." })
    if (jobs.some((j) => jobSteps(j).some((s) => (s.kind === 'script' || s.kind === 'database') && s.shell === 'bat'))) notes.push({ kind: 'other', topic: 'bat-in-powershell', where: 'file', what: 'The bat steps run in PowerShell on GitLab: check that their commands work there.' })
    return notes
  },
}

/** Parameters as variables the "Run pipeline" form shows, with their description and choices. */
function parameterVariables(params: Pipeline['parameters']): { [k: string]: Yaml } {
  const out: { [k: string]: Yaml } = {}
  for (const q of params) {
    out[q.name] = {
      value: q.default ?? '',
      ...(q.type === 'choice' ? { options: q.choices ?? [] } : q.type === 'boolean' ? { options: ['true', 'false'] } : {}),
      description: q.description ?? q.name,
    }
  }
  return out
}

/** at: where the project says each shared library lives on GitLab (OWNER/<library> until it does). */
export function writeGitlab(p: Pipeline, runner: RunnerFor = () => undefined, at: LibraryAt = () => undefined): string {
  const jobs = p.jobs.map((j) => ({ ...expand(j, p), call: callOf(j, p) }))
  const scripts = scriptText({ ...p, jobs: jobs.map((x) => x.job) })
  const variables: { [k: string]: Yaml } = parameterVariables(p.parameters)
  for (const b of BUILT_INS) if (refersTo(scripts, b) && !p.env.some((v) => v.name === b)) variables[b] = BUILT_IN[b]
  for (const v of p.env) variables[v.name] = value(v)

  const doc: { [k: string]: Yaml } = {}
  if (Object.keys(variables).length) doc.variables = variables
  const several = p.jobs.length > 1
  if (several) doc.stages = p.jobs.map((j) => j.id)
  // GitLab may include one file several times, with other inputs: each call names its own job.
  const include = jobs.flatMap(({ job, call }) => (call ? [{ project: at(call.library) ?? `OWNER/${call.library}`, ref: call.ref, file: templatePath(call.step), inputs: { job: jobKey(job.id), ...(several ? { stage: job.id } : {}), ...Object.fromEntries(call.inputs.map((v) => [v.name, inputValue(v, p)])) } }] : []))
  if (include.length) doc.include = include
  for (const { job, call, variables } of jobs) if (!call) doc[jobKey(job.id)] = writeJob(job, p, several, runner, variables)
  return yaml(doc, `Converted from ${p.path}.`)
}

const templatePath = (step: string) => `.gitlab/templates/${step}.yml`

/**
 * A library step as a file of its library (.gitlab/templates/<step>.yml), two documents: its inputs
 * (plus job and stage, which the caller sets), then its jobs, named and staged by those two. The
 * inputs reach the scripts as variables of each job: the file's own variables would become the
 * caller's, for all its jobs.
 */
function writeTemplate(p: Pipeline, runner: RunnerFor): string {
  const inputs: { [k: string]: Yaml } = { job: { default: p.shared!.step }, stage: { default: 'build' } }
  for (const q of p.parameters) inputs[q.name] = { default: q.default }
  const jobs = p.jobs.map((j) => expand(j, p))
  const scripts = scriptText({ ...p, jobs: jobs.map((x) => x.job) })
  const variables: Record<string, string> = {}
  for (const q of p.parameters) variables[q.name] = `$[[ inputs.${q.name} ]]`
  for (const b of BUILT_INS) if (refersTo(scripts, b) && !p.env.some((v) => v.name === b)) variables[b] = BUILT_IN[b]
  for (const v of p.env) variables[v.name] = value(v)
  const several = jobs.length > 1
  const name = (id: string) => (several ? `$[[ inputs.job ]]-${id}` : '$[[ inputs.job ]]')
  const doc: { [k: string]: Yaml } = {}
  for (const { job, variables: own } of jobs) {
    const written = writeJob(job, p, false, runner, { ...variables, ...own }) as { [k: string]: Yaml }
    doc[name(job.id)] = { stage: '$[[ inputs.stage ]]', ...(several && job.needs.length ? { needs: job.needs.map(name) } : {}), ...written }
  }
  return `${yaml({ spec: { inputs } })}---\n${yaml(doc, `Converted from ${p.path}.`)}`
}

type LibraryCall = Extract<Step, { kind: 'library' }>

/** The job's only step, when it calls a library step. */
function soleCall(job: Job): LibraryCall | undefined {
  const steps = jobSteps(job)
  const s = steps[0]
  return steps.length === 1 && s.kind === 'library' && job.groups.some((g) => g.steps.includes(s)) ? s : undefined
}

/**
 * Why that job cannot include the library's file, if it cannot, and what to do: the file defines the
 * included job, so the caller cannot give it rules, an approval, a time limit, its runner or the
 * stage's variables. The pipeline's variables and secrets do reach it, and so do other jobs' needs
 * (it has the caller's job name).
 */
function jobBlocked(job: Job, call: LibraryCall, p: Pipeline): [string, string] | undefined {
  if (p.shared) return ['is included from a pipeline, not from the file of another library step', 'call it from the pipeline']
  const group = job.groups.find((g) => g.steps.includes(call))!
  if (job.when || group.when) return ["cannot have the rules of the caller's job", 'put the condition in the library step']
  if (job.approval || job.timeout) return ['cannot have an approval or a time limit', 'move them into the library step']
  const agent = job.agent ?? p.agent
  if (agent.kind !== 'any') return [`runs on the library's image and tags, not on ${agent.kind === 'label' ? `the runner '${agent.label}'` : `the image ${agent.image}`}`, 'set it in the library step']
  if (group.env.length) return ['does not get the variables of the stage', 'pass them as inputs of the library step']
  return undefined
}

/** A job that includes the library's file: its only step is the call, and nothing blocks it. */
function callOf(job: Job, p: Pipeline): LibraryCall | undefined {
  const call = soleCall(job)
  return call && !jobBlocked(job, call, p) ? call : undefined
}

/**
 * A job as GitLab writes it, unless it is an include: the library steps of the 'steps' shape copied
 * in. Their inputs are the job's variables, or the copied steps' own where a job variable would
 * change what other steps read (a variable of the pipeline or a stage, another call's value) or
 * could not read the value (it names a variable of the stage).
 */
function expand(job: Job, p: Pipeline): { job: Job; variables: Record<string, string> } {
  const variables: Record<string, string> = {}
  if (callOf(job, p)) return { job, variables }
  const taken = new Set([...p.parameters.map((q) => q.name), ...p.env.map((v) => v.name), ...job.groups.flatMap((g) => g.env.map((v) => v.name))])
  const copy = (list: Step[], env: Variable[]): Step[] =>
    list.flatMap((s) => {
      if (s.kind !== 'library' || s.shape !== 'steps') return [s]
      const own: Variable[] = []
      for (const v of s.inputs) {
        const text = inputValue(v, p)
        if (taken.has(v.name) || env.some((e) => refersTo(text, e.name)) || (v.name in variables && variables[v.name] !== text)) own.push({ name: v.name, value: { text } })
        else variables[v.name] = text
      }
      return own.length ? s.steps.map((x) => (x.kind === 'script' || x.kind === 'database' ? { ...x, env: [...own, ...(x.env ?? [])] } : x)) : s.steps
    })
  const post = (x: Post): Post => ({ always: copy(x.always, []), success: copy(x.success, []), failure: copy(x.failure, []) })
  return { job: { ...job, groups: job.groups.map((g) => ({ ...g, steps: copy(g.steps, g.env), post: post(g.post) })), post: post(job.post) }, variables }
}

/** The library calls of a job that is not an include: copied in, or left as to-dos, and why. */
function callNotes(job: Job, p: Pipeline): Note[] {
  if (callOf(job, p)) return []
  const sole = soleCall(job)
  const blocked = sole && jobBlocked(job, sole, p)
  const note = (topic: string, what: string, line: number): Note => ({ kind: 'shared-library', topic, where: 'file', what, line })
  const copied = jobSteps(job).flatMap((s) =>
    s.kind === 'library' && s.shape === 'steps'
      ? [note('library-inline', s === sole && blocked ? `On GitLab '${s.step}' would be a job included from the library's file, which ${blocked[0]}: its steps are copied into this job instead.` : `On GitLab a library step can only be included as a whole job: '${s.step}' is copied into this job. Move it into a job of its own to call the shared file.`, s.line)]
      : [],
  )
  // What is left as a to-do: library steps that run whole jobs, and calls inside the copied steps.
  const left = jobSteps(expand(job, p).job).flatMap((s) => {
    if (s.kind !== 'library') return []
    if (s === sole && blocked) return [note('library-call', `The library step '${s.step}' runs whole jobs, so on GitLab its job is included from the library's file, which ${blocked.join(': ')}.`, s.line)]
    if (s.shape === 'jobs') return [note('library-call', `The library step '${s.step}' runs whole jobs, so on GitLab it is included as jobs of their own, which can only take the place of a job: move it into a job of its own.`, s.line)]
    return [note('library-call', `The library step '${s.step}' is called by a library step copied into this job: copy its steps in by hand.`, s.line)]
  })
  return [...copied, ...left]
}

/**
 * A library call's input as GitLab passes it: a parameter as its variable, a server variable as
 * GitLab's. Any other variable stays $X, which GitLab fills in when the job runs (an included job's
 * variables are expanded too).
 */
function inputValue(v: Variable, p: Pipeline): string {
  if (!('text' in v.value)) return value(v)
  return v.value.text.replace(/\$\{(\w+)\}|\$(\w+)/g, (m, braced: string | undefined, bare: string | undefined) => {
    const name = (braced ?? bare)!
    if (!(BUILT_INS as readonly string[]).includes(name) || p.env.some((x) => x.name === name)) return m
    const built = BUILT_IN[name as (typeof BUILT_INS)[number]]
    return braced ? `\${${built.slice(1)}}` : built
  })
}

type Dialect = 'sh' | 'ps'

/** variables: the job's own, the inputs of the library steps copied in. */
function writeJob(job: Job, p: Pipeline, several: boolean, runner: RunnerFor, variables: Record<string, string> = {}): Yaml {
  const agent = job.agent ?? p.agent
  const d: Dialect = needsWindows(job) ? 'ps' : 'sh'
  const unknown = jobSteps(job).filter((s) => s.kind === 'unknown' || s.kind === 'library' || s.kind === 'download')
  const out: { [k: string]: Yaml } = {}
  const original = (s: Step) => (s.kind === 'unknown' || s.kind === 'library' ? s.original : s.kind === 'download' ? `the artifacts of the last successful run of ${s.from}: ${s.paths.join(', ')}` : '')
  if (unknown.length) out['#'] = [...unknown.map((s) => `Not converted (${fileOf(s, p)} line ${s.line}):\n${original(s)}`), 'Do these by hand, then remove their lines from the script.'].join('\n')
  if (several) {
    out.stage = job.id
    // An included library step that runs whole jobs names them itself: a job that waits for one
    // waits for all the stages before its own instead, as a job without needs does.
    if (job.needs.length && !job.needs.some((n) => p.jobs.some((j) => j.id === n && callOf(j, p)?.shape === 'jobs'))) out.needs = job.needs.map(jobKey)
  }
  // Readers only give whole jobs conditions GitLab's rules can say (what started the pipeline).
  const when = job.when ? rule(job.when) : undefined
  // An approval: the job waits until someone starts it, and the pipeline waits with it.
  const manual = job.approval ? { when: 'manual' } : {}
  if (when) out.rules = [{ if: when, ...manual }]
  else if (job.approval) out.when = 'manual'
  if (job.approval) {
    out.allow_failure = false
    out.environment = job.approval.environment
  }
  if (job.timeout) out.timeout = `${job.timeout} minutes`
  if (agent.kind === 'image') out.image = agent.image
  if (agent.kind === 'label') out.tags = [runner(agent.label) ?? agent.label]
  else if (d === 'ps') out.tags = ['windows']
  if (Object.keys(variables).length) out.variables = variables

  const script: string[] = []
  const after: string[] = []
  const artifacts: string[] = []
  const tests: string[] = []
  const files = { artifacts, tests }
  for (const g of job.groups) {
    const body = g.steps.flatMap((s) => stepLines(s, p, d, files))
    if (body.length) script.push(block(`${g.name}${g.when ? ' (only when the condition holds)' : ''}`, withEnv(g.env, body, d), g.when ? shellTest(g.when, d) : undefined, d))
    after.push(...postEntries(g.post, g.name, p, d, files, g.when))
  }
  after.push(...postEntries(job.post, 'After', p, d, files))
  out.script = script.length ? script : [d === 'ps' ? "Write-Output 'Nothing to run'" : "echo 'Nothing to run'"]
  if (after.length) out.after_script = after
  // Test results are a JUnit report: GitLab shows them in the pipeline and in merge requests.
  if (artifacts.length || tests.length) out.artifacts = { ...(tests.length ? { when: 'always' } : {}), ...(artifacts.length ? { paths: artifacts } : {}), ...(tests.length ? { reports: { junit: tests } } : {}) }
  return out
}

type Files = { artifacts: string[]; tests: string[] }

function postEntries(post: Post, name: string, p: Pipeline, d: Dialect, files: Files, when?: Condition): string[] {
  const status = (s: string) => (d === 'ps' ? `$env:CI_JOB_STATUS -eq '${s}'` : `[ "$CI_JOB_STATUS" = "${s}" ]`)
  const entry = (steps: Step[], label: string, on?: string): string[] => {
    const body = steps.flatMap((s) => stepLines(s, p, d, files))
    if (!body.length) return []
    const conds = [on, when ? shellTest(when, d) : undefined].filter((c): c is string => !!c)
    return [block(`${name} (${label})`, body, conds.length ? join(conds, d === 'ps' ? '-and' : '&&', d) : undefined, d)]
  }
  return [...entry(post.always, 'always'), ...entry(post.success, 'on success', status('success')), ...entry(post.failure, 'on failure', status('failed'))]
}

/** A step as script lines; artifact and test result steps add to the job's artifacts instead. */
function stepLines(s: Step, p: Pipeline, d: Dialect, files: Files): string[] {
  switch (s.kind) {
    case 'script':
    case 'database': {
      const text = s.shell === 'bat' ? s.text.replace(/%(\w+)%/g, '$env:$1') : s.text
      let lines = [...(s.kind === 'database' ? [`# Deploys the database (${s.tool})`] : []), ...text.split('\n')]
      if (s.env?.length) lines = withEnv(s.env, lines, d)
      if (s.dir) lines = d === 'ps' ? [`Push-Location '${s.dir}'`, ...lines, 'Pop-Location'] : ['(', `  cd '${s.dir}'`, ...lines.map((l) => `  ${l}`), ')']
      return lines
    }
    case 'artifact':
      files.artifacts.push(...s.paths.filter((x) => !files.artifacts.includes(x)))
      return []
    case 'test-results':
      files.tests.push(...s.paths.filter((x) => !files.tests.includes(x)))
      return []
    case 'download':
    case 'library':
    case 'unknown':
      return [`${d === 'ps' ? 'Write-Output' : 'echo'} "Not converted from ${fileOf(s, p)} line ${s.line}: see the comment above this job."${d === 'ps' ? '; exit 1' : ' && exit 1'}`]
  }
}

/** Variables for a few steps only: set inside a subshell (sh) or set and cleared (PowerShell). */
function withEnv(all: Variable[], lines: string[], d: Dialect): string[] {
  // X = $X is a CI/CD variable already (a secret, a parameter): setting it, and on Windows
  // clearing it afterwards, would only lose it for the steps after.
  const vars = all.filter((v) => value(v) !== `$${v.name}`)
  if (!vars.length) return lines
  if (d === 'ps') return [...vars.map((v) => `$env:${v.name} = "${value(v).replace(/\$(?!env:)(\w+)/g, '$env:$1')}"`), ...lines, ...vars.map((v) => `Remove-Item Env:${v.name}`)]
  return ['(', ...vars.map((v) => `  export ${v.name}="${value(v)}"`), ...lines.map((l) => `  ${l}`), ')']
}

/** One script entry: a comment with the group's name, its lines, inside an `if` when it has a condition. */
function block(name: string, lines: string[], cond: string | undefined, d: Dialect): string {
  const body = cond ? (d === 'ps' ? [`if (${cond}) {`, ...lines.map((l) => `  ${l}`), '}'] : [`if ${cond}; then`, ...lines.map((l) => `  ${l}`), 'fi']) : lines
  return [`# ${name}`, ...body].join('\n')
}

const join = (conds: string[], op: string, d: Dialect) => (conds.length === 1 ? conds[0] : conds.map((c) => (d === 'ps' ? `(${c})` : `{ ${c}; }`)).join(` ${op} `))

/** What GitLab calls each kind of trigger in $CI_PIPELINE_SOURCE ('web': run from the Run pipeline page). */
const SOURCE = { push: 'push', 'pull-request': 'merge_request_event', schedule: 'schedule', manual: 'web', after: 'parent_pipeline' } as const

/**
 * A condition as a `rules: if:` expression, for whole jobs. GitLab's expressions cannot negate a
 * group, so `not` is pushed down to the comparisons; undefined when that is not possible.
 */
export function rule(c: Condition, negate = false): string | undefined {
  const eq = negate ? '!=' : '=='
  if ('branch' in c) {
    if (!/[*?]/.test(c.branch)) return `$CI_COMMIT_BRANCH ${eq} "${c.branch}"`
    const prefix = c.branch.replace(/\*+$/, '').replace(/[/.+()[\]{}^$|\\]/g, '\\$&')
    return `$CI_COMMIT_BRANCH ${negate ? '!~' : '=~'} /^${prefix}/`
  }
  if ('tag' in c) return `$CI_COMMIT_TAG ${negate ? '==' : '!='} null`
  if ('pullRequest' in c) return `$CI_PIPELINE_SOURCE ${eq} "merge_request_event"`
  if ('event' in c) return `$CI_PIPELINE_SOURCE ${eq} "${SOURCE[c.event]}"`
  if ('not' in c) return rule(c.not, !negate)
  const list = 'all' in c ? c.all : 'any' in c ? c.any : undefined
  if (!list) return undefined
  // De Morgan: not(a and b) is (not a) or (not b).
  const and = 'all' in c !== negate
  const parts = list.map((x) => rule(x, negate))
  if (parts.some((p) => p === undefined)) return undefined
  if (!parts.length) return and ? '$CI_PIPELINE_SOURCE' : undefined
  return parts.length === 1 ? parts[0] : parts.map((p) => `(${p})`).join(and ? ' && ' : ' || ')
}

/** A condition as a shell test: POSIX sh, or PowerShell on Windows runners. */
export function shellTest(c: Condition, d: Dialect): string {
  const ps = d === 'ps'
  if ('branch' in c) {
    const glob = /[*?]/.test(c.branch)
    if (ps) return `$env:CI_COMMIT_BRANCH ${glob ? '-like' : '-eq'} '${c.branch}'`
    return glob ? `case "\${CI_COMMIT_BRANCH:-}" in ${c.branch}) true ;; *) false ;; esac` : `[ "\${CI_COMMIT_BRANCH:-}" = "${c.branch}" ]`
  }
  if ('tag' in c) return ps ? '$env:CI_COMMIT_TAG' : '[ -n "${CI_COMMIT_TAG:-}" ]'
  if ('pullRequest' in c) return ps ? '$env:CI_MERGE_REQUEST_IID' : '[ -n "${CI_MERGE_REQUEST_IID:-}" ]'
  if ('event' in c) return ps ? `$env:CI_PIPELINE_SOURCE -eq '${SOURCE[c.event]}'` : `[ "\${CI_PIPELINE_SOURCE:-}" = "${SOURCE[c.event]}" ]`
  if ('not' in c) return ps ? `-not (${shellTest(c.not, d)})` : `! { ${shellTest(c.not, d)}; }`
  if ('all' in c) return c.all.length ? join(c.all.map((x) => shellTest(x, d)), ps ? '-and' : '&&', d) : ps ? '$true' : 'true'
  if ('any' in c) return c.any.length ? join(c.any.map((x) => shellTest(x, d)), ps ? '-or' : '||', d) : ps ? '$false' : 'false'
  return ps ? '$true' : 'true'
}

/** A variable's value as GitLab expands it: secrets are CI/CD variables named after the credential. */
function value(v: Variable): string {
  if ('secret' in v.value) return `$${v.value.secret}`
  if ('parameter' in v.value) return `$${v.value.parameter}`
  return v.value.text
}
