// Jenkinsfiles into the pipeline model. Declarative pipelines are read section by section; scripted
// ones as far as `node`, `stage` and the steps inside them go. Whatever is Groovy code rather than
// pipeline DSL becomes an `unknown` step with its source text, and a note with its line.

import { parse, str, type Args, type Node, type Value } from './groovy.ts'
import { BUILT_INS, emptyPost, jobRef, minutes, secretFor, secretName, slug, type LibraryStep, type Names, type Agent, type Condition, type Note, type Parameter, type Pipeline, type Post, type Shell, type Step, type StepGroup, type Trigger, type Variable } from './model.ts'
import { databaseTools } from './scan.ts'


/**
 * secrets: the model's secret id -> what it is, for the note. stage: the stage being read, for the
 * approvals (input) in it. job: the job's full name on the server, to find the jobs it names.
 */
type Ctx = {
  notes: Note[]
  secrets: Map<string, string>
  params: Set<string>
  secret: (id: string) => string
  job?: string
  stage?: string
  /** the stage's when: an approval in it was only asked when that held */
  stageWhen?: Node
  approvals: { stage?: string; line: number }[]
  /** options { timeout(…) }: minutes for every job */
  timeout?: number
  /** the steps of the shared libraries the file loads, by name, with the version it asks for */
  library: Map<string, { step: LibraryStep; ref: string }>
}

/** The version of a library a pipeline gets when @Library names none and the server has no default set. */
const DEFAULT_REF = 'main'

const body = (n: Node | undefined) => n?.body ?? []
const child = (n: Node | undefined, name: string) => body(n).find((c) => c.name === name)

/** The name of the output for a Jenkinsfile: `Jenkinsfile` -> the folder's name, `Jenkinsfile.release` -> release. */
export function pipelineName(file: string, repo: string): string {
  const base = file.split('/').at(-1)!
  const dir = file.split('/').at(-2)
  if (base.startsWith('Jenkinsfile.')) return slug(base.slice('Jenkinsfile.'.length))
  if (base.endsWith('.jenkinsfile')) return slug(base.slice(0, -'.jenkinsfile'.length))
  return slug(dir ?? repo)
}

/**
 * job: the full name of a job on the server whose script this is (config.xml): it names the pipeline,
 * and the job's own triggers count instead of a multibranch job's. library: the shared library
 * whose step this is, so its own steps need no @Library.
 */
export function readJenkins(text: string, file: string, repo: string, names?: Names, job?: string, library?: string): Pipeline {
  const nodes = parse(text)
  const ctx: Ctx = { notes: [], secrets: new Map(), params: new Set(), secret: (id) => secretFor(names, id), job, approvals: [], library: new Map() }
  const p: Pipeline = { path: file, source: 'jenkins', name: job ? slug(job) : pipelineName(file, repo), triggers: [], parameters: [], env: [], agent: { kind: 'any' }, jobs: [], notes: ctx.notes }

  // A step in two libraries is the one of the library listed last, as on Jenkins.
  const known = names?.libraries ?? []
  const uses = loads(nodes)
  for (const u of [...(library ? [{ name: library, ref: undefined }] : []), ...uses]) {
    for (const step of known) if (step.library === u.name) ctx.library.set(step.step, { step, ref: u.ref ?? step.version ?? DEFAULT_REF })
  }
  // one to-do per library, at its first @Library, with where the server says its repository is
  for (const [i, u] of uses.entries()) {
    const url = names?.libraryUrls?.[u.name]
    if (!known.some((s) => s.library === u.name) && uses.findIndex((x) => x.name === u.name) === i) ctx.notes.push({ kind: 'shared-library', topic: 'shared-library', where: 'file', what: `Add the repository of the shared library '${u.name}'${url ? ` (${url})` : ''} to the project: its steps are marked where they are used.`, line: u.line })
  }
  const pipeline = nodes.find((n) => n.name === 'pipeline')
  if (pipeline) readDeclarative(pipeline, p, ctx)
  else readScripted(nodes, p, ctx)
  if (ctx.timeout) for (const j of p.jobs) j.timeout = ctx.timeout
  // An approval belongs to the job its stage is in: a job of its own, or the one job.
  for (const a of ctx.approvals) {
    const j = p.jobs.find((x) => x.name === a.stage) ?? (p.jobs.length === 1 ? p.jobs[0] : undefined)
    if (j) j.approval ??= { environment: slug(a.stage ?? 'approval'), line: a.line }
  }

  // A Jenkinsfile runs on every push and pull request of a multibranch job; anything else is set on the server.
  if (!job && !p.triggers.some((t) => t.kind === 'push')) p.triggers.unshift({ kind: 'push', branches: [] }, { kind: 'pull-request', branches: [] })
  if (!job) ctx.notes.push({ kind: 'trigger', topic: 'job-triggers', where: 'server', what: 'Triggers set on the Jenkins job itself (not in the Jenkinsfile) are not in the file: check the job configuration and add them.' })
  for (const [id, what] of [...ctx.secrets].sort(([a], [b]) => (a < b ? -1 : 1))) ctx.notes.push({ kind: 'secret', topic: 'secret', where: 'server', what: `Create the secret ${ctx.secret(id)}: ${what}.`, subject: id })
  return p
}


