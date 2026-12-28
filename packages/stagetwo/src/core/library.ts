// A Jenkins shared library's step (vars/<step>.groovy) as a pipeline: the step's `call(...)` body is
// what runs, its parameters are the inputs. The Groovy reader does not follow `def call(...) { }`, so
// the signature and body are cut out here, each use of a parameter is rewritten to `params.X` (which
// the Jenkins reader turns into the variable X), and the result goes through the Jenkins reader as a
// Jenkinsfile. Only `call` is read: other methods in the file stay Groovy to-dos.

import { tokenize } from './groovy.ts'
import { readJenkins } from './jenkins.ts'
import { jobSteps, secretName, slug, type LibraryStep, type Names, type Note, type Parameter, type Pipeline, type Post, type SharedShape, type Step } from './model.ts'

export const isLibraryStep = (rel: string) => /^vars\/[A-Za-z_][\w]*\.groovy$/.test(rel)

const unquote = (s: string) => s.trim().replace(/^(['"])(.*)\1$/, '$2')

/** The text between the braces that open at `from` (the index of a `{`), and the line it starts on. */
function block(text: string, from: number): { body: string; line: number } | undefined {
  let depth = 0
  let open: { end: number; line: number } | undefined
  for (const t of tokenize(text)) {
    if (t.t !== 'p' || t.start < from || (t.v !== '{' && t.v !== '}')) continue
    if (t.v === '{') {
      if (!depth++) open = t
    } else if (!--depth) return { body: text.slice(open!.end, t.start), line: open!.line }
  }
}

/** vars/<step>.groovy of the library `library` as a pipeline: its parameters are the step's inputs. */
export function readLibraryStep(text: string, file: string, library: string, names?: Names): Pipeline {
  const step = file.replace(/^.*\//, '').replace(/\.groovy$/, '')
  const header = /\bdef\s+call\s*\(([^)]*)\)\s*\{/.exec(text)
  const cut = header && block(text, header.index + header[0].length - 1)
  const p: Pipeline = { path: file, source: 'jenkins', name: slug(step), triggers: [], parameters: [], env: [], agent: { kind: 'any' }, jobs: [], notes: [] }
  if (!header || !cut) {
    p.notes.push({ kind: 'shared-library', topic: 'shared-library', where: 'file', what: `The library step ${step} has no call(): convert it by hand.` })
    return p
  }

  // the upper-case variable -> its parameter, in signature order for positional ones, else first use;
  // two names that are one variable (dbURL, dbUrl) are one parameter, with a to-do
  const found = new Map<string, Parameter>()
  const clashes = new Set<string>()
  const add = (name: string, def?: string) => {
    const x = found.get(secretName(name)) ?? { name: secretName(name), type: 'string' as const, description: name }
    if (x.description !== name) clashes.add(`The inputs ${x.description} and ${name} of the library step ${step} are both the input ${x.name} on the new platforms: rename one of them.`)
    if (def !== undefined) x.default = def
    found.set(x.name, x)
    return x.name
  }
  const alias = new Map<string, string>() // a name in the body -> its variable
  let body = cut.body
  const map = /\bMap\s+(\w+)/.exec(header[1])?.[1]
  if (map) {
    // a default: 'x', "x" without ${}, a number, true or false; error(...) means there is none
    const lit = `(?:'([^']*)'|"([^"$]*)"|(\\d+(?:\\.\\d+)?|true|false)|error\\s*\\([^)]*\\))`
    const def = (a?: string, b?: string, c?: string) => a ?? b ?? c
    // m.get('x', d) is m.x with the default d
    body = body.replace(new RegExp(`\\b${map}\\.get\\(\\s*['"](\\w+)['"]\\s*(?:,\\s*${lit}\\s*)?\\)`, 'g'), (_, x: string, a?: string, b?: string, c?: string) => (add(x, def(a, b, c)), `${map}.${x}`))
    // a method of the Map (containsKey(), another get()) is not an input: it stays Groovy
    for (const m of body.matchAll(new RegExp(`\\b${map}\\.(\\w+)\\b(?!\\s*\\()`, 'g'))) add(m[1])
    // `def v = m.x ?: 'd'` names x as v and gives it a default; the line goes, empty so the others keep their numbers
    body = body.replace(new RegExp(`^[ \\t]*def\\s+(\\w+)\\s*=\\s*${map}\\.(\\w+)(?:\\s*\\?:\\s*${lit})?[ \\t]*$`, 'gm'), (_, v: string, x: string, a?: string, b?: string, c?: string) => (alias.set(v, add(x, def(a, b, c))), ''))
    body = body.replace(new RegExp(`\\b${map}\\.(\\w+)\\s*\\?:\\s*${lit}`, 'g'), (_, x: string, a?: string, b?: string, c?: string) => (add(x, def(a, b, c)), `${map}.${x}`))
    alias.set(map, '')
  } else {
    for (const part of header[1].split(',').filter((s) => s.trim())) {
      const m = /^\s*(?:\w+\s+)?(\w+)\s*(?:=\s*(.+?))?\s*$/.exec(part)
      if (m) alias.set(m[1], add(m[1], m[2] === undefined ? undefined : unquote(m[2])))
    }
  }

  // each use becomes params.X; `${v}` is written bare ($params.X) unless a word character follows it
  const ref = (x: string, m: string, at: number, all: string) => (/[\w.]/.test(all[at + m.length] ?? '') ? `\${params.${x}}` : `$params.${x}`)
  // Groovy fills in no single-quoted string: a $v there is the shell's, and m.x is text
  if (map) {
    body = outsideSingle(body, (all) => all.replace(new RegExp(`\\$\\{\\s*${map}\\.(\\w+)\\s*\\}|\\b${map}\\.(\\w+)\\b(?!\\s*\\()`, 'g'), (m, a: string | undefined, b: string | undefined, at: number) => (a ? ref(secretName(a), m, at, all) : `params.${secretName(b!)}`)))
  }
  for (const [v, x] of alias) {
    if (!x) continue
    body = outsideSingle(body, (all) =>
      all
        .replace(new RegExp(`\\$\\{\\s*${v}\\s*\\}|\\$${v}\\b`, 'g'), (m, at: number) => ref(x, m, at, all))
        // a whole argument: `echo v`, `echo(v)`
        .replace(new RegExp(`(^[ \\t]*\\w+[ \\t(]+)${v}(?=[ \\t)]*$)`, 'gm'), `$1params.${x}`),
    )
  }

  const shape: SharedShape = /\bpipeline\s*\{/.test(body) || /\bstage\s*\(/.test(body) ? 'jobs' : 'steps'
  const wrap = /\bpipeline\s*\{/.test(body) ? '' : shape === 'jobs' ? 'node {\n' : `node {\n stage('${step}') {\n`
  const jenkinsfile = wrap ? `${wrap}${body}\n${shape === 'jobs' ? '' : ' }\n'}}` : body
  const read = readJenkins(jenkinsfile, file, library, names, undefined, library)

  // an input without a default is empty when a call leaves it out, as on Jenkins: every platform then
  // takes the call (Azure refuses a template call without a parameter that has no default), and a
  // copied-in call does not read another call's value
  // lines in the Jenkinsfile are the body's: move them to where they are in the file
  const offset = cut.line - 1 - wrap.split('\n').length + 1
  // and what is not converted names this file wherever it is copied to
  const moved = (list: Step[]) => list.map((s): Step => ({ ...s, line: s.line + offset, ...(s.kind === 'unknown' ? { file } : {}) }))
  const post = (x: Post): Post => ({ always: moved(x.always), success: moved(x.success), failure: moved(x.failure) })
  p.parameters = [...found.values()].map((x) => ({ ...x, default: x.default ?? '' }))
  p.jobs = read.jobs.map((j) => ({ ...j, groups: j.groups.map((g) => ({ ...g, steps: moved(g.steps), post: post(g.post) })), post: post(j.post) }))
  p.agent = read.agent
  p.env = read.env
  p.shared = { library, step, shape, ...(map ? { map: true as const } : {}) }
  p.notes = [...[...clashes].map((what): Note => ({ kind: 'other', topic: 'groovy', where: 'file', what })), ...read.notes.filter((n) => n.topic !== 'job-triggers').map((n) => (n.line ? { ...n, line: n.line + offset } : n))]
  return p
}

/** The text with f applied to each part outside its single-quoted strings. */
function outsideSingle(text: string, f: (s: string) => string): string {
  let out = ''
  let at = 0
  for (const t of tokenize(text)) {
    if (t.q !== 'single') continue
    out += f(text.slice(at, t.start)) + text.slice(t.start, t.end)
    at = t.end
  }
  return out + f(text.slice(at))
}

/** A library step as the readers of the pipelines that call it see it. */
export function libraryStep(p: Pipeline): LibraryStep {
  const { library, step, shape, map } = p.shared!
  const defaults = p.parameters.flatMap((x) => (x.default !== undefined ? [{ name: x.name, value: { text: x.default } }] : []))
  return { library, step, shape, inputs: p.parameters.map((x) => x.name), steps: shape === 'steps' && p.jobs[0] ? jobSteps(p.jobs[0]) : [], defaults, ...(map ? { map } : {}) }
}

/**
 * The steps of one library, read with each other's names: a call to another of its steps of the
 * 'steps' shape becomes that one's steps, with the call's inputs (and the defaults of those it
 * leaves out) as their variables. A call to a step already being copied in would never end: it
 * stays a to-do.
 */
export function inline(ps: Pipeline[]): void {
  // each step's own steps, before any is copied in
  const own = new Map(ps.flatMap((p) => (p.shared?.shape === 'steps' && p.jobs[0] ? [[p.shared.step, { p, steps: jobSteps(p.jobs[0]) }] as const] : [])))
  const expand = (list: Step[], stack: string[], notes: Note[]): Step[] =>
    list.flatMap((s): Step[] => {
      const callee = s.kind === 'library' ? own.get(s.step) : undefined
      if (s.kind !== 'library' || !callee) return [s]
      if (stack.includes(s.step)) {
        notes.push({ kind: 'plugin', topic: `jenkins-step:${s.step}`, where: 'file', what: `The step '${s.step}' needs converting by hand.`, line: s.line })
        return [{ kind: 'unknown', original: s.original, line: s.line }]
      }
      const defaults = callee.p.parameters.filter((x) => x.default !== undefined && !s.inputs.some((i) => i.name === x.name))
      const env = [...s.inputs, ...defaults.map((x) => ({ name: x.name, value: { text: x.default! } }))]
      return expand(callee.steps, [...stack, s.step], notes).map((x) => ((x.kind === 'script' || x.kind === 'database') && env.length ? { ...x, env: [...env, ...(x.env ?? [])] } : x))
    })
  for (const p of ps) {
    if (!p.shared) continue
    const go = (list: Step[]) => expand(list, [p.shared!.step], p.notes)
    const post = (x: Post): Post => ({ always: go(x.always), success: go(x.success), failure: go(x.failure) })
    p.jobs = p.jobs.map((j) => ({ ...j, groups: j.groups.map((g) => ({ ...g, steps: go(g.steps), post: post(g.post) })), post: post(j.post) }))
  }
}
