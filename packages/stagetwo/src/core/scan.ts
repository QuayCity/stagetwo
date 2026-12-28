// Finds the pipeline definitions in a repository and reads enough of each to say what it is:
// which CI server, which format, its stages or builds, and whether it deploys a database.
// This is recognition, not parsing: the converters that come later read each format properly.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { ioError } from './errors.ts'
import { isJobConfig, jobKind, jobName } from './jenkins-job.ts'
import { isLibraryStep } from './library.ts'

export type Source = 'jenkins' | 'teamcity'
export type Format = 'declarative' | 'scripted' | 'freestyle' | 'kotlin-dsl' | 'xml' | 'library' | 'unknown'
export type DatabaseTool = 'flyway' | 'liftoff' | 'sqlpackage' | 'sqlcmd'

export type Found = {
  /** relative to the scanned folder, with forward slashes */
  path: string
  source: Source
  format: Format
  /** Jenkins: stage names. TeamCity: build configuration names. */
  units: string[]
  unit: 'stage' | 'build'
  /** database tools the pipeline calls, in a fixed order */
  database: DatabaseTool[]
}

export type ScanResult = { root: string; pipelines: Found[] }

/** Folders that never hold a project's own pipelines, or are too big to walk (builds: a Jenkins job's history). */
const SKIP = new Set(['.git', 'builds', 'node_modules', 'build', 'dist', 'target', 'bin', 'obj', '.venv'])

const DATABASE: [DatabaseTool, RegExp][] = [
  ['flyway', /\bflyway\b/i],
  ['liftoff', /\bliftoff\b/i],
  ['sqlpackage', /\bsqlpackage\b|\.dacpac\b/i],
  ['sqlcmd', /\b(?:invoke-)?sqlcmd\b/i],
]

export function databaseTools(text: string): DatabaseTool[] {
  return DATABASE.filter(([, re]) => re.test(text)).map(([tool]) => tool)
}

export function isJenkinsfile(name: string): boolean {
  return name === 'Jenkinsfile' || name.startsWith('Jenkinsfile.') || name.endsWith('.jenkinsfile')
}

/** Comments out of Groovy, so a commented-out stage is not counted. Strings are left alone. */
function stripGroovyComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

export function readJenkinsfile(text: string): Pick<Found, 'format' | 'units'> {
  const code = stripGroovyComments(text)
  const format: Format = /^\s*pipeline\s*\{/m.test(code) ? 'declarative' : /\bnode\s*[({]/.test(code) ? 'scripted' : 'unknown'
  const units = [...code.matchAll(/\bstage\s*\(\s*(['"])(.*?)\1/g)].map((m) => m[2])
  return { format, units }
}

/** Build configurations in a TeamCity Kotlin DSL file: `object Build : BuildType({ name = "…" })`. */
export function readTeamCityKotlin(text: string): string[] {
  const code = stripGroovyComments(text) // Kotlin comments look the same
  const names: string[] = []
  const re = /\bobject\s+(\w+)\s*:\s*BuildType\s*\(/g
  for (const m of code.matchAll(re)) {
    // The display name is the first `name = "…"` after the declaration, when there is one.
    const after = code.slice(m.index + m[0].length, m.index + m[0].length + 2000)
    names.push(/\bname\s*=\s*"([^"]*)"/.exec(after)?.[1] ?? m[1])
  }
  return names
}

/** The name of a TeamCity build configuration in XML (`<build-type>…<name>…</name>`). */
export function readTeamCityXml(text: string): string[] | undefined {
  if (!/<build-type[\s>]/.test(text)) return undefined
  return [/<name>([^<]*)<\/name>/.exec(text)?.[1]?.trim() ?? '']
}

/** Every file under dir, in the same order on every machine (code points, not the locale's order). */
function* files(dir: string, rel = ''): Generator<string> {
  for (const entry of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const r = rel ? `${rel}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      // In a Jenkins jobs folder each folder is a job, and a job may well be called build or dist.
      if (!SKIP.has(entry.name) || path.posix.basename(rel) === 'jobs') yield* files(dir, r)
    } else if (entry.isFile()) yield r
  }
}

export function scan(root: string): ScanResult {
  const abs = path.resolve(root)
  let stat: fs.Stats
  try {
    stat = fs.statSync(abs)
  } catch {
    throw ioError(`${abs} does not exist`)
  }
  if (!stat.isDirectory()) throw ioError(`${abs} is not a folder`)

  const pipelines: Found[] = []
  for (const rel of files(abs)) {
    const name = path.posix.basename(rel)
    const inTeamCity = rel.split('/').includes('.teamcity')
    let found: Omit<Found, 'path' | 'database'> | undefined
    const read = () => fs.readFileSync(path.join(abs, rel), 'utf8')
    let text = ''
    if (isJenkinsfile(name)) {
      text = read()
      found = { source: 'jenkins', unit: 'stage', ...readJenkinsfile(text) }
    } else if (isLibraryStep(rel)) {
      // A shared library's global variable: vars/<step>.groovy is one pipeline. src/ is helper code, not one.
      text = read()
      found = { source: 'jenkins', format: 'library', unit: 'stage', units: [name.replace(/.groovy$/, '')] }
    } else if (isJobConfig(rel)) {
      // A job on a Jenkins server; jobs that take their Jenkinsfile from a repository are that repository's.
      const job = jobKind(read())
      if (job.kind === 'pipeline') {
        text = job.script.text
        found = { source: 'jenkins', unit: 'stage', ...readJenkinsfile(text) }
      } else if (job.kind === 'freestyle') {
        text = read()
        found = { source: 'jenkins', format: 'freestyle', unit: 'build', units: [jobName(rel)] }
      }
    } else if (inTeamCity && name.endsWith('.kts')) {
      text = read()
      const units = readTeamCityKotlin(text)
      // settings.kts is the entry point and always counts; other files only when they hold builds
      if (units.length || name === 'settings.kts') found = { source: 'teamcity', format: 'kotlin-dsl', unit: 'build', units }
    } else if (inTeamCity && name.endsWith('.xml') && rel.split('/').includes('buildTypes')) {
      text = read()
      const units = readTeamCityXml(text)
      if (units) found = { source: 'teamcity', format: 'xml', unit: 'build', units }
    }
    if (found) pipelines.push({ path: rel, ...found, database: databaseTools(text) })
  }
  return { root: abs, pipelines }
}

const LABEL: Record<Source, string> = { jenkins: 'Jenkins', teamcity: 'TeamCity' }
const FORMAT: Record<Format, string> = { declarative: 'declarative', scripted: 'scripted', freestyle: 'freestyle job', 'kotlin-dsl': 'Kotlin DSL', xml: 'XML', library: 'shared library', unknown: 'format not recognised' }

/** What `stagetwo scan` prints without --output-type json. */
export function scanTable(r: ScanResult): string {
  if (!r.pipelines.length) return `No Jenkins or TeamCity pipelines found in ${r.root}`
  const width = Math.max(...r.pipelines.map((p) => p.path.length)) + 2
  const rows = r.pipelines.map((p) => {
    const count = `${p.units.length} ${p.unit}${p.units.length === 1 ? '' : 's'}`
    const db = p.database.length ? `   database steps: ${p.database.join(', ')}` : ''
    return `${p.path.padEnd(width)} ${`${LABEL[p.source]} (${FORMAT[p.format]})`.padEnd(32)} ${count.padEnd(10)}${db}`.trimEnd()
  })
  const n = r.pipelines.length
  return [`Found ${n} pipeline${n === 1 ? '' : 's'}`, '', ...rows].join('\n')
}