/** The libraries `@Library('a@v2', 'b') _` (or `@Library(['a@v2', 'b'])`, or 'a@v2,b') loads, in order, with the line of each. */
function loads(nodes: Node[]): { name: string; ref?: string; line: number }[] {
  return nodes
    .filter((n) => n.text.startsWith('@Library'))
    .flatMap((n) => [...n.text.matchAll(/['"]([^'"]*)['"]/g)].flatMap((m) => m[1].split(',')).map((x) => ({ x: x.trim(), line: n.line })))
    .filter(({ x }) => x)
    .map(({ x, line }) => {
      const [name, ref] = x.split('@')
      return { name, ...(ref ? { ref } : {}), line }
    })
}

function readDeclarative(pipeline: Node, p: Pipeline, ctx: Ctx): void {
  for (const n of body(pipeline)) {
    switch (n.name) {
      case 'agent':
        p.agent = agent(n, ctx)
        break
      case 'environment':
        p.env = environment(n, ctx)
        break
      case 'parameters':
        p.parameters = parameters(n, ctx)
        break
      case 'triggers':
        p.triggers = triggers(n, p.name, ctx)
        break
      case 'stages':
        break
      case 'post':
        break
      case 'options':
      case 'tools':
        for (const c of body(n)) {
          const t = n.name === 'options' && c.name === 'timeout' ? timeoutOf(c) : undefined
          if (t) ctx.timeout = t
        }
        // Every target has timestamps and colours in its logs already, as for the steps of that name.
        for (const c of body(n)) if (!['timestamps', 'ansiColor'].includes(c.name) && !(n.name === 'options' && c.name === 'timeout' && ctx.timeout)) ctx.notes.push({ kind: 'plugin', topic: `jenkins-${n.name.replace(/s$/, '')}:${c.name}`, where: 'file', what: `The ${n.name.replace(/s$/, '')} ${oneLine(c.text)} is not carried over.`, line: c.line })
        break
      default:
        ctx.notes.push({ kind: 'other', where: 'file', what: `Not carried over: ${oneLine(n.text)}`, line: n.line })
    }
  }

  // Stages with their own agent run on their own machine: each becomes a job. The others share the
  // pipeline's workspace, so they stay together as named groups of steps in one job.
  const stages = body(child(pipeline, 'stages')).filter((s) => s.name === 'stage')
  const own = stages.some((s) => child(s, 'agent') || child(s, 'parallel'))
  const pipelinePost = post(child(pipeline, 'post'), ctx)
  if (!own) {
    p.jobs = [{ id: 'build', name: 'Build', needs: [], groups: stages.flatMap((s) => stageGroups(s, ctx)), post: pipelinePost }]
  } else {
    let previous: string[] = []
    const ids = new Set<string>()
    for (const s of stages) {
      let id = slug(str(s.args.pos[0]) ?? 'stage')
      while (ids.has(id)) id += '-2'
      ids.add(id)
      const a = child(s, 'agent')
      p.jobs.push({ id, name: str(s.args.pos[0]) ?? id, needs: previous, ...(a ? { agent: agent(a, ctx) } : {}), groups: stageGroups(s, ctx), post: emptyPost() })
      previous = [id]
    }
    if (p.jobs.length) p.jobs.at(-1)!.post = pipelinePost
    ctx.notes.push({ kind: 'other', topic: 'separate-jobs', where: 'file', what: 'Stages that run on their own agent became separate jobs, each on a fresh machine: pass build outputs between them as artifacts.' })
  }
}

