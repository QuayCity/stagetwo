// The pipeline model: what every reader (jenkins.ts, later teamcity.ts) returns and every writer
// (github.ts, later azure.ts and gitlab.ts) takes. Nothing in it belongs to one platform: the
// platform words (stage, buildType, job) stay in the readers and writers.
//
// Scripts are kept as shell text in which every variable is a plain environment variable ($X in
// sh, %X% in bat, $env:X in PowerShell). Readers turn their own references into that form; writers
// define the variables a script uses (built-ins, parameters, secrets) as environment variables of
// the job. That way script text is never rewritten for a target.

import type { DatabaseTool } from './scan.ts'

export type Source = 'jenkins' | 'teamcity'
export type Shell = 'sh' | 'bat' | 'powershell'

/**
 * The CI server's own variables, by the names scripts use for them (Jenkins' names; readers of
 * other sources map theirs to these). Writers define the ones a script uses for their platform.
 */
export const BUILT_INS = ['BRANCH_NAME', 'BUILD_NUMBER', 'BUILD_ID', 'BUILD_URL', 'GIT_COMMIT', 'GIT_BRANCH', 'WORKSPACE', 'JOB_NAME', 'CHANGE_ID', 'TAG_NAME'] as const

/** A credential's id as a secret name every target accepts: 'shop-db-url' -> SHOP_DB_URL. */
export const secretName = (id: string) => id.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'SECRET'

/**
 * Names the project chose (stagetwo.toml [secrets]): a credential's id -> its secret's name. And
 * the steps of the project's shared libraries, for the calls to them, and where the repositories of
 * libraries a fetched server lists are, for those not in the project.
 */
export type Names = { secrets?: Record<string, string>; libraries?: LibraryStep[]; libraryUrls?: Record<string, string> }

/** The name a credential's secret gets: the project's choice, else made from its id. */
export const secretFor = (names: Names | undefined, id: string) => names?.secrets?.[id] ?? secretName(id)

export type Pipeline = {
  /** the source file, relative to the repository, forward slashes */
  path: string
  source: Source
  /** a short name for the output file and the workflow: 'shop', 'release' */
  name: string
  triggers: Trigger[]
  parameters: Parameter[]
  /** pipeline-wide variables, in source order */
  env: Variable[]
  agent: Agent
  jobs: Job[]
  /** what could not be carried over, and where to fix it */
  notes: Note[]
  /** pipelines this one starts when it succeeds, by name: load() turns them into their 'after' triggers */
  starts?: { pipeline: string; line: number }[]
  /** set when this is a shared library's step rather than a pipeline of its own */
  shared?: Shared
}

export type Job = {
  /** stable, slugged from the name: 'build', 'migrate-database' */
  id: string
  name: string
  needs: string[]
  agent?: Agent
  /** when the whole job runs: TeamCity build types each have their own triggers */
  when?: Condition
  /** Jenkins stages inside one job keep their names here */
  groups: StepGroup[]
  /** steps after all the others, by outcome */
  post: Post
  /** minutes the whole job may take */
  timeout?: number
  /** someone approves the job before it runs: on the platform, an environment that asks for it */
  approval?: { environment: string; line: number }
}

export type StepGroup = { name: string; when?: Condition; env: Variable[]; steps: Step[]; post: Post }

export type Post = { always: Step[]; success: Step[]; failure: Step[] }

export type Step =
  /** timeout: minutes the step may take */
  | { kind: 'script'; shell: Shell; text: string; dir?: string; env?: Variable[]; timeout?: number; line: number }
  /** a script that deploys a database: written as a script today, a first-class step later */
  | { kind: 'database'; tool: DatabaseTool; shell: Shell; text: string; dir?: string; env?: Variable[]; timeout?: number; line: number }
  | { kind: 'artifact'; paths: string[]; line: number }
  /** JUnit XML files to publish as the run's test results */
  | { kind: 'test-results'; paths: string[]; line: number }
  /** the artifacts of the last successful run of another pipeline (by name), into the workspace */
  | { kind: 'download'; from: string; paths: string[]; line: number }
  /**
   * kept verbatim: the writer puts a marker in its place, and the reader adds a note. file: the one
   * it is in when that is not the pipeline's own (a library step's, copied into its caller)
   */
  | { kind: 'unknown'; original: string; line: number; file?: string }
  /**
   * a call to a shared library's step at version ref; inputs by the step's input names, steps are
   * the library step's own (for the 'steps' shape). original: the call, as the source has it
   */
  | { kind: 'library'; library: string; step: string; ref: string; shape: SharedShape; inputs: Variable[]; steps: Step[]; original: string; line: number }

/** secret: the secret's name on the new platform (already chosen: see secretFor) */
export type Variable = { name: string; value: { text: string } | { secret: string } | { parameter: string } }

export type Agent = { kind: 'any' } | { kind: 'label'; label: string } | { kind: 'image'; image: string }

export type Condition =
  /** a glob over the branch name: 'main', 'release/*' */
  | { branch: string }
  | { tag: true }
  | { pullRequest: true }
  /** what started the run: a push, a pull request, the schedule, or someone by hand */
  | { event: Trigger['kind'] }
  | { not: Condition }
  | { all: Condition[] }
  | { any: Condition[] }
  /** an expression that could not be read: kept for the note */
  | { raw: string }

export type Trigger =
  | { kind: 'push'; branches: string[] }
  | { kind: 'pull-request'; branches: string[] }
  /** five-field cron, UTC */
  | { kind: 'schedule'; cron: string }
  | { kind: 'manual' }
  /** when another pipeline (by name) has finished successfully */
  | { kind: 'after'; pipeline: string; line?: number }

