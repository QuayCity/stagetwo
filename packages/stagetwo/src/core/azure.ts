// The pipeline model as an Azure DevOps pipeline: .azure-pipelines/<name>.yml, one per pipeline.
//
// Differences from GitHub that shape this file: secret variables are not environment variables
// until a step maps them (so every script step gets the secrets it may use in its `env`), job
// names allow letters, digits and underscores only, and conditions need succeeded() spelled out.
// A shared library's steps are templates (.azure-pipelines/templates/<step>.yml) of its repository.

import { BUILT_INS, fileOf, jobSteps, needsWindows, refersTo, scriptText, slug, type Agent, type Condition, type Job, type Note, type Pipeline, type Post, type Step, type Variable } from './model.ts'
import type { LibraryAt, RunnerFor } from './targets.ts'
import { yaml, type Yaml } from './yaml.ts'

/** Jenkins' variables in Azure DevOps' words (macros, filled in when the job runs). */
const BUILT_IN: Record<(typeof BUILT_INS)[number], string> = {
  BRANCH_NAME: '$(Build.SourceBranchName)',
  BUILD_NUMBER: '$(Build.BuildId)',
  BUILD_ID: '$(Build.BuildId)',
  BUILD_URL: '$(System.CollectionUri)$(System.TeamProject)/_build/results?buildId=$(Build.BuildId)',
  GIT_COMMIT: '$(Build.SourceVersion)',
  GIT_BRANCH: '$(Build.SourceBranchName)',
  WORKSPACE: '$(Build.SourcesDirectory)',
  JOB_NAME: '$(Build.DefinitionName)',
  CHANGE_ID: '$(System.PullRequest.PullRequestId)',
  TAG_NAME: '$(Build.SourceBranchName)',
}

/** A library step is a template of the library, by the step's name; a pipeline is a pipeline file. */
const file = (p: Pipeline) => (p.shared ? `.azure-pipelines/templates/${p.shared.step}.yml` : `.azure-pipelines/${p.name}.yml`)

export const azure = {
  files: (ps: Pipeline[], runner: RunnerFor = () => undefined, at: LibraryAt = () => undefined) =>
    ps.map((p) => ({ path: file(p), text: p.shared ? writeTemplate(p, runner) : writeAzure(p, runner, at), pipelines: [p.path] })),
  notes: (p: Pipeline): Note[] => [
    // a template is not a pipeline of its own: the pipelines that call it are
    ...(p.shared ? [] : [{ kind: 'other' as const, topic: 'create-pipeline', where: 'server' as const, what: `Create a pipeline in Azure DevOps from ${file(p)} (Pipelines, New pipeline, Existing Azure Pipelines YAML file).` }]),
    ...(p.triggers.some((t) => t.kind === 'pull-request') ? [{ kind: 'trigger' as const, topic: 'pull-request-policy', where: 'server' as const, what: 'For a repository in Azure Repos, pull request builds come from a build validation branch policy, not from the pr trigger in the file.' }] : []),
    ...p.jobs.flatMap((j) => (j.approval ? [{ kind: 'other' as const, topic: 'approval', where: 'server' as const, what: `Create the environment '${j.approval.environment}' (Pipelines, Environments) and add approvers under Approvals and checks: the job ${j.name} waits for them.`, line: j.approval.line, subject: j.approval.environment }] : [])),
    ...callNotes(p),
    // A download reads its pipeline resource, which only the pipeline that calls the template can declare.
    ...(p.shared ? p.jobs.flatMap(jobSteps).flatMap((s) => (s.kind === 'download' ? [{ kind: 'shared-library' as const, topic: 'library-download', where: 'file' as const, what: `A template cannot declare the pipeline resource ${alias(s.from)} that the download of ${s.from}'s artifacts reads: declare it in each pipeline that calls '${p.shared!.step}', or move the download there.`, line: s.line }] : [])) : []),
  ],
}