/** One stage as step groups: nested `stages` and `parallel` stages are flattened in order. */
function stageGroups(stage: Node, ctx: Ctx): StepGroup[] {
  const name = str(stage.args.pos[0]) ?? 'Stage'
  const w = child(stage, 'when')
  const when = w ? condition(w, ctx) : undefined
  const env = child(stage, 'environment') ? environment(child(stage, 'environment')!, ctx) : []
  const nested = child(stage, 'stages') ?? child(stage, 'parallel')
  if (nested) {
    if (child(stage, 'parallel')) ctx.notes.push({ kind: 'other', topic: 'parallel', where: 'file', what: `The parallel stages in '${name}' run one after the other: split them into jobs to run them side by side.`, line: stage.line })
    return body(nested)
      .filter((s) => s.name === 'stage')
      .flatMap((s) => stageGroups(s, ctx))
      .map((g) => ({ ...g, name: `${name} / ${g.name}`, when: when && g.when ? { all: [when, g.when] } : (when ?? g.when) }))
  }
  let timeout: number | undefined
  for (const n of body(stage)) {
    if (!['steps', 'when', 'environment', 'agent', 'post', 'options', 'input', 'tools'].includes(n.name)) ctx.notes.push({ kind: 'other', where: 'file', what: `Not carried over in stage '${name}': ${oneLine(n.text)}`, line: n.line })
    if (n.name === 'input') approve(ctx, name, n.line, w)
    else if (n.name === 'options') {
      for (const c of body(n)) {
        const t = c.name === 'timeout' ? timeoutOf(c) : undefined
        if (t) timeout = t
        else if (c.name !== 'timestamps' && c.name !== 'ansiColor') ctx.notes.push({ kind: 'plugin', topic: `jenkins-option:${c.name}`, where: 'file', what: `The option ${oneLine(c.text)} of stage '${name}' is not carried over.`, line: c.line })
      }
    } else if (n.name === 'tools') ctx.notes.push({ kind: 'plugin', topic: 'jenkins-tool', where: 'file', what: `The tools of stage '${name}' are not carried over: ${oneLine(n.text)}`, line: n.line })
  }
  ctx.stage = name
  ctx.stageWhen = w
  const list = steps(body(child(stage, 'steps')), ctx)
  ctx.stageWhen = undefined
  return [{ name, ...(when ? { when } : {}), env, steps: timeout ? limit(list, timeout, ctx) : list, post: post(child(stage, 'post'), ctx) }]
}

function readScripted(nodes: Node[], p: Pipeline, ctx: Ctx): void {
  const groups: StepGroup[] = []
  const loose: Step[] = []
  const walk = (list: Node[]) => {
    for (const n of list) {
      if (n.name === 'node') {
        const label = str(n.args.pos[0])
        if (label) p.agent = { kind: 'label', label }
        if (label) ctx.notes.push({ kind: 'runner', topic: 'runner-label', where: 'server', what: `Make a runner available for the Jenkins label '${label}'.`, line: n.line, subject: label })
        walk(body(n))
      } else if (n.name === 'stage') {
        if (loose.length) groups.push({ name: 'Steps', env: [], steps: loose.splice(0), post: emptyPost() })
        ctx.stage = str(n.args.pos[0]) ?? 'Stage'
        ctx.stageWhen = undefined
        groups.push({ name: ctx.stage, env: [], steps: steps(body(n), ctx), post: emptyPost() })
      } else if (n.name === 'timestamps' || n.name === 'ansiColor') walk(body(n))
      else loose.push(...steps([n], ctx))
    }
  }
  walk(nodes.filter((n) => !n.text.startsWith('@Library')))
  if (loose.length) groups.push({ name: 'Steps', env: [], steps: loose, post: emptyPost() })
  p.jobs = [{ id: 'build', name: 'Build', needs: [], groups, post: emptyPost() }]
}

function agent(n: Node, ctx: Ctx): Agent {
  const v = n.args.pos[0]
  if (v && 'id' in v && (v.id === 'any' || v.id === 'none')) return { kind: 'any' }
  const label = str(v) ?? str(child(n, 'label')?.args.pos[0]) ?? str(child(child(n, 'node'), 'label')?.args.pos[0])
  const docker = child(n, 'docker')
  const image = docker && (str(docker.args.pos[0]) ?? str(child(docker, 'image')?.args.pos[0]))
  if (image) return { kind: 'image', image }
  if (label) {
    ctx.notes.push({ kind: 'runner', topic: 'runner-label', where: 'server', what: `Make a runner available for the Jenkins label '${label}'.`, line: n.line, subject: label })
    return { kind: 'label', label }
  }
  ctx.notes.push({ kind: 'runner', topic: 'agent', where: 'file', what: `The agent is not carried over: ${oneLine(n.text)}`, line: n.line })
  return { kind: 'any' }
}

