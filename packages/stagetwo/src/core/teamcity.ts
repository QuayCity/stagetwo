// TeamCity settings into the pipeline model: the Kotlin DSL (settings.kts and other .kts files under
// .teamcity) and the XML form (.teamcity/**/buildTypes/*.xml). Both are first read into the same
// shape, a list of build types, and then into one pipeline per file.
//
// A build type is its own build in TeamCity, on its own agent with its own checkout, so each becomes
// a job; snapshot dependencies become `needs`. Build types have their own triggers: a job only runs
// for the triggers that start it in TeamCity (its own, or those of a build type that depends on it),
// so a deployment that is started by hand does not start running on every push.

import { parse, str, type Node, type Value } from './groovy.ts'
import { emptyPost, secretName, slug, type Names, type Agent, type Condition, type Job, type Note, type Parameter, type Pipeline, type Shell, type Step, type Trigger, type Variable } from './model.ts'
import { databaseTools } from './scan.ts'
import { kid, kids, readXml, type El } from './xml.ts'

type Mode = 'normal' | 'always' | 'failure'

/** A build step before it knows its agent: `command` and `script` run in the agent's own shell. */
type RawStep = {
  name: string
  mode: Mode
  line: number
  dir?: string
  image?: string
} & ({ kind: 'script' | 'command' | 'powershell'; text: string } | { kind: 'unknown'; original: string; runner: string })

type Param = { name: string; value: string; kind: 'value' | 'password' | 'prompt'; type?: Parameter['type']; options?: string[]; label?: string; line?: number }

type BuildType = {
  id: string
  name: string
  line: number
  steps: RawStep[]
  params: Param[]
  triggers: Trigger[]
  /** ids of the build types it needs first */
  deps: string[]
  artifacts: string[]
  windows: boolean
  label?: string
  composite: boolean
}

type Ctx = { notes: Note[] }

/** TeamCity's own parameters, by the model's names for them. */
const BUILT_IN: Record<string, string> = {
  'build.number': 'BUILD_NUMBER',
  'teamcity.build.branch': 'BRANCH_NAME',
  'build.vcs.number': 'GIT_COMMIT',
  'teamcity.build.checkoutDir': 'WORKSPACE',
  'teamcity.build.id': 'BUILD_ID',
  'system.teamcity.projectName': 'JOB_NAME',
}

/** A parameter's name as an environment variable: env.APP -> APP, deploy.target -> DEPLOY_TARGET. */
export const envName = (param: string) => BUILT_IN[param] ?? (param.startsWith('env.') ? param.slice(4) : secretName(param))

/* ---------------- Kotlin DSL ---------------- */

const body = (n: Node | undefined) => n?.body ?? []
const child = (n: Node | undefined, name: string) => body(n).find((c) => c.name === name)
/** A Kotlin string: `${'$'}` is how the DSL writes a literal dollar. */
const kstr = (v: Value | undefined) => {
  const s = str(v)
  return s === undefined ? undefined : s.replace(/\$\{'\$'\}/g, '$').replace(/\\\$/g, '$')
}
const assigned = (n: Node | undefined, key: string) => body(n).find((c) => c.name === key && c.assign)?.assign