/** The library calls written as to-dos, and why each could not be a template. */
function callNotes(p: Pipeline): Note[] {
  const secrets = p.env.filter(isSecret)
  return p.jobs.flatMap((j) => {
    if (callOf(j, p)) return []
    const sole = soleCall(j)
    return walk(j, secrets, (s, _, condition, vars) => {
      if (s.kind !== 'library') return []
      const what = (s === sole && jobBlocked(j, sole, p)) || callBlocked(s, condition, vars, p)
      return what ? [{ kind: 'shared-library' as const, topic: 'library-call', where: 'file' as const, what, line: s.line }] : []
    })
  })
}

/** A pipeline resource's alias: letters, digits and underscores. */
const alias = (name: string) => name.replace(/[^A-Za-z0-9_]/g, '_')

/** Azure job names: letters, digits and underscores. */
const jobName = (id: string) => id.replace(/[^A-Za-z0-9_]/g, '_')

/** The pipeline's variables: its own, plus the parameters and Jenkins' variables any script refers to. */
function variablesOf(p: Pipeline): Record<string, string> {
  const scripts = scriptText(p)
  const variables: Record<string, string> = {}
  for (const q of p.parameters) if (refersTo(scripts, q.name)) variables[q.name] = paramRef(q.name, q.type)
  for (const b of BUILT_INS) if (refersTo(scripts, b) && !p.env.some((v) => v.name === b)) variables[b] = BUILT_IN[b]
  // Secrets cannot be pipeline variables in the file; they go to each step's env instead.
  for (const v of p.env) if (!isSecret(v)) variables[v.name] = value(v, p)
  return variables
}

const isSecret = (v: Variable) => 'secret' in v.value

/** at: where the project says each shared library lives on Azure DevOps (OWNER/<library> until it does). */
export function writeAzure(p: Pipeline, runner: RunnerFor = () => undefined, at: LibraryAt = () => undefined): string {
  const push = p.triggers.find((t) => t.kind === 'push')
  const pr = p.triggers.find((t) => t.kind === 'pull-request')
  const include = (branches: string[]) => ({ branches: { include: branches.length ? branches : ['*'] } })
  const schedules = p.triggers.flatMap((t) => (t.kind === 'schedule' ? [t.cron] : []))
  const variables = variablesOf(p)

  // Other pipelines this one starts after, or takes files from: pipeline resources, by their name.
  const resources = new Map<string, boolean>()
  for (const t of p.triggers) if (t.kind === 'after') resources.set(t.pipeline, true)
  for (const s of p.jobs.flatMap(jobSteps)) if (s.kind === 'download' && !resources.has(s.from)) resources.set(s.from, false)
  // The libraries it calls: repository resources, which its template references name.
  const repos = repositories(p)
  // ponytail: a ref that looks like a version is taken for a tag, any other for a branch; the version to-do says which it must be.
  const pipelines = [...resources].map(([name, trigger]) => ({ pipeline: alias(name), source: name, ...(trigger ? { trigger: true } : {}) }))
  const repositoryList = repos.map((r) => ({ repository: r.alias, type: 'git', name: at(r.library) ?? `OWNER/${r.library}`, ref: /^v?\d/.test(r.ref) ? `refs/tags/${r.ref}` : `refs/heads/${r.ref}` }))

  const ctx: Ctx = { artifacts: 0, alias: (library, ref) => repos.find((r) => r.library === library && r.ref === ref)!.alias }
  return yaml(
    {
      ...(resources.size || repos.length ? { resources: { ...(resources.size ? { pipelines } : {}), ...(repos.length ? { repositories: repositoryList } : {}) } } : {}),
      trigger: push ? include(push.branches) : 'none',
      pr: pr ? include(pr.branches) : 'none',
      ...(schedules.length ? { schedules: schedules.map((cron) => ({ cron, displayName: `Scheduled: ${cron}`, branches: { include: ['*'] }, always: true })) } : {}),
      ...(p.parameters.length
        ? {
            parameters: p.parameters.map((q) => ({
              name: q.name,
              displayName: q.description ?? q.name,
              type: q.type === 'boolean' ? 'boolean' : 'string',
              ...(q.default !== undefined ? { default: q.type === 'boolean' ? q.default === 'true' : q.default } : {}),
              ...(q.type === 'choice' ? { values: q.choices ?? [] } : {}),
            })),
          }
        : {}),
      ...(Object.keys(variables).length ? { variables } : {}),
      jobs: p.jobs.map((j) => {
        const call = callOf(j, p)
        return call ? { template: templatePath(call, ctx), ...parametersOf(call.inputs, [], p) } : writeJob(j, p, ctx, runner)
      }),
    },
    `Converted from ${p.path}.`,
  )
}