function environment(n: Node, ctx: Ctx): Variable[] {
  const vars: Variable[] = []
  for (const c of body(n)) {
    if (!c.assign) {
      ctx.notes.push({ kind: 'other', topic: 'groovy', where: 'file', what: `Not carried over in environment: ${oneLine(c.text)}`, line: c.line })
      continue
    }
    const v = c.assign
    if ('call' in v && v.call === 'credentials' && str(v.args.pos[0])) {
      const id = str(v.args.pos[0])!
      ctx.secrets.set(id, `the Jenkins credential '${id}'`)
      vars.push({ name: c.name, value: { secret: ctx.secret(id) } })
    } else if ('str' in v) vars.push({ name: c.name, value: { text: v.q === 'double' ? interpolate(v.str, 'sh', ctx, c.line) : v.str } })
    else if ('num' in v) vars.push({ name: c.name, value: { text: v.num } })
    else ctx.notes.push({ kind: 'other', topic: 'groovy', where: 'file', what: `The value of ${c.name} is Groovy code and is not carried over: ${oneLine(c.text)}`, line: c.line })
  }
  return vars
}

function parameters(n: Node, ctx: Ctx): Parameter[] {
  const out: Parameter[] = []
  for (const c of body(n)) {
    const a = c.args.named
    const name = str(a.name)
    const description = str(a.description)
    const dflt = a.defaultValue && ('str' in a.defaultValue ? a.defaultValue.str : 'id' in a.defaultValue ? a.defaultValue.id : undefined)
    if (!name) continue
    ctx.params.add(name)
    const base = { name, ...(description ? { description } : {}) }
    if (c.name === 'string' || c.name === 'text' || c.name === 'password') out.push({ ...base, type: 'string', ...(dflt !== undefined ? { default: dflt } : {}) })
    else if (c.name === 'booleanParam') out.push({ ...base, type: 'boolean', default: dflt ?? 'false' })
    else if (c.name === 'choice') {
      const ch = a.choices
      const choices = ch && 'list' in ch ? ch.list.map(str).filter((s): s is string => s !== undefined) : (str(ch)?.split('\n') ?? [])
      out.push({ ...base, type: 'choice', choices, ...(choices[0] ? { default: choices[0] } : {}) })
    } else {
      ctx.notes.push({ kind: 'plugin', topic: 'parameter', where: 'file', what: `The ${c.name} parameter ${name} is not carried over.`, line: c.line })
      continue
    }
    if (c.name === 'password') ctx.notes.push({ kind: 'secret', topic: 'password-parameter', where: 'file', what: `The password parameter ${name} became a plain input: use a secret instead.`, line: c.line })
  }
  return out
}

function triggers(n: Node, name: string, ctx: Ctx): Trigger[] {
  const out: Trigger[] = []
  for (const c of body(n)) {
    const spec = str(c.args.pos[0]) ?? str(c.args.named.spec)
    if ((c.name === 'cron' || c.name === 'pollSCM') && spec) {
      if (c.name === 'pollSCM') {
        out.push({ kind: 'push', branches: [] })
        continue
      }
      for (const line of spec.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
        const cron = jenkinsCron(line, name)
        if (cron) out.push({ kind: 'schedule', cron })
        else ctx.notes.push({ kind: 'trigger', topic: 'schedule', where: 'file', what: `The schedule '${line}' could not be read: add it by hand.`, line: c.line })
      }
      ctx.notes.push({ kind: 'trigger', topic: 'schedule-time-zone', where: 'file', what: 'Jenkins runs schedules in the server\'s time zone; the new schedule is in UTC: check the hours.', line: c.line })
    } else if (c.name === 'upstream' && str(c.args.named.upstreamProjects ?? c.args.pos[0])) {
      out.push(...upstream(str(c.args.named.upstreamProjects ?? c.args.pos[0])!, c.args.named.threshold, c.line, ctx))
    } else ctx.notes.push({ kind: 'trigger', topic: 'trigger', where: 'file', what: `The trigger is not carried over: ${oneLine(c.text)}`, line: c.line })
  }
  if (out.some((t) => t.kind === 'push')) out.push({ kind: 'pull-request', branches: [] })
  return out
}

/**
 * Jenkins cron to plain five-field cron. `H` (a hash of the job name, so jobs spread out) becomes a
 * fixed number from the pipeline's name, so it is stable between runs; `@daily` and the like are
 * spelled out.
 */
export function jenkinsCron(spec: string, name: string): string | undefined {
  const at: Record<string, string> = { '@yearly': 'H H H H *', '@annually': 'H H H H *', '@monthly': 'H H H * *', '@weekly': 'H H * * H', '@daily': 'H H * * *', '@midnight': 'H H(0-2) * * *', '@hourly': 'H * * * *' }
  const fields = (at[spec] ?? spec).split(/\s+/)
  if (fields.length !== 5) return undefined
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  const ranges = [[0, 59], [0, 23], [1, 28], [1, 12], [0, 6]]
  const out = fields.map((f, i) =>
    f.replace(/H(?:\((\d+)-(\d+)\))?/g, (_m, lo, hi) => {
      const [a, b] = lo !== undefined ? [Number(lo), Number(hi)] : ranges[i]
      return String(a + (hash % (b - a + 1)))
    }),
  )
  return out.every((f) => /^[\d*,/-]+$/.test(f)) ? out.join(' ') : undefined
}