export function readTeamCityKotlin(text: string, file: string, names?: Names): Pipeline {
  const ctx: Ctx = { notes: [] }
  const nodes = parse(text, { kotlin: true })
  const objects = new Map(nodes.filter((n) => n.name === 'object').map((n) => [(n.args.pos[0] as { id: string }).id, n]))
  const project = nodes.find((n) => n.name === 'project')
  const bts: BuildType[] = []
  const add = (n: Node, objectName?: string) => bts.push(kotlinBuildType(n, objectName, ctx))

  for (const [name, n] of objects) {
    const type = (n.args.named.type as { id: string }).id
    if (type === 'Template') ctx.notes.push({ kind: 'other', topic: 'template', where: 'file', what: `The template ${name} is not carried over: what its build types take from it is missing.`, line: n.line })
    else if (type !== 'BuildType' && type !== 'Project' && type !== 'GitVcsRoot') ctx.notes.push({ kind: 'other', where: 'file', what: `${name} (${type}) is not carried over.`, line: n.line })
  }
  if (project) {
    for (const c of body(project)) {
      if (c.name === 'buildType' && c.body) add(c) // a build type written in place
      else if (c.name === 'buildType') {
        const ref = c.args.pos[0]
        const name = ref && 'id' in ref ? ref.id : undefined
        const obj = name ? objects.get(name) : undefined
        if (obj) add(obj, name)
        else ctx.notes.push({ kind: 'other', topic: 'other-file', where: 'file', what: `The build type ${name ?? c.text} is defined in another file: it is converted from that file.`, line: c.line })
      } else if (c.name === 'params') continue
      else if (c.name === 'vcsRoot' || c.name === 'subProject' || c.name === 'template' || c.name === 'buildTypesOrder' || c.name === 'description' || c.name === 'name' || c.name === 'id') {
        if (c.name === 'subProject') ctx.notes.push({ kind: 'other', topic: 'other-file', where: 'file', what: `The subproject ${c.text.trim()} is converted from its own files.`, line: c.line })
      } else ctx.notes.push({ kind: 'other', where: 'file', what: `Not carried over from the project: ${oneLine(c.text)}`, line: c.line })
    }
  } else {
    // A file that only holds build types (the project lists them elsewhere).
    for (const [name, n] of objects) if ((n.args.named.type as { id: string }).id === 'BuildType') add(n, name)
  }
  const base = file.split('/').at(-1)!
  const name = base === 'settings.kts' ? 'teamcity' : slug(base.replace(/\.kts$/, ''))
  return buildPipeline(bts, project ? params(child(project, 'params'), ctx) : [], file, name, ctx, names)
}

function kotlinBuildType(n: Node, objectName: string | undefined, ctx: Ctx): BuildType {
  const idCall = child(n, 'id')
  // Dependencies name the object (snapshot(Build)), so its name is the id here.
  const id = objectName ?? kstr(idCall?.args.pos[0]) ?? kstr(assigned(n, 'id')) ?? kstr(assigned(n, 'name')) ?? 'build'
  const name = kstr(assigned(n, 'name')) ?? id
  const bt: BuildType = { id, name, line: n.line, steps: [], params: [], triggers: [], deps: [], artifacts: [], windows: false, composite: false }
  const quiet = new Set(['name', 'id', 'description', 'vcs', 'steps', 'triggers', 'features', 'params', 'dependencies', 'requirements', 'artifactRules', 'type', 'maxRunningBuilds', 'allowExternalStatus', 'publishArtifacts', 'enablePersonalBuilds', 'paused'])
  for (const c of body(n)) {
    if (!quiet.has(c.name)) ctx.notes.push({ kind: 'other', where: 'file', what: `Not carried over from ${name}: ${oneLine(c.text)}`, line: c.line })
  }
  const type = assigned(n, 'type')
  if (type && 'id' in type && type.id.endsWith('COMPOSITE')) bt.composite = true
  bt.artifacts = artifactPaths(kstr(assigned(n, 'artifactRules')))
  const root = child(child(n, 'vcs'), 'root')
  const rootArg = root?.args.pos[0]
  if (root && !(rootArg && 'id' in rootArg && rootArg.id === 'DslContext.settingsRoot')) ctx.notes.push({ kind: 'other', topic: 'checkout-other', where: 'file', what: `${name} checks out another repository (${oneLine(root.text)}): check it out in the job by hand.`, line: root.line })

  for (const s of body(child(n, 'steps'))) bt.steps.push(kotlinStep(s, ctx))
  for (const t of body(child(n, 'triggers'))) {
    if (t.name === 'vcs') bt.triggers.push({ kind: 'push', branches: branchFilter(kstr(assigned(t, 'branchFilter')), ctx, t.line) })
    else if (t.name === 'schedule') {
      const cron = kotlinSchedule(assigned(t, 'schedulingPolicy'))
      if (cron) {
        bt.triggers.push({ kind: 'schedule', cron })
        ctx.notes.push({ kind: 'trigger', topic: 'schedule-time-zone', where: 'file', what: `TeamCity runs the schedule of ${name} in the server's time zone; the new schedule is in UTC: check the hours.`, line: t.line })
      } else ctx.notes.push({ kind: 'trigger', topic: 'schedule', where: 'file', what: `The schedule of ${name} could not be read: add it by hand.`, line: t.line })
    } else ctx.notes.push({ kind: 'trigger', topic: 'trigger', where: 'file', what: `The trigger ${oneLine(t.text)} of ${name} is not carried over.`, line: t.line })
  }
  for (const f of body(child(n, 'features'))) {
    if (f.name === 'pullRequests') bt.triggers.push({ kind: 'pull-request', branches: [] })
    else ctx.notes.push({ kind: 'plugin', topic: `teamcity-feature:${f.name}`, where: 'file', what: `The build feature ${f.name} of ${name} is not carried over.`, line: f.line })
  }
  bt.params = params(child(n, 'params'), ctx)
  for (const d of body(child(n, 'dependencies'))) {
    const ref = d.args.pos[0]
    const target = ref && 'id' in ref ? ref.id : ref && 'call' in ref ? kstr(ref.args.pos[0]) : undefined
    if (!target) continue
    if (d.name === 'snapshot' || (d.name === 'dependency' && child(d, 'snapshot'))) bt.deps.push(target)
    if (d.name === 'artifacts' || (d.name === 'dependency' && child(d, 'artifacts'))) {
      ctx.notes.push({ kind: 'other', topic: 'artifact-dependency', where: 'file', what: `${name} uses artifacts of ${target}: upload them in that job and download them in this one.`, line: d.line })
    }
  }
  for (const r of body(child(n, 'requirements'))) requirement(bt, r.name, kstr(r.args.pos[0]), kstr(r.args.pos[1]), ctx, r.line)
  return bt
}

