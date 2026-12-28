// Jobs on a Jenkins server, from their config.xml: a copy of JENKINS_HOME/jobs, or what
// `stagetwo fetch` saves. Pipeline jobs with their script in the job are read as a Jenkinsfile;
// freestyle jobs step by step. Both take the job's own triggers and parameters. Jobs that take their
// Jenkinsfile from a repository (Pipeline from SCM, multibranch) are not read here: their pipeline is
// in that repository, which goes in the project instead.

import { jenkinsCron, readJenkins } from './jenkins.ts'
import { emptyPost, jobRef, jobSteps, secretFor, slug, type Agent, type Names, type Note, type Parameter, type Pipeline, type Shell, type Step, type StepGroup, type Trigger, type Variable } from './model.ts'
import { databaseTools } from './scan.ts'
import { kid, kids, readXml, type El } from './xml.ts'

export type JobInfo =
  | { kind: 'pipeline'; root: El; script: El }
  | { kind: 'freestyle'; root: El }
  /** the Jenkinsfile is in a repository */
  | { kind: 'repository'; url?: string; script?: string }
  /** a folder, a Maven or matrix job: nothing StageTwo reads */
  | { kind: 'other'; type: string }

/** Whether a file is a job's config.xml in a jobs folder: jobs/<name>/config.xml, at any depth of folders. */
export const isJobConfig = (rel: string) => {
  const parts = rel.split('/')
  return parts.at(-1) === 'config.xml' && parts.at(-3) === 'jobs'
}

/** The job's full name from its path: jobs/team/jobs/deploy/config.xml -> team/deploy. */
export const jobName = (rel: string) => rel.split('/').filter((_p, i, all) => all[i - 1] === 'jobs').join('/')

/** The first element with this name under e, depth first. */
function find(e: El | undefined, name: string): El | undefined {
  for (const c of e?.children ?? []) {
    if (c.name === name) return c
    const deeper = find(c, name)
    if (deeper) return deeper
  }
  return undefined
}

/** A class name without its package: hudson.tasks.Shell -> Shell. */
const short = (name: string) => name.split('.').at(-1)!
const textOf = (e: El | undefined, name: string) => kid(e, name)?.text.trim() || undefined

export function jobKind(text: string): JobInfo {
  const root = readXml(text)
  if (!root) return { kind: 'other', type: 'empty' }
  if (root.name === 'flow-definition') {
    const def = kid(root, 'definition')
    const cls = def?.attrs.class ?? ''
    const script = kid(def, 'script')
    if (cls.endsWith('CpsFlowDefinition') && script) return { kind: 'pipeline', root, script }
    if (cls.endsWith('CpsScmFlowDefinition')) return { kind: 'repository', url: find(def, 'url')?.text.trim(), script: textOf(def, 'scriptPath') }
  }
  if (root.name === 'project') return { kind: 'freestyle', root }
  if (short(root.name) === 'WorkflowMultiBranchProject') {
    const owner = find(root, 'repoOwner')?.text.trim()
    const repository = find(root, 'repository')?.text.trim()
    const url = find(root, 'remote')?.text.trim() ?? (owner && repository ? `https://github.com/${owner}/${repository}` : undefined)
    return { kind: 'repository', url, script: find(root, 'scriptPath')?.text.trim() }
  }
  return { kind: 'other', type: short(root.name) }
}