function condition(when: Node, ctx: Ctx): Condition {
  // beforeAgent and the like only say when the condition is checked
  const parts = body(when).filter((c) => !c.name.startsWith('before')).map((c) => one(c, ctx))
  return parts.length === 1 ? parts[0] : { all: parts }
}

function one(c: Node, ctx: Ctx): Condition {
  const raw = (): Condition => {
    ctx.notes.push({ kind: 'condition', topic: 'condition', where: 'file', what: `The condition '${oneLine(c.text)}' could not be carried over: the steps run as if it were true.`, line: c.line })
    return { raw: c.text }
  }
  switch (c.name) {
    case 'branch': {
      const pattern = str(c.args.pos[0]) ?? str(c.args.named.pattern)
      // Exact names and 'prefix*'; other globs and regular expressions are left to the note.
      return pattern && !c.args.named.comparator && /^[^*?]*\**$/.test(pattern) ? { branch: pattern } : raw()
    }
    case 'buildingTag':
    case 'tag':
      return c.args.pos.length || Object.keys(c.args.named).length ? raw() : { tag: true }
    case 'changeRequest':
      return { pullRequest: true }
    case 'not':
      if (body(c).length !== 1) return raw()
      // Not of a condition that could not be read is unreadable too: as the note says, the steps run.
      const inner = one(body(c)[0], ctx)
      return 'raw' in inner ? inner : { not: inner }
    case 'allOf':
      return { all: body(c).map((x) => one(x, ctx)) }
    case 'anyOf':
      return { any: body(c).map((x) => one(x, ctx)) }
    default:
      return raw()
  }
}

function post(n: Node | undefined, ctx: Ctx): Post {
  const out = emptyPost()
  for (const c of body(n)) {
    const s = steps(body(c), ctx)
    if (c.name === 'always' || c.name === 'cleanup') out.always.push(...s)
    else if (c.name === 'success') out.success.push(...s)
    else if (c.name === 'failure' || c.name === 'unsuccessful') out.failure.push(...s)
    else ctx.notes.push({ kind: 'other', topic: 'post-condition', where: 'file', what: `The post condition '${c.name}' is not carried over.`, line: c.line })
  }
  return out
}

const SHELLS: Record<string, Shell> = { sh: 'sh', bat: 'bat', powershell: 'powershell', pwsh: 'powershell' }