function kotlinStep(s: Node, ctx: Ctx): RawStep {
  const get = (key: string) => kstr(assigned(s, key))
  const name = get('name') ?? s.name
  const modeV = assigned(s, 'executionMode')
  const modeId = modeV && 'id' in modeV ? modeV.id : ''
  const common = {
    name,
    line: s.line,
    mode: (modeId.endsWith('ALWAYS') ? 'always' : modeId.endsWith('RUN_ON_FAILURE') ? 'failure' : 'normal') as Mode,
    ...(get('workingDir') ? { dir: get('workingDir') } : {}),
    ...(get('dockerImage') ? { image: get('dockerImage') } : {}),
  }
  if (child(s, 'conditions')) ctx.notes.push({ kind: 'condition', topic: 'condition', where: 'file', what: `The conditions of the step '${name}' are not carried over: it always runs.`, line: s.line })
  const join = (...parts: (string | undefined)[]) => parts.filter((p) => p && p.trim()).join(' ')
  switch (s.name) {
    case 'script':
      if (get('scriptContent') !== undefined) return { ...common, kind: 'script', text: get('scriptContent')! }
      break
    case 'nodeJS':
      if (get('shellScript') !== undefined) return { ...common, kind: 'script', text: get('shellScript')! }
      break
    case 'powerShell': {
      const mode = assigned(s, 'scriptMode')
      if (mode && 'call' in mode && mode.call === 'script') {
        const content = kstr(body({ name: '', args: { pos: [], named: {} }, line: 0, text: '', body: mode.body }).find((c) => c.name === 'content')?.assign)
        if (content !== undefined) return { ...common, kind: 'powershell', text: join(content, get('scriptArgs')) }
      }
      if (mode && 'call' in mode && mode.call === 'file') {
        const path = kstr(mode.body?.find((c) => c.name === 'path')?.assign)
        if (path) return { ...common, kind: 'powershell', text: join(`& "./${path}"`, get('scriptArgs')) }
      }
      break
    }
    case 'maven':
      return { ...common, kind: 'command', text: join('mvn', get('goals'), get('runnerArgs'), get('pomLocation') && `-f ${get('pomLocation')}`) }
    case 'gradle': {
      const wrapper = assigned(s, 'useGradleWrapper')
      const tool = wrapper && 'id' in wrapper && wrapper.id === 'false' ? 'gradle' : './gradlew'
      return { ...common, kind: 'command', text: join(tool, get('buildFile') && `-b ${get('buildFile')}`, get('tasks'), get('gradleParams')) }
    }
    case 'exec':
      if (get('path')) return { ...common, kind: 'command', text: join(get('path'), get('arguments')) }
      break
    default:
      if (/^dotnet[A-Z]/.test(s.name)) {
        const verb = s.name.slice('dotnet'.length).toLowerCase()
        const projects = (get('projects') ?? '').split(/\s*\n\s*/).filter(Boolean)
        const rest = [get('configuration') && `-c ${get('configuration')}`, get('args')]
        const text = (projects.length ? projects : ['']).map((p) => join('dotnet', verb, p, ...rest)).join('\n')
        return { ...common, kind: 'command', text }
      }
  }
  return { ...common, kind: 'unknown', original: s.text, runner: s.name }
}