export type Parameter = { name: string; type: 'string' | 'boolean' | 'choice'; default?: string; choices?: string[]; description?: string }

export type NoteKind = 'secret' | 'runner' | 'trigger' | 'plugin' | 'condition' | 'shared-library' | 'other'

export type Note = {
  kind: NoteKind
  /** what help.ts explains it with: 'secret', 'upstream', 'jenkins-step:input'… */
  topic?: string
  /** fix it in the written file, or set it up on the new platform */
  where: 'file' | 'server'
  /** one plain sentence: what to do */
  what: string
  line?: number
  /** what the note is about, as the source names it: the credential's id, the agent label */
  subject?: string
}

export const emptyPost = (): Post => ({ always: [], success: [], failure: [] })

/** 'Migrate database' -> 'migrate-database'; never empty. */
export function slug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'pipeline'
  )
}

/** The file a step is in, for its marker: a library step's own, for one copied into a caller. */
export const fileOf = (s: Step, p: Pipeline) => (s.kind === 'unknown' && s.file) || p.path

/** Every step of a job in the order it runs, post steps last. */
export function jobSteps(job: Job): Step[] {
  const all = (p: Post) => [...p.always, ...p.success, ...p.failure]
  return [...job.groups.flatMap((g) => [...g.steps, ...all(g.post)]), ...all(job.post)]
}

export type Status = 'converted' | 'partial' | 'manual'

export type Effort = 'groovy' | 'plugin' | 'setup'

/**
 * How much work a note is: code to rewrite by hand (Groovy, or a plugin step StageTwo did not
 * convert), or something quick to set up. The overview, its HTML page and the app all count with it.
 */
export function effort(n: Note): Effort {
  // a library step copied in is converted: only its place to look at
  if (n.topic === 'groovy' || (n.kind === 'shared-library' && n.topic !== 'library-inline') || n.kind === 'condition') return 'groovy'
  const t = n.topic ?? ''
  if ((n.kind === 'plugin' && t.startsWith('jenkins-step:')) || /^(jenkins-builder|jenkins-publisher|teamcity-runner):/.test(t)) return 'plugin'
  return 'setup'
}

/**
 * converted: nothing to do by hand; partial: some steps or settings need a look; manual: no step
 * was converted. `extra`: the notes a writer adds for its own platform.
 */
export function status(p: Pipeline, extra: Note[] = []): Status {
  const steps = p.jobs.flatMap(jobSteps)
  const unknown = steps.filter((s) => s.kind === 'unknown').length
  if (steps.length && unknown === steps.length) return 'manual'
  return unknown || [...p.notes, ...extra].some((n) => n.where === 'file') ? 'partial' : 'converted'
}

/** Every script and variable value of a pipeline, to see which variables it refers to. */
export function scriptText(p: Pipeline): string {
  const values = (vars: Variable[] = []) => vars.map((v) => ('text' in v.value ? v.value.text : ''))
  return [
    ...p.jobs.flatMap((j) => j.groups.flatMap((g) => values(g.env))),
    ...p.jobs.flatMap(jobSteps).flatMap((s) => (s.kind === 'script' || s.kind === 'database' ? [s.text, ...values(s.env)] : [])),
    ...values(p.env),
  ].join('\n')
}

/** Whether a script refers to the variable: $X, ${X}, %X% or $env:X. */
export const refersTo = (text: string, name: string) => new RegExp(`\\$\\{?${name}\\b|%${name}%|\\$env:${name}\\b`).test(text)

/** Whether any step of the job runs on Windows only (bat or PowerShell). */
export const needsWindows = (job: Job) => jobSteps(job).some((s) => (s.kind === 'script' || s.kind === 'database') && s.shell !== 'sh')

/**
 * A Jenkins job name as written in another job (`build`, `../build`, `orders/build`, `/orders/build`)
 * as a full name, the way Jenkins finds it from the job `from`: a name with a folder in it is
 * already full, a plain name is next to `from`.
 */
export function jobRef(name: string, from?: string): string {
  const n = name.trim()
  if (n.startsWith('/')) return n.slice(1)
  if (n.includes('/') && !n.startsWith('.')) return n
  const parts = from?.split('/').slice(0, -1) ?? []
  for (const seg of n.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

/** Jenkins' time units, in minutes: timeout(time: 2, unit: 'HOURS'). */
export function minutes(time: number, unit = 'MINUTES'): number | undefined {
  const per: Record<string, number> = { NANOSECONDS: 1 / 6e10, MICROSECONDS: 1 / 6e7, MILLISECONDS: 1 / 60000, SECONDS: 1 / 60, MINUTES: 1, HOURS: 60, DAYS: 1440 }
  const f = per[unit.replace(/^.*\./, '').toUpperCase()]
  return f && time > 0 ? Math.max(1, Math.ceil(time * f)) : undefined
}

export type SharedShape = 'steps' | 'jobs'
/** A library step (vars/<step>.groovy): written as the platform's shared piece, called by other pipelines. */
/** map: its call() takes one Map (named arguments), not positional ones. */
export type Shared = { library: string; step: string; shape: SharedShape; map?: true }
/**
 * A step a library defines, for the readers: which library, its shape, its inputs and (to copy in
 * where a platform needs it) its steps, and the defaults of its inputs.
 */
export type LibraryStep = { library: string; step: string; shape: SharedShape; inputs: string[]; steps: Step[]; defaults?: Variable[]; version?: string; map?: true }