function steps(nodes: Node[], ctx: Ctx, dir?: string, env?: Variable[]): Step[] {
  const out: Step[] = []
  for (const n of nodes) {
    const shell = SHELLS[n.name]
    if (shell) {
      const v = n.args.pos[0] ?? n.args.named.script
      if (v && 'str' in v && !n.args.named.returnStdout && !n.args.named.returnStatus) {
        const text = v.q === 'double' ? interpolate(v.str, shell, ctx, n.line) : v.str
        const tool = databaseTools(text)[0]
        const extra = { ...(dir ? { dir } : {}), ...(env?.length ? { env } : {}) }
        out.push(tool ? { kind: 'database', tool, shell, text, ...extra, line: n.line } : { kind: 'script', shell, text, ...extra, line: n.line })
        continue
      }
    } else if (n.name === 'echo' && str(n.args.pos[0]) !== undefined) {
      const v = n.args.pos[0] as Extract<Value, { str: string }>
      const text = v.q === 'double' ? interpolate(v.str, 'sh', ctx, n.line) : v.str
      // Variables from a double-quoted Groovy string are the shell's to fill in: not in single quotes.
      const vars = v.q === 'double' && /\$\{?[A-Za-z_]/.test(text)
      out.push({ kind: 'script', shell: 'sh', text: `echo ${vars ? dqQuote(text) : shQuote(text)}`, line: n.line })
      continue
    } else if (n.name === 'checkout' || n.name === 'git') {
      // The writers always check out the repository first.
      if (!(n.args.pos[0] && 'id' in n.args.pos[0] && n.args.pos[0].id === 'scm')) ctx.notes.push({ kind: 'other', topic: 'checkout-other', where: 'file', what: `The checkout '${oneLine(n.text)}' became the repository's own checkout: check out any other repository by hand.`, line: n.line })
      continue
    } else if (n.name === 'archiveArtifacts') {
      const a = str(n.args.pos[0]) ?? str(n.args.named.artifacts)
      if (a) {
        out.push({ kind: 'artifact', paths: a.split(',').map((x) => x.trim()).filter(Boolean), line: n.line })
        continue
      }
    } else if (n.name === 'dir' && str(n.args.pos[0]) && n.body) {
      out.push(...steps(n.body, ctx, joinDir(dir, str(n.args.pos[0])!), env))
      continue
    } else if ((n.name === 'withEnv' || n.name === 'withCredentials') && n.body) {
      const more = n.name === 'withEnv' ? withEnv(n.args, ctx, n) : withCredentials(n.args, ctx, n)
      if (more) {
        out.push(...steps(n.body, ctx, dir, [...(env ?? []), ...more]))
        continue
      }
    } else if (n.name === 'timeout' && n.body) {
      const inner = steps(n.body, ctx, dir, env)
      const t = timeoutOf(n)
      // A time limit only around an approval is how long Jenkins waits for it: the platform's own.
      if (!t && n.body.some((b) => b.name !== 'input')) ctx.notes.push({ kind: 'other', topic: 'jenkins-step:timeout', where: 'file', what: `The timeout around these steps is not carried over: ${oneLine(n.text.split('{')[0])}`, line: n.line })
      out.push(...(t ? limit(inner, t, ctx) : inner))
      continue
    } else if ((n.name === 'retry' || n.name === 'timestamps' || n.name === 'ansiColor') && n.body) {
      if (n.name === 'retry') ctx.notes.push({ kind: 'other', topic: 'jenkins-step:retry', where: 'file', what: `The retry around these steps is not carried over: ${oneLine(n.text.split('{')[0])}`, line: n.line })
      out.push(...steps(n.body, ctx, dir, env))
      continue
    } else if (n.name === 'input') {
      approve(ctx, ctx.stage, n.line, ctx.stageWhen)
      continue
    } else if (n.name === 'junit') {
      const paths = list(str(n.args.pos[0]) ?? str(n.args.named.testResults))
      if (paths.length) {
        out.push({ kind: 'test-results', paths, line: n.line })
        continue
      }
    } else if (n.name === 'copyArtifacts') {
      const from = str(n.args.named.projectName ?? n.args.pos[0])
      if (from) {
        const selector = n.args.named.selector
        if (selector && !('call' in selector && selector.call === 'lastSuccessful')) ctx.notes.push({ kind: 'other', topic: 'artifact-dependency', where: 'file', what: `copyArtifacts now takes the files of the last successful run of ${jobRef(from, ctx.job)}, not ${oneLine(n.text.replace(/^[\s\S]*selector:\s*/, ''))}: check that this is right.`, line: n.line })
        const filter = list(str(n.args.named.filter))
        out.push({ kind: 'download', from: slug(jobRef(from, ctx.job)), paths: filter.length ? filter : ['**'], line: n.line })
        continue
      }
    } else if (n.name === 'deleteDir' || n.name === 'cleanWs') continue // every run starts clean
    else if (ctx.library.has(n.name) && !n.body) {
      const { step, ref } = ctx.library.get(n.name)!
      const inputs = libraryInputs(n.args, step, ctx, n.line)
      // The platforms' shared pieces run in the job's folder, with only their inputs: a dir or variables around the call would be lost.
      const around = dir ? `the folder dir('${dir}')` : env?.length ? 'the variables of withEnv or withCredentials' : undefined
      if (inputs && around) {
        out.push(byHand(n.name, n.text, n.line, ctx, `the library call does not get ${around} around it`))
        continue
      }
      if (inputs) {
        // A platform that copies the steps in sets the inputs; the ones the call leaves out keep their defaults here.
        const defaults = (step.defaults ?? []).filter((d) => !inputs.some((i) => i.name === d.name))
        const steps = defaults.length ? step.steps.map((x) => (x.kind === 'script' || x.kind === 'database' ? { ...x, env: [...defaults, ...(x.env ?? [])] } : x)) : step.steps
        out.push({ kind: 'library', library: step.library, step: step.step, ref, shape: step.shape, inputs, steps, original: unindent(n.text), line: n.line })
        continue
      }
    }

    if (n.name === 'script' || n.name === '?') {
      out.push({ kind: 'unknown', original: unindent(n.text), line: n.line })
      ctx.notes.push({ kind: 'other', topic: 'groovy', where: 'file', what: 'A block of Groovy code needs converting by hand.', line: n.line })
    } else out.push(byHand(n.name, n.text, n.line, ctx))
  }
  return out
}

/** A step left as it was, with its to-do (and why, when there is more to say). */
function byHand(name: string, text: string, line: number, ctx: Ctx, why?: string): Step {
  ctx.notes.push({ kind: 'plugin', topic: `jenkins-step:${name}`, where: 'file', what: `The step '${name}' needs converting by hand${why ? `: ${why}` : ''}.`, line })
  return { kind: 'unknown', original: unindent(text), line }
}

/**
 * A library step's arguments as its inputs: positional ones in the step's input order, named ones
 * (or one map) by name. Undefined when a value is Groovy code, a name is not one of the step's inputs
 * (the platforms refuse an input their shared piece does not declare) or a step that takes a Map is
 * given positional ones (Groovy refuses that call): the call stays a to-do.
 */
function libraryInputs(args: Args, step: LibraryStep, ctx: Ctx, line: number): Variable[] | undefined {
  const names = step.inputs
  const map = args.pos.length === 1 && 'map' in args.pos[0] ? args.pos[0].map : undefined
  if (step.map && args.pos.length && !map) return undefined
  const given = [...(map ? [] : args.pos.map((v, i) => [names[i], v] as const)), ...Object.entries({ ...map, ...args.named }).map(([k, v]) => [secretName(k), v] as const)]
  const out: Variable[] = []
  for (const [name, v] of given) {
    const value = inputValue(v, ctx, line)
    if (!name || !names.includes(name) || !value) return undefined
    out.push({ name, value })
  }
  return out
}

/**
 * A literal, `params.X` (the parameter X) or `env.X` (the variable, as a script says it). In a
 * double-quoted string only those and the server's own variables may be filled in: a Groovy
 * variable or expression has no value outside Jenkins.
 */
function inputValue(v: Value, ctx: Ctx, line: number): Variable['value'] | undefined {
  if ('str' in v && v.q === 'double') {
    const parts = [...v.str.matchAll(/\\\$|\$\{\s*([^}]*?)\s*\}|\$([A-Za-z_][\w.]*)/g)].flatMap((m) => (m[0] === '\\$' ? [] : [(m[1] ?? m[2])!]))
    if (!parts.every((e) => /^(?:env|params)\.[A-Za-z_]\w*$/.test(e) || (BUILT_INS as readonly string[]).includes(e))) return undefined
    return { text: interpolate(v.str, 'sh', ctx, line) }
  }
  if ('str' in v) return { text: v.str }
  if ('num' in v) return { text: v.num }
  if (!('id' in v)) return undefined
  const ref = /^(params|env)\.(\w+)$/.exec(v.id)
  if (ref) return ref[1] === 'params' ? { parameter: ref[2] } : { text: `$${ref[2]}` }
  return v.id === 'true' || v.id === 'false' ? { text: v.id } : undefined
}