export function readJenkinsJob(text: string, file: string, names?: Names): Pipeline {
  const info = jobKind(text)
  const job = jobName(file)
  let p: Pipeline
  let triggersIn: El | undefined
  if (info.kind === 'pipeline') {
    p = readJenkins(info.script.text, file, job, names, job)
    // The script starts on the line of <script>: the notes and steps point into config.xml.
    const off = info.script.line - 1
    for (const n of p.notes) if (n.line) n.line += off
    for (const j of p.jobs) for (const s of jobSteps(j)) s.line += off
    for (const j of p.jobs) if (j.approval) j.approval.line += off
    for (const t of p.triggers) if (t.kind === 'after' && t.line) t.line += off
    triggersIn = kid(find(info.root, 'org.jenkinsci.plugins.workflow.job.properties.PipelineTriggersJobProperty'), 'triggers')
  } else if (info.kind === 'freestyle') {
    p = freestyle(info.root, file, job, names)
    triggersIn = kid(info.root, 'triggers')
  } else if (info.kind === 'repository') {
    throw new Error(`the job takes its pipeline from ${info.url ?? 'a repository'}${info.script ? ` (${info.script})` : ''}: add that repository to the project`)
  } else throw new Error(`a ${info.type} job is not something StageTwo converts`)

  const root = info.root
  const branches = kids(find(root, 'branches'), 'hudson.plugins.git.BranchSpec').map((b) => (textOf(b, 'name') ?? '').replace(/^(\*\/|refs\/heads\/|origin\/)/, '')).filter((b) => b && b !== '**' && b !== '*')
  const found = jobTriggers(triggersIn, p.name, job, branches, p.notes)
  for (const t of [...found, { kind: 'manual' } as Trigger]) if (!p.triggers.some((x) => JSON.stringify(x) === JSON.stringify(t))) p.triggers.push(t)
  for (const q of jobParameters(find(root, 'parameterDefinitions'), p.notes)) if (!p.parameters.some((x) => x.name === q.name)) p.parameters.push(q)
  if (textOf(root, 'disabled') === 'true') p.notes.push({ kind: 'other', topic: 'disabled', where: 'server', what: 'The job is disabled on Jenkins: check whether it still needs moving.' })
  return p
}