/** artifacts: how many the file has published so far; alias: the repository resource of a library at a ref. */
type Ctx = { artifacts: number; alias: (library: string, ref: string) => string }

type LibraryCall = Extract<Step, { kind: 'library' }>

/** The library repositories a pipeline calls, once per library and ref: the alias is the library's, with the ref when the file uses two. */
function repositories(p: Pipeline): { library: string; ref: string; alias: string }[] {
  const calls = p.jobs.flatMap(jobSteps).flatMap((s) => (s.kind === 'library' ? [s] : []))
  const out: { library: string; ref: string; alias: string }[] = []
  for (const s of calls) {
    if (out.some((r) => r.library === s.library && r.ref === s.ref)) continue
    const two = calls.some((c) => c.library === s.library && c.ref !== s.ref)
    out.push({ library: s.library, ref: s.ref, alias: slug(two ? `${s.library}-${s.ref}` : s.library) })
  }
  return out
}

/** From the root of the library's repository: a relative path would be read from the calling file's folder. */
const templatePath = (s: LibraryCall, ctx: Ctx) => `/.azure-pipelines/templates/${s.step}.yml@${ctx.alias(s.library, s.ref)}`

/** variables: set on the job, for a jobs template, which has none of its own. */
function writeJob(job: Job, p: Pipeline, ctx: Ctx, runner: RunnerFor, variables?: Record<string, string>): Yaml {
  const agent = job.agent ?? p.agent
  // An approval is a check on an environment, which only a deployment job asks for.
  const out: { [k: string]: Yaml } = job.approval ? { deployment: jobName(job.id), displayName: job.name } : { job: jobName(job.id), displayName: job.name }
  if (job.needs.length) out.dependsOn = job.needs.map(jobName)
  if (job.when) out.condition = `and(succeeded(), ${expression(job.when)})`
  out.pool = pool(agent, needsWindows(job), runner)
  if (agent.kind === 'image') out.container = agent.image
  if (job.timeout) out.timeoutInMinutes = job.timeout
  if (variables && Object.keys(variables).length) out.variables = variables
  // Pipeline-wide secrets, for every script step.
  const steps: Yaml[] = [{ checkout: 'self' }, ...stepsOf(job, p, p.env.filter(isSecret), ctx)]
  // A deployment job does not check out by itself: the steps start with checkout: self all the same.
  if (job.approval) {
    out.environment = job.approval.environment
    out.strategy = { runOnce: { deploy: { steps } } }
  } else out.steps = steps
  return out
}

/** A step's condition: the outcome it runs on, and the group's condition when there is one. */
const outcome = (on: string, cond?: string) => (cond ? `and(${on}, ${cond})` : on === 'succeeded()' ? undefined : on)

/**
 * Each step of a job with its display name, condition and variables (vars: for every step, plus
 * the group's for its steps), in the order it runs, post steps last.
 */
function walk<T>(job: Job, vars: Variable[], f: (s: Step, name: string, condition: string | undefined, vars: Variable[]) => T[]): T[] {
  const post = (x: Post, name: string, cond?: string): T[] => [
    ...x.always.flatMap((s) => f(s, `${name} (always)`, outcome('always()', cond), vars)),
    ...x.success.flatMap((s) => f(s, `${name} (on success)`, outcome('succeeded()', cond) ?? 'succeeded()', vars)),
    ...x.failure.flatMap((s) => f(s, `${name} (on failure)`, outcome('failed()', cond), vars)),
  ]
  const out: T[] = []
  for (const g of job.groups) {
    const cond = g.when ? expression(g.when) : undefined
    for (const s of g.steps) out.push(...f(s, g.name, outcome('succeeded()', cond), [...vars, ...g.env]))
    out.push(...post(g.post, g.name, cond))
  }
  return [...out, ...post(job.post, 'After')]
}