/** daily { hour = 2; minute = 30 }, weekly { dayOfWeek = …Sunday }, cron { minutes = …; hours = … } */
function kotlinSchedule(v: Value | undefined): string | undefined {
  if (!v || !('call' in v)) return undefined
  const f = (key: string) => {
    const a = v.body?.find((c) => c.name === key)?.assign
    return a && ('num' in a ? a.num : 'str' in a ? a.str : 'id' in a ? a.id.split('.').at(-1) : undefined)
  }
  if (v.call === 'daily') return `${f('minute') ?? '0'} ${f('hour') ?? '0'} * * *`
  if (v.call === 'weekly') return `${f('minute') ?? '0'} ${f('hour') ?? '0'} * * ${weekday(f('dayOfWeek') ?? 'Sunday')}`
  if (v.call === 'cron') return quartz(f('minutes'), f('hours'), f('dayMonth'), f('month'), f('dayWeek'))
  return undefined
}

function params(n: Node | undefined, ctx: Ctx): Param[] {
  const out: Param[] = []
  for (const c of body(n)) {
    const name = kstr(c.args.pos[0])
    if (!name) continue
    const value = kstr(c.args.pos[1]) ?? ''
    const display = c.args.named.display
    const prompt = !!display && 'id' in display && display.id.endsWith('PROMPT')
    const label = kstr(c.args.named.label) ?? kstr(c.args.named.description)
    if (c.name === 'password') out.push({ name, value: '', kind: 'password', line: c.line })
    else if (c.name === 'select') {
      const o = c.args.named.options
      const options = o && 'call' in o ? o.args.pos.map((x) => kstr(x) ?? /"([^"]*)"/.exec('raw' in x ? x.raw : '')?.[1]).filter((x): x is string => x !== undefined) : []
      out.push({ name, value, kind: prompt ? 'prompt' : 'value', type: 'choice', options, ...(label ? { label } : {}), line: c.line })
    } else if (c.name === 'checkbox') out.push({ name, value: value || 'false', kind: prompt ? 'prompt' : 'value', type: 'boolean', ...(label ? { label } : {}), line: c.line })
    else if (c.name === 'param' || c.name === 'text') out.push({ name, value, kind: prompt ? 'prompt' : 'value', type: 'string', ...(label ? { label } : {}), line: c.line })
    else ctx.notes.push({ kind: 'other', topic: 'parameter', where: 'file', what: `The parameter ${oneLine(c.text)} is not carried over.`, line: c.line })
  }
  return out
}

/* ---------------- XML ---------------- */

const paramMap = (e: El | undefined) => Object.fromEntries(kids(kid(e, 'parameters'), 'param').map((p) => [p.attrs.name, p.attrs.value ?? p.text]))