function jobTriggers(list: El | undefined, name: string, job: string, branches: string[], notes: Note[]): Trigger[] {
  const out: Trigger[] = []
  for (const t of list?.children ?? []) {
    const type = short(t.name)
    if (type === 'TimerTrigger') {
      for (const line of (textOf(t, 'spec') ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
        const cron = jenkinsCron(line, name)
        if (cron) out.push({ kind: 'schedule', cron })
        else notes.push({ kind: 'trigger', topic: 'schedule', where: 'file', what: `The schedule '${line}' could not be read: add it by hand.`, line: t.line })
      }
      notes.push({ kind: 'trigger', topic: 'schedule-time-zone', where: 'file', what: "Jenkins runs schedules in the server's time zone; the new schedule is in UTC: check the hours.", line: t.line })
    } else if (type === 'SCMTrigger' || type.endsWith('PushTrigger')) out.push({ kind: 'push', branches })
    else if (type === 'GhprbTrigger' || type.endsWith('PullRequestTrigger')) out.push({ kind: 'pull-request', branches: [] })
    else if (type === 'ReverseBuildTrigger') {
      const level = textOf(kid(t, 'threshold'), 'name') ?? 'SUCCESS'
      if (level !== 'SUCCESS') notes.push({ kind: 'trigger', topic: 'upstream', where: 'file', what: `Jenkins also started this job when the upstream job ended ${level.toLowerCase()}; now only when it succeeds.`, line: t.line })
      for (const up of (textOf(t, 'upstreamProjects') ?? '').split(',').map((x) => x.trim()).filter(Boolean)) out.push({ kind: 'after', pipeline: slug(jobRef(up, job)), line: t.line })
    }
    else notes.push({ kind: 'trigger', topic: `jenkins-trigger:${type}`, where: 'file', what: `The trigger ${type} is not carried over.`, line: t.line })
  }
  return out
}

function jobParameters(list: El | undefined, notes: Note[]): Parameter[] {
  const out: Parameter[] = []
  for (const d of list?.children ?? []) {
    const type = short(d.name)
    const name = textOf(d, 'name')
    if (!name) continue
    const description = textOf(d, 'description')
    const dflt = textOf(d, 'defaultValue')
    const base = { name, ...(description ? { description } : {}) }
    if (type === 'StringParameterDefinition' || type === 'TextParameterDefinition' || type === 'PasswordParameterDefinition') {
      out.push({ ...base, type: 'string', ...(dflt !== undefined && type !== 'PasswordParameterDefinition' ? { default: dflt } : {}) })
      if (type === 'PasswordParameterDefinition') notes.push({ kind: 'secret', topic: 'password-parameter', where: 'file', what: `The password parameter ${name} became a plain input: use a secret instead.`, line: d.line })
    } else if (type === 'BooleanParameterDefinition') out.push({ ...base, type: 'boolean', default: dflt ?? 'false' })
    else if (type === 'ChoiceParameterDefinition') {
      const choices = (find(d, 'a') ?? kid(d, 'choices'))?.children.filter((c) => c.name === 'string').map((c) => c.text) ?? []
      out.push({ ...base, type: 'choice', choices, ...(choices[0] ? { default: choices[0] } : {}) })
    } else notes.push({ kind: 'plugin', topic: 'parameter', where: 'file', what: `The ${type} parameter ${name} is not carried over.`, line: d.line })
  }
  return out
}

/** An element and the values under it, for a step that is kept as it was. */
function describe(e: El): string {
  const lines: string[] = []
  const walk = (x: El, prefix: string) => {
    for (const c of x.children) {
      if (c.children.length) walk(c, `${prefix}${c.name}.`)
      else if (c.text.trim()) lines.push(`  ${prefix}${c.name} = ${c.text.trim().replace(/\n/g, '\\n')}`)
    }
  }
  walk(e, '')
  return [`${short(e.name)} (${e.name})`, ...lines].join('\n')
}

const SHELLS: Record<string, Shell> = { Shell: 'sh', BatchFile: 'bat', PowerShell: 'powershell' }

function freestyle(root: El, file: string, job: string, names?: Names): Pipeline {
  const notes: Note[] = []
  const secrets = new Map<string, string>()
  const secret = (id: string, what: string) => {
    secrets.set(id, what)
    return secretFor(names, id)
  }

  const label = textOf(root, 'assignedNode')
  let agent: Agent = { kind: 'any' }
  if (label && textOf(root, 'canRoam') !== 'true') {
    agent = { kind: 'label', label }
    notes.push({ kind: 'runner', topic: 'runner-label', where: 'server', what: `Make a runner available for the Jenkins label '${label}'.`, line: kid(root, 'assignedNode')!.line, subject: label })
  }

  const scm = kid(root, 'scm')
  const cls = scm?.attrs.class ?? ''
  if (cls.endsWith('GitSCM')) {
    const url = find(scm, 'url')?.text.trim()
    if (url) notes.push({ kind: 'other', topic: 'checkout-repository', where: 'server', what: `The job checks out ${url}: put the converted file in that repository.`, line: scm!.line })
  } else if (cls && !cls.endsWith('NullSCM')) notes.push({ kind: 'other', topic: 'checkout-other', where: 'file', what: `The checkout (${short(cls)}) is not carried over: check out the code by hand.`, line: scm!.line })

  // Credentials bound for the whole build, the freestyle way of withCredentials.
  const env: Variable[] = []
  let timeout: number | undefined
  for (const w of kid(root, 'buildWrappers')?.children ?? []) {
    const type = short(w.name)
    if (type === 'SecretBuildWrapper') {
      for (const b of kid(w, 'bindings')?.children ?? []) {
        const id = textOf(b, 'credentialsId')
        const bt = short(b.name)
        const bind = (variable: string | undefined, suffix = '', part = '') => variable && id && env.push({ name: variable, value: { secret: secret(id + suffix, `${part}the Jenkins credential '${id}'`) } })
        if (bt === 'StringBinding' || bt === 'FileBinding') bind(textOf(b, 'variable'))
        else if (bt === 'UsernamePasswordMultiBinding') bind(textOf(b, 'usernameVariable'), '-user', 'the user name of '), bind(textOf(b, 'passwordVariable'), '-password', 'the password of ')
        else if (bt === 'SSHUserPrivateKeyBinding') bind(textOf(b, 'keyFileVariable'), '-key', 'the private key of ')
        else notes.push({ kind: 'secret', topic: 'credential-binding', where: 'file', what: `The credential binding ${bt} is not carried over.`, line: b.line })
        if (bt === 'FileBinding' || bt === 'SSHUserPrivateKeyBinding') notes.push({ kind: 'secret', topic: 'secret-file', where: 'file', what: `The credential '${id}' is now its content in a variable: write it to a file in the step.`, line: b.line })
      }
    } else if (type === 'BuildTimeoutWrapper' && /AbsoluteTimeOutStrategy$/.test(kid(w, 'strategy')?.attrs.class ?? '') && Number(textOf(kid(w, 'strategy'), 'timeoutMinutes')) > 0) {
      timeout = Number(textOf(kid(w, 'strategy'), 'timeoutMinutes'))
    } else if (!/Timestamper|AnsiColor|WorkspaceCleanup|PreBuildCleanup/.test(type)) notes.push({ kind: 'plugin', topic: `jenkins-wrapper:${type}`, where: 'file', what: `The build environment setting ${type} is not carried over.`, line: w.line })
  }

  const windows = (kid(root, 'builders')?.children ?? []).some((b) => short(b.name) === 'BatchFile')
  const steps: Step[] = []
  for (const b of kid(root, 'builders')?.children ?? []) {
    const type = short(b.name)
    const shell = SHELLS[type]
    const command = textOf(b, 'command')
    const text = shell && command !== undefined ? command : type === 'Maven' && textOf(b, 'targets') ? `mvn ${textOf(b, 'targets')}` : undefined
    const from = type === 'CopyArtifact' ? (textOf(b, 'project') ?? textOf(b, 'projectName')) : undefined
    if (from) {
      const filter = (textOf(b, 'filter') ?? '').split(',').map((x) => x.trim()).filter(Boolean)
      steps.push({ kind: 'download', from: slug(jobRef(from, job)), paths: filter.length ? filter : ['**'], line: b.line })
      continue
    }
    if (text === undefined) {
      steps.push({ kind: 'unknown', original: describe(b), line: b.line })
      notes.push({ kind: 'plugin', topic: `jenkins-builder:${type}`, where: 'file', what: `The build step '${type}' needs converting by hand.`, line: b.line })
      continue
    }
    const sh = shell ?? (windows ? 'bat' : 'sh')
    const tool = databaseTools(text)[0]
    steps.push(tool ? { kind: 'database', tool, shell: sh, text, line: b.line } : { kind: 'script', shell: sh, text, line: b.line })
  }

  const groups: StepGroup[] = [{ name: 'Build', env, steps, post: emptyPost() }]
  const post = emptyPost()
  const starts: { pipeline: string; line: number }[] = []
  const paths = (s: string | undefined) => (s ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  for (const pub of kid(root, 'publishers')?.children ?? []) {
    const type = short(pub.name)
    const artifacts = textOf(pub, 'artifacts')
    if (type === 'ArtifactArchiver' && artifacts) groups.push({ name: 'Artifacts', env: [], steps: [{ kind: 'artifact', paths: paths(artifacts), line: pub.line }], post: emptyPost() })
    // Jenkins publishes test results whether the build passed or failed.
    else if (type === 'JUnitResultArchiver' && textOf(pub, 'testResults')) post.always.push({ kind: 'test-results', paths: paths(textOf(pub, 'testResults')), line: pub.line })
    else if (type === 'BuildTrigger' && textOf(pub, 'childProjects') && (textOf(kid(pub, 'threshold'), 'name') ?? 'SUCCESS') === 'SUCCESS') starts.push(...paths(textOf(pub, 'childProjects')).map((c) => ({ pipeline: slug(jobRef(c, job)), line: pub.line })))
    else notes.push({ kind: 'plugin', topic: `jenkins-publisher:${type}`, where: 'file', what: `The post-build action '${type}' is not carried over.`, line: pub.line })
  }

  for (const [id, what] of [...secrets].sort(([a], [b]) => (a < b ? -1 : 1))) notes.push({ kind: 'secret', topic: 'secret', where: 'server', what: `Create the secret ${secretFor(names, id)}: ${what}.`, subject: id })
  return { path: file, source: 'jenkins', name: slug(job), triggers: [], parameters: [], env: [], agent, jobs: [{ id: 'build', name: 'Build', needs: [], groups, post, ...(timeout ? { timeout } : {}) }], notes, ...(starts.length ? { starts } : {}) }
}