const stepsOf = (job: Job, p: Pipeline, vars: Variable[], ctx: Ctx): Yaml[] => walk(job, vars, (s, name, condition, v) => writeStep(s, name, condition, v, p, ctx))

/**
 * A library step as a template of its library: its inputs are the template's parameters. A
 * template has no variables of its own: a steps template (run in the caller's job, after its
 * checkout) gives them to each step's env, a jobs template to each job.
 */
function writeTemplate(p: Pipeline, runner: RunnerFor): string {
  const parameters = p.parameters.map((q) => ({ name: q.name, type: 'string', ...(q.default !== undefined ? { default: q.default } : {}) }))
  const variables = variablesOf(p)
  // a library's own calls are to-dos (callBlocked): it names no repositories
  const ctx: Ctx = { artifacts: 0, alias: () => '' }
  const vars = [...p.env.filter(isSecret), ...Object.entries(variables).map(([name, text]) => ({ name, value: { text } }))]
  // A template's jobs join the caller's: named after the step, they do not clash with its own (build).
  const step = p.shared!.step
  const jobs = p.jobs.map((j) => ({ ...j, id: `${step}-${j.id}`, needs: j.needs.map((n) => `${step}-${n}`) }))
  const body = p.shared!.shape === 'jobs' ? { jobs: jobs.map((j) => writeJob(j, p, ctx, runner, variables)) } : { steps: p.jobs.flatMap((j) => stepsOf(j, p, vars, ctx)) }
  return yaml({ ...(parameters.length ? { parameters } : {}), ...body }, `Converted from ${p.path}.`)
}

/** The job's only step, when it calls a library step that runs whole jobs. */
function soleCall(job: Job): LibraryCall | undefined {
  const steps = jobSteps(job)
  const s = steps[0]
  return steps.length === 1 && s.kind === 'library' && s.shape === 'jobs' && job.groups.some((g) => g.steps.includes(s)) ? s : undefined
}

/**
 * Why that job cannot be a jobs template, if it cannot: a template entry in jobs: takes parameters
 * only, so no condition, dependsOn, approval, time limit or variables.
 */
function jobBlocked(job: Job, call: LibraryCall, p: Pipeline): string | undefined {
  if (p.shared) return inLibrary(call)
  const lead = `The library step '${call.step}' runs whole jobs, so on Azure DevOps its job is a jobs template, which`
  if (job.when || job.needs.length || job.groups.some((g) => g.steps.includes(call) && g.when)) return `${lead} cannot have a condition or dependsOn: give the library's template parameters for them, or the call a job of its own.`
  // The template's jobs have names of their own: a job that waits for this one would wait for nothing.
  const after = p.jobs.filter((j) => j.needs.includes(job.id)).map((j) => j.name)
  if (after.length) return `${lead} names its jobs itself, so ${after.join(', ')} cannot wait for the job ${jobName(job.id)}: have ${after.length > 1 ? 'them' : 'it'} wait for the template's jobs.`
  if (job.approval || job.timeout) return `${lead} cannot have an approval or a time limit: move them into the library's template.`
  // Its jobs run on the library's agent: the stage's own would be dropped.
  const agent = job.agent ?? p.agent
  if (agent.kind !== 'any') return `${lead} runs on the library's agent, not on ${agent.kind === 'label' ? `the agent '${agent.label}'` : `the image ${agent.image}`}: set it in the library's template, or give the template a parameter for it.`
  if (p.env.some(isSecret) || job.groups.some((g) => g.env.length)) return `${lead} does not get the variables of the stage or the pipeline's secrets: pass them as inputs of the library step.`
  return undefined
}

/** A job that is a jobs template of a library step: its only step is the call, and nothing blocks it. */
function callOf(job: Job, p: Pipeline): LibraryCall | undefined {
  const call = soleCall(job)
  return call && !jobBlocked(job, call, p) ? call : undefined
}