const list = (s: string | undefined) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)

/** timeout(time: 20, unit: 'MINUTES'), timeout(20): in minutes. */
function timeoutOf(n: Node): number | undefined {
  const t = n.args.named.time ?? n.args.pos[0]
  const unit = n.args.named.unit
  const u = unit && ('str' in unit ? unit.str : 'id' in unit ? unit.id : undefined)
  return t && 'num' in t ? minutes(Number(t.num), u) : undefined
}

/**
 * The steps, each with a time limit; a step that has a shorter one keeps it. A library call cannot
 * take one (the platforms' shared pieces have no time limit of the caller's): it is a to-do.
 */
const limit = (list: Step[], t: number, ctx: Ctx): Step[] =>
  list.map((s) => (s.kind === 'script' || s.kind === 'database' ? { ...s, timeout: Math.min(s.timeout ?? t, t) } : s.kind === 'library' ? byHand(s.step, s.original, s.line, ctx, 'the library call does not get the time limit around it') : s))

/** An approval (input) in a stage: the platform asks for it before the job runs. */
function approve(ctx: Ctx, stage: string | undefined, line: number, when?: Node): void {
  ctx.approvals.push({ ...(stage ? { stage } : {}), line })
  if (when) ctx.notes.push({ kind: 'condition', topic: 'approval', where: 'file', what: `Jenkins only asked for the approval in '${stage}' when ${oneLine(body(when).map((c) => c.text).join(' and '))}; now the job always waits for it: check that this is right.`, line })
}

/** upstream(upstreamProjects: 'a, b', threshold: SUCCESS): one trigger per job, when it succeeded. */
function upstream(projects: string, threshold: Value | undefined, line: number, ctx: Ctx): Trigger[] {
  const level = threshold && ('id' in threshold ? threshold.id : 'str' in threshold ? threshold.str : '')
  if (level && !/SUCCESS$/.test(level)) ctx.notes.push({ kind: 'trigger', topic: 'upstream', where: 'file', what: `Jenkins also started this job when the upstream job ended ${level.replace(/^.*\./, '').toLowerCase()}; now only when it succeeds.`, line })
  return list(projects).map((name) => ({ kind: 'after', pipeline: slug(jobRef(name, ctx.job)), line }))
}