export function readTeamCityXml(text: string, file: string, names?: Names): Pipeline {
  const ctx: Ctx = { notes: [] }
  const root = readXml(text)
  const name = root ? kid(root, 'name')?.text.trim() || file.split('/').at(-1)!.replace(/\.xml$/, '') : 'teamcity'
  const settings = kid(root, 'settings')
  const id = file.split('/').at(-1)!.replace(/\.xml$/, '')
  const bt: BuildType = { id, name, line: root?.line ?? 1, steps: [], params: [], triggers: [], deps: [], artifacts: [], windows: false, composite: false }
  const options = Object.fromEntries(kids(kid(settings, 'options'), 'option').map((o) => [o.attrs.name, o.attrs.value]))
  bt.artifacts = artifactPaths(options.artifactRules)
  if (options.buildConfigurationType === 'COMPOSITE') bt.composite = true
  if (kid(settings, 'template') || root?.attrs.templates) ctx.notes.push({ kind: 'other', topic: 'template', where: 'file', what: `${name} is based on a template: what it takes from the template is missing.` })

  for (const p of kids(kid(settings, 'parameters'), 'param')) {
    const spec = p.attrs.spec ?? ''
    const kind = spec.split(/\s/)[0]
    const sa = Object.fromEntries([...spec.matchAll(/(\w+)='([^']*)'/g)].map((m) => [m[1], m[2]]))
    const prompt = sa.display === 'prompt'
    const base = { name: p.attrs.name, value: p.attrs.value ?? '', line: p.line, ...(sa.label ? { label: sa.label } : {}) }
    if (kind === 'password') bt.params.push({ ...base, value: '', kind: 'password' })
    else if (kind === 'select') bt.params.push({ ...base, kind: prompt ? 'prompt' : 'value', type: 'choice', options: Object.keys(sa).filter((k) => /^data_\d+$/.test(k)).sort((a, b) => Number(a.slice(5)) - Number(b.slice(5))).map((k) => sa[k]) })
    else if (kind === 'checkbox') bt.params.push({ ...base, kind: prompt ? 'prompt' : 'value', type: 'boolean' })
    else bt.params.push({ ...base, kind: prompt ? 'prompt' : 'value', type: 'string' })
  }
  for (const r of kids(kid(settings, 'build-runners'), 'runner')) bt.steps.push(xmlStep(r))
  for (const t of kids(kid(settings, 'build-triggers'), 'build-trigger')) {
    const p = paramMap(t)
    if (t.attrs.type === 'vcsTrigger') bt.triggers.push({ kind: 'push', branches: branchFilter(p.branchFilter, ctx, t.line) })
    else if (t.attrs.type === 'schedulingTrigger') {
      const policy = p.schedulingPolicy
      const cron =
        policy === 'daily' ? `${p.minute ?? '0'} ${p.hour ?? '0'} * * *`
        : policy === 'weekly' ? `${p.minute ?? '0'} ${p.hour ?? '0'} * * ${weekday(p.dayOfWeek ?? 'Sunday')}`
        : policy === 'cron' ? quartz(p.cronExpression_min, p.cronExpression_hour, p.cronExpression_dm, p.cronExpression_month, p.cronExpression_dw)
        : undefined
      if (cron) {
        bt.triggers.push({ kind: 'schedule', cron })
        ctx.notes.push({ kind: 'trigger', topic: 'schedule-time-zone', where: 'file', what: `TeamCity runs the schedule of ${name} in the server's time zone; the new schedule is in UTC: check the hours.`, line: t.line })
      } else ctx.notes.push({ kind: 'trigger', topic: 'schedule', where: 'file', what: `The schedule of ${name} could not be read: add it by hand.`, line: t.line })
    } else ctx.notes.push({ kind: 'trigger', topic: 'trigger', where: 'file', what: `The trigger ${t.attrs.type} of ${name} is not carried over.`, line: t.line })
  }
  for (const e of kids(kid(settings, 'build-extensions'), 'extension')) {
    if (e.attrs.type === 'pullRequests') bt.triggers.push({ kind: 'pull-request', branches: [] })
    else ctx.notes.push({ kind: 'plugin', topic: `teamcity-feature:${e.attrs.type}`, where: 'file', what: `The build feature ${e.attrs.type} of ${name} is not carried over.`, line: e.line })
  }
  for (const d of kids(kid(settings, 'snapshot-dependencies'), 'depend-on')) bt.deps.push(d.attrs.sourceBuildTypeId)
  for (const r of kid(settings, 'requirements')?.children ?? []) requirement(bt, r.name, r.attrs.name, r.attrs.value, ctx, r.line)
  return buildPipeline([bt], [], file, slug(name), ctx, names)
}

function xmlStep(r: El): RawStep {
  const p = paramMap(r)
  const mode: Mode = p['teamcity.step.mode'] === 'execute_always' ? 'always' : p['teamcity.step.mode'] === 'execute_if_failed' ? 'failure' : 'normal'
  const common = { name: r.attrs.name || r.attrs.type, mode, line: r.line, ...(p['teamcity.build.workingDir'] ? { dir: p['teamcity.build.workingDir'] } : {}), ...(p['plugin.docker.imageId'] ? { image: p['plugin.docker.imageId'] } : {}) }
  const join = (...parts: (string | undefined)[]) => parts.filter((x) => x && x.trim()).join(' ')
  switch (r.attrs.type) {
    case 'simpleRunner':
      if (p['use.custom.script'] === 'false' && p['command.executable']) return { ...common, kind: 'command', text: join(p['command.executable'], p['command.parameters']) }
      if (p['script.content'] !== undefined) return { ...common, kind: 'script', text: p['script.content'] }
      break
    case 'jetbrains_powershell':
      if (p.jetbrains_powershell_script_mode === 'FILE' && p.jetbrains_powershell_script_file) return { ...common, kind: 'powershell', text: join(`& "./${p.jetbrains_powershell_script_file}"`, p.jetbrains_powershell_scriptArguments) }
      if (p.jetbrains_powershell_script_code !== undefined) return { ...common, kind: 'powershell', text: join(p.jetbrains_powershell_script_code, p.jetbrains_powershell_scriptArguments) }
      break
    case 'Maven2':
      return { ...common, kind: 'command', text: join('mvn', p.goals, p.runnerArgs, p.pomLocation && `-f ${p.pomLocation}`) }
    case 'gradle-runner':
      return { ...common, kind: 'command', text: join(p['ui.gradleRunner.gradle.wrapper.useWrapper'] === 'false' ? 'gradle' : './gradlew', p['ui.gradleRunner.gradle.build.file'] && `-b ${p['ui.gradleRunner.gradle.build.file']}`, p['ui.gradleRunner.gradle.tasks.names'], p['ui.gradleRunner.additional.gradle.cmd.params']) }
    case 'dotnet':
      if (p.command) return { ...common, kind: 'command', text: join('dotnet', p.command, p.paths, p.configuration && `-c ${p.configuration}`, p.args) }
      break
    case 'nodejs-runner':
      if (p.shellScript !== undefined) return { ...common, kind: 'script', text: p.shellScript }
      break
  }
  const lines = Object.entries(p).map(([k, v]) => `  ${k} = ${v}`)
  return { ...common, kind: 'unknown', original: [`runner '${common.name}' (${r.attrs.type})`, ...lines].join('\n'), runner: r.attrs.type }
}

/* ---------------- both ---------------- */

/** `+:<default>`, `+:release/*`, `-:…` lines; <default> becomes main, with a note. */
function branchFilter(filter: string | undefined, ctx: Ctx, line: number): string[] {
  if (!filter?.trim()) return []
  const out: string[] = []
  for (const raw of filter.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const include = !raw.startsWith('-:')
    const pattern = raw.replace(/^[+-]:/, '').replace(/^refs\/heads\//, '')
    if (!include) {
      ctx.notes.push({ kind: 'trigger', topic: 'branch-filter', where: 'file', what: `The branch filter leaves out ${pattern}: add that to the trigger by hand.`, line })
      continue
    }
    if (pattern === '*') return []
    if (pattern === '<default>') {
      ctx.notes.push({ kind: 'trigger', topic: 'default-branch', where: 'file', what: "TeamCity's default branch became main: change it if yours is called something else.", line })
      out.push('main')
    } else out.push(pattern)
  }
  return [...new Set(out)]
}

function requirement(bt: BuildType, kind: string, name: string | undefined, value: string | undefined, ctx: Ctx, line: number): void {
  if (name === 'teamcity.agent.jvm.os.name' || name === 'teamcity.agent.os.family') {
    if (/windows/i.test(value ?? '')) bt.windows = true
    return
  }
  if (name === 'teamcity.agent.name' && value && (kind === 'equals' || kind === 'contains')) {
    bt.label = value
    ctx.notes.push({ kind: 'runner', topic: 'runner-label', where: 'server', what: `Make a runner available for the TeamCity agent '${value}' (${bt.name}).`, line, subject: value })
    return
  }
  ctx.notes.push({ kind: 'runner', topic: 'agent-requirement', where: 'server', what: `${bt.name} needs an agent where ${name ?? '?'} ${kind} ${value ?? ''}: make such a runner available.`.replace(/ +:/, ':'), line })
}

/** Artifact rules: what each line publishes (the part before =>). */
function artifactPaths(rules: string | undefined): string[] {
  return (rules ?? '')
    .split(/\n|,/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('-:'))
    .map((l) => l.replace(/^\+:/, '').split('=>')[0].trim())
    .filter(Boolean)
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const weekday = (d: string) => String(Math.max(0, DAYS.indexOf(d.toLowerCase())))

/** Quartz cron fields (with seconds and `?`) as five-field cron. */
function quartz(min?: string, hour?: string, dm?: string, month?: string, dw?: string): string | undefined {
  if (min === undefined || hour === undefined) return undefined
  const f = (x: string | undefined) => (!x || x === '?' ? '*' : x)
  return [f(min), f(hour), f(dm), f(month), f(dw)].join(' ')
}

/**
 * A TeamCity reference (%env.X%, %build.number%, %deploy.target%) as the environment variable the
 * writers define, in the step's shell; `%%` is a literal percent sign.
 */
export function references(text: string, shell: Shell, defined: Set<string>, unknown: Set<string>): string {
  const ref = (name: string) => (shell === 'bat' ? `%${name}%` : shell === 'powershell' ? `$env:${name}` : `\${${name}}`)
  return text.replace(/%%|%([A-Za-z_][\w.-]*)%/g, (_m, p: string | undefined) => {
    if (!p) return '%'
    if (!BUILT_IN[p] && !defined.has(p)) unknown.add(p) // an agent's own env.X too: it has to be set somewhere
    return ref(envName(p))
  })
}

function buildPipeline(bts: BuildType[], projectParams: Param[], file: string, name: string, ctx: Ctx, names?: Names): Pipeline {
  const all = [...projectParams, ...bts.flatMap((b) => b.params)]
  const defined = new Set(all.map((p) => p.name))
  const unknown = new Set<string>()
  const parameters: Parameter[] = []
  const variable = (p: Param): Variable => {
    const n = envName(p.name)
    if (p.kind === 'password') return { name: n, value: { secret: names?.secrets?.[p.name] ?? n } }
    if (p.kind === 'prompt') {
      if (!parameters.some((q) => q.name === n)) parameters.push({ name: n, type: p.type ?? 'string', ...(p.value !== '' ? { default: p.value } : {}), ...(p.options ? { choices: p.options } : {}), ...(p.label ? { description: p.label } : {}) })
      return { name: n, value: { parameter: n } }
    }
    return { name: n, value: { text: references(p.value, 'sh', defined, unknown) } }
  }
  for (const p of all.filter((x) => x.kind === 'password')) ctx.notes.push({ kind: 'secret', topic: 'secret', where: 'server', what: `Create the secret ${names?.secrets?.[p.name] ?? envName(p.name)}: the TeamCity password parameter '${p.name}'.`, subject: p.name })

  // Which triggers start each build type: its own, and those of every build type that needs it.
  // No trigger of its own: started by hand (before passing them on, so what it needs runs then too).
  const effective = new Map(bts.map((b) => [b.id, new Set<Trigger['kind']>(b.triggers.length ? b.triggers.map((t) => t.kind) : ['manual'])]))
  for (let changed = true; changed; ) {
    changed = false
    for (const b of bts) for (const d of b.deps) {
      const target = effective.get(d)
      if (!target) continue
      for (const k of effective.get(b.id)!) if (!target.has(k)) target.add(k), (changed = true)
    }
  }

  const triggers: Trigger[] = []
  const branches = (kind: 'push' | 'pull-request') => {
    const lists = bts.flatMap((b) => b.triggers.filter((t) => t.kind === kind).map((t) => ('branches' in t ? t.branches : [])))
    if (!lists.length) return
    triggers.push({ kind, branches: lists.some((l) => !l.length) ? [] : [...new Set(lists.flat())] })
  }
  branches('push')
  branches('pull-request')
  for (const cron of new Set(bts.flatMap((b) => b.triggers.flatMap((t) => (t.kind === 'schedule' ? [t.cron] : []))))) triggers.push({ kind: 'schedule', cron })
  if ([...effective.values()].some((s) => s.has('manual'))) triggers.push({ kind: 'manual' })
  const kinds = new Set(triggers.map((t) => t.kind))

  const ids = new Map<string, string>()
  for (const b of bts) {
    let id = slug(b.id)
    while ([...ids.values()].includes(id)) id += '-2'
    ids.set(b.id, id)
  }
  const jobs: Job[] = []
  for (const b of order(bts)) {
    for (const d of b.deps) if (!ids.has(d)) ctx.notes.push({ kind: 'other', topic: 'upstream', where: 'file', what: `${b.name} needs ${d} first, which is not in this file: start this pipeline after that one's, or join them.`, line: b.line })
    if (b.composite) {
      ctx.notes.push({ kind: 'other', topic: 'composite', where: 'file', what: `${b.name} is a composite build: it only groups the others, so it is left out.`, line: b.line })
      continue
    }
    const images = [...new Set(b.steps.flatMap((s) => (s.image ? [s.image] : [])))]
    if (images.length > 1) ctx.notes.push({ kind: 'runner', topic: 'images', where: 'file', what: `The steps of ${b.name} run in different images (${images.join(', ')}): the job runs in the first.`, line: b.line })
    const agent: Agent | undefined = images.length ? { kind: 'image', image: images[0] } : b.label ? { kind: 'label', label: b.label } : undefined
    const env = b.params.map(variable)
    const job: Job = { id: ids.get(b.id)!, name: b.name, needs: b.deps.flatMap((d) => (ids.has(d) ? [ids.get(d)!] : [])), groups: [], post: emptyPost(), ...(agent ? { agent } : {}) }
    const set = effective.get(b.id)!
    if ([...kinds].some((k) => !set.has(k))) {
      const events: Condition[] = [...set].map((k) => ({ event: k }))
      job.when = events.length === 1 ? events[0] : { any: events }
    }
    const shellOf = (s: RawStep): Shell => (s.kind === 'powershell' ? 'powershell' : b.windows ? 'bat' : 'sh')
    for (const s of b.steps) {
      let step: Step
      if (s.kind === 'unknown') {
        step = { kind: 'unknown', original: s.original, line: s.line }
        ctx.notes.push({ kind: 'plugin', topic: `teamcity-runner:${s.runner}`, where: 'file', what: `The step '${s.name}' of ${b.name} needs converting by hand.`, line: s.line })
      } else {
        const shell = shellOf(s)
        const text = references(s.text, shell, defined, unknown)
        const tool = databaseTools(text)[0]
        const extra = s.dir ? { dir: s.dir } : {}
        step = tool ? { kind: 'database', tool, shell, text, ...extra, line: s.line } : { kind: 'script', shell, text, ...extra, line: s.line }
      }
      if (s.mode === 'always') job.post.always.push(step)
      else if (s.mode === 'failure') job.post.failure.push(step)
      else job.groups.push({ name: s.name, env, steps: [step], post: emptyPost() })
    }
    if (b.artifacts.length) job.groups.push({ name: 'Artifacts', env: [], steps: [{ kind: 'artifact', paths: b.artifacts, line: b.line }], post: emptyPost() })
    if (!job.groups.length && env.length) job.groups.push({ name: b.name, env, steps: [], post: emptyPost() })
    jobs.push(job)
  }
  for (const p of [...unknown].sort()) ctx.notes.push({ kind: 'other', topic: 'teamcity-parameter', where: 'server', what: `The TeamCity parameter %${p}% is not in the file: define ${envName(p)} on the new platform, or change the script.` })
  ctx.notes.push({ kind: 'other', topic: 'teamcity-ui', where: 'server', what: 'Settings made in the TeamCity UI and not in these files (agent pools, VCS roots, triggers on other projects) are not carried over: check the project there.' })

  return { path: file, source: 'teamcity', name, triggers, parameters, env: projectParams.map(variable), agent: { kind: 'any' }, jobs, notes: ctx.notes }
}

/** Build types in dependency order, keeping the file's order where it does not matter. */
function order(bts: BuildType[]): BuildType[] {
  const done = new Set<string>()
  const out: BuildType[] = []
  const visit = (b: BuildType, path: Set<string>) => {
    if (done.has(b.id) || path.has(b.id)) return
    path.add(b.id)
    for (const d of b.deps) {
      const dep = bts.find((x) => x.id === d)
      if (dep) visit(dep, path)
    }
    done.add(b.id)
    out.push(b)
  }
  for (const b of bts) visit(b, new Set())
  return out
}

const oneLine = (s: string) => {
  const first = s.trim().split('\n')[0].trim()
  return first.length > 80 ? first.slice(0, 77) + '…' : first + (s.trim().includes('\n') ? ' …' : '')
}