const inLibrary = (s: LibraryCall) => `The library step '${s.step}' is called from a template of a library, which cannot name the repository of a library on Azure DevOps: call it from the pipeline, or copy its steps in.`

/**
 * Why a library call cannot be a template step here, if it cannot: a step that is a template has no
 * condition and no env, and a jobs template takes a job's place.
 */
function callBlocked(s: LibraryCall, condition: string | undefined, vars: Variable[], p: Pipeline): string | undefined {
  if (p.shared) return inLibrary(s)
  if (s.shape === 'jobs') return `The library step '${s.step}' runs whole jobs, so on Azure DevOps it is a jobs template, which can only take the place of a job of its own: move it into one.`
  const lead = `The library step '${s.step}' is a steps template on Azure DevOps, and a template step`
  if (condition && condition !== 'succeeded()') return `${lead} cannot have a condition: put the condition in the library's template, or the call in a stage without one.`
  // The template's steps see the pipeline's variables, not the stage's nor the secrets mapped in env.
  const text = s.steps.flatMap((x) => (x.kind === 'script' || x.kind === 'database' ? [x.text, ...(x.env ?? []).map((v) => ('text' in v.value ? v.value.text : ''))] : [])).join('\n')
  const read = vars.filter((v) => refersTo(text, v.name)).map((v) => v.name)
  if (read.length) return `${lead} gets no env, and the library reads ${read.join(', ')}: pass ${read.length > 1 ? 'them as inputs' : 'it as an input'} of the library step.`
  return undefined
}

/**
 * A library call's inputs as template parameters, when there are any. Variables they name ($X,
 * ${X}) become the parameter's template expression, the value of a variable of the step (secrets,
 * the stage's), the server variable's macro, or else the macro $(X) of a pipeline variable.
 */
function parametersOf(inputs: Variable[], vars: Variable[], p: Pipeline): { parameters?: Yaml } {
  const text = (t: string) =>
    t.replace(/\$\{(\w+)\}|\$(\w+)/g, (_, braced: string | undefined, bare: string | undefined) => {
      const name = (braced ?? bare)!
      const param = p.parameters.find((q) => q.name === name)
      if (param) return paramRef(name, param.type)
      const v = vars.find((x) => x.name === name)
      if (v) return value(v, p)
      if ((BUILT_INS as readonly string[]).includes(name) && !p.env.some((x) => x.name === name)) return BUILT_IN[name as (typeof BUILT_INS)[number]]
      return `$(${name})`
    })
  return inputs.length ? { parameters: Object.fromEntries(inputs.map((v) => [v.name, 'text' in v.value ? text(v.value.text) : value(v, p)])) } : {}
}

const SHELL = { sh: 'bash', bat: 'script', powershell: 'pwsh' } as const