function withEnv(args: Args, ctx: Ctx, n: Node): Variable[] | undefined {
  const list = args.pos[0]
  if (!list || !('list' in list)) return undefined
  const vars: Variable[] = []
  for (const item of list.list) {
    const s = item && 'str' in item ? (item.q === 'double' ? interpolate(item.str, 'sh', ctx, n.line) : item.str) : undefined
    const eq = s?.indexOf('=') ?? -1
    if (!s || eq < 1) return undefined
    vars.push({ name: s.slice(0, eq), value: { text: s.slice(eq + 1) } })
  }
  return vars
}

/** `withCredentials([string(credentialsId: 'x', variable: 'X'), usernamePassword(…)])` */
function withCredentials(args: Args, ctx: Ctx, n: Node): Variable[] | undefined {
  const list = args.pos[0]
  if (!list || !('list' in list)) return undefined
  const vars: Variable[] = []
  for (const item of list.list) {
    if (!('call' in item)) return undefined
    const a = item.args.named
    const id = str(a.credentialsId)
    if (!id) return undefined
    const bind = (variable: Value | undefined, suffix = '', part = '') => {
      const name = str(variable)
      if (!name) return false
      ctx.secrets.set(id + suffix, `${part}the Jenkins credential '${id}'`)
      vars.push({ name, value: { secret: ctx.secret(id + suffix) } })
      return true
    }
    if (item.call === 'string' || item.call === 'file') {
      if (!bind(a.variable)) return undefined
      if (item.call === 'file') ctx.notes.push({ kind: 'secret', topic: 'secret-file', where: 'file', what: `The secret file '${id}' is now the file's content in a variable: write it to a file in the step.`, line: n.line })
    } else if (item.call === 'usernamePassword') {
      if (!bind(a.usernameVariable, '-user', 'the user name of ') || !bind(a.passwordVariable, '-password', 'the password of ')) return undefined
    } else if (item.call === 'sshUserPrivateKey') {
      if (!bind(a.keyFileVariable, '-key', 'the private key of ')) return undefined
      ctx.notes.push({ kind: 'secret', topic: 'secret-file', where: 'file', what: `The SSH key '${id}' is now the key's content in a variable: write it to a file in the step.`, line: n.line })
    } else return undefined
  }
  return vars
}

/** A statement's text starts at its first token, so its first line has lost its indentation: take the same off the others. */
function unindent(text: string): string {
  const [first, ...rest] = text.split('\n')
  const lead = (l: string) => /^[ \t]*/.exec(l)![0].length
  // The closing line usually sits at the statement's own indentation.
  const base = rest.length ? Math.min(lead(rest.at(-1)!), ...rest.filter((l) => l.trim()).map(lead)) : 0
  return [first, ...rest.map((l) => l.slice(Math.min(base, lead(l))))].join('\n')
}

const joinDir = (a: string | undefined, b: string) => (a ? `${a}/${b}` : b)

/**
 * A double-quoted Groovy string as the shell would see it: Groovy fills in `${env.X}`, `${params.X}`
 * and `${X}` before the shell runs, and here each becomes the environment variable X (parameters
 * and Jenkins' own variables are defined as environment variables by the writers). `\$` was a
 * literal dollar for the shell. Expressions that are real code are left as they are, with a note.
 */
export function interpolate(s: string, shell: Shell, ctx: Ctx | undefined, line: number): string {
  const ref = (name: string, braced: boolean) => (shell === 'bat' ? `%${name}%` : shell === 'powershell' ? `$env:${name}` : braced ? `\${${name}}` : `$${name}`)
  let code = false
  const out = s.replace(/\\\$|\$\{\s*([^}]*?)\s*\}|\$([A-Za-z_][\w.]*)/g, (m, expr: string | undefined, bare: string | undefined) => {
    if (m === '\\$') return '$'
    const e = (expr ?? bare)!
    const name = /^(?:env\.|params\.)?([A-Za-z_]\w*)$/.exec(e)?.[1]
    if (name) return ref(name, expr !== undefined)
    code = true
    return m
  })
  if (code) ctx?.notes.push({ kind: 'other', topic: 'groovy', where: 'file', what: 'A script uses Groovy expressions inside ${…}: fill them in by hand.', line })
  return out
}

/** In double quotes the shell still expands $X; ", \ and ` are escaped. */
const dqQuote = (s: string) => `"${s.replace(/["\\`]/g, '\\$&')}"`
const shQuote = (s: string) => (/^[\w ./:=,@%+-]*$/.test(s) ? `'${s}'` : `'${s.replace(/'/g, `'\\''`)}'`)

/** A statement's first line, for notes. */
const oneLine = (s: string) => {
  const first = s.trim().split('\n')[0].trim()
  return first.length > 80 ? first.slice(0, 77) + '…' : first + (s.trim().includes('\n') ? ' …' : '')
}