function writeStep(s: Step, name: string, condition: string | undefined, vars: Variable[], p: Pipeline, ctx: Ctx): Yaml[] {
  const cond = condition ? { condition } : {}
  switch (s.kind) {
    case 'script':
    case 'database': {
      const env = [...vars, ...(s.env ?? [])]
      return [
        {
          ...(s.kind === 'database' ? { '#': `Deploys the database (${s.tool}).` } : {}),
          [SHELL[s.shell]]: s.text,
          displayName: name,
          ...cond,
          ...(s.dir ? { workingDirectory: s.dir } : {}),
          ...(env.length ? { env: Object.fromEntries(env.map((v) => [v.name, value(v, p)])) } : {}),
          ...(s.timeout ? { timeoutInMinutes: s.timeout } : {}),
        },
      ]
    }
    case 'test-results':
      return [{ task: 'PublishTestResults@2', displayName: name, ...cond, inputs: { testResultsFormat: 'JUnit', testResultsFiles: s.paths.join('\n'), failTaskOnMissingResultsFile: false } }]
    case 'download': {
      const r = `resources.pipeline.${alias(s.from)}`
      return [
        {
          '#': `The artifacts of the last successful run of ${s.from}.`,
          task: 'DownloadPipelineArtifact@2',
          displayName: name,
          ...cond,
          inputs: { buildType: 'specific', project: `$(${r}.projectID)`, definition: `$(${r}.pipelineID)`, buildVersionToDownload: 'specific', pipelineId: `$(${r}.runID)`, artifactName: `${s.from}-artifacts`, targetPath: '$(Build.SourcesDirectory)' },
        },
      ]
    }
    case 'artifact': {
      const n = ++ctx.artifacts
      const folder = `$(Build.ArtifactStagingDirectory)/${p.name}-${n}`
      return [
        { task: 'CopyFiles@2', displayName: name, ...cond, inputs: { Contents: s.paths.join('\n'), TargetFolder: folder } },
        { publish: folder, artifact: `${p.name}-artifacts${n > 1 ? `-${n}` : ''}`, displayName: `${name}: publish`, ...cond },
      ]
    }
    case 'library':
    case 'unknown':
      // A library step that runs whole jobs takes a job's place (callOf): here it is a to-do, as is a blocked call.
      if (s.kind === 'library' && !callBlocked(s, condition, vars, p)) return [{ template: templatePath(s, ctx), ...parametersOf(s.inputs, vars, p) }]
      return [
        {
          '#': `Not converted (${fileOf(s, p)} line ${s.line}); do this by hand, then remove this step:\n${s.original}`,
          script: `echo "Not converted from ${fileOf(s, p)} line ${s.line}: see the comment above this step in the pipeline file." && exit 1`,
          displayName: `${name}: not converted yet`,
          ...cond,
        },
      ]
  }
}

function pool(agent: Agent, windows: boolean, runner: RunnerFor): Yaml {
  if (agent.kind === 'label') {
    // A Microsoft-hosted image by its name (windows-latest), else an agent pool.
    const chosen = runner(agent.label)
    return chosen && /^(ubuntu|windows|macos|macOS)-/.test(chosen) ? { vmImage: chosen } : { name: chosen ?? agent.label }
  }
  return { vmImage: windows ? 'windows-latest' : 'ubuntu-latest' }
}

function value(v: Variable, p: Pipeline): string {
  if ('secret' in v.value) return `$(${v.value.secret})`
  if ('parameter' in v.value) {
    const name = v.value.parameter
    return paramRef(name, p.parameters.find((q) => q.name === name)?.type ?? 'string')
  }
  return v.value.text
}

/** Booleans render as True and False; Jenkins scripts expect true and false. */
const paramRef = (name: string, type: string) => (type === 'boolean' ? `\${{ lower(format('{0}', parameters.${name})) }}` : `\${{ parameters.${name} }}`)

const SOURCE = "variables['Build.SourceBranch']"
const REASON = { 'pull-request': 'PullRequest', schedule: 'Schedule', manual: 'Manual', after: 'ResourceTrigger' } as const

/** A condition as an Azure DevOps expression. */
export function expression(c: Condition): string {
  if ('branch' in c) {
    if (!/[*?]/.test(c.branch)) return `eq(${SOURCE}, 'refs/heads/${c.branch}')`
    return `startsWith(${SOURCE}, 'refs/heads/${c.branch.replace(/\*+$/, '')}')` // the reader only passes 'prefix*'
  }
  if ('tag' in c) return `startsWith(${SOURCE}, 'refs/tags/')`
  if ('pullRequest' in c) return "eq(variables['Build.Reason'], 'PullRequest')"
  if ('event' in c) return c.event === 'push' ? "in(variables['Build.Reason'], 'IndividualCI', 'BatchedCI')" : `eq(variables['Build.Reason'], '${REASON[c.event]}')`
  if ('not' in c) return `not(${expression(c.not)})`
  const many = (fn: string, list: Condition[], empty: string) => (list.length === 0 ? empty : list.length === 1 ? expression(list[0]) : `${fn}(${list.map(expression).join(', ')})`)
  if ('all' in c) return many('and', c.all, 'true')
  if ('any' in c) return many('or', c.any, 'false')
  return 'true'
}
