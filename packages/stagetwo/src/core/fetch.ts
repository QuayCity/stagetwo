// stagetwo fetch: reads the jobs of a Jenkins or TeamCity server through its API and saves them in
// the project as the same files an export gives: a config.xml per Jenkins job (as in
// JENKINS_HOME/jobs), a build-type XML file per TeamCity build configuration (as in .teamcity). From
// then on StageTwo works from those files, offline, like from any repository. It only reads, and
// what it reads never holds the values of secrets.

import * as fs from 'node:fs'
import * as path from 'node:path'
import { StageTwoError } from './errors.ts'
import { jobKind, jobName } from './jenkins-job.ts'
import { slug } from './model.ts'
import { addRepo, configError, openProject } from './project.ts'
import { escapeXml, kid, kids, readXml, type El } from './xml.ts'

export type ServerKind = 'jenkins' | 'teamcity'

export type FetchOptions = {
  /** Jenkins: the user the API token belongs to; TeamCity: leave it out to send the token as a bearer token */
  user?: string
  token?: string
  /** where to save, relative to the project (default: servers/<host>) */
  folder?: string
  /** one line per job read */
  progress?: (line: string) => void
}

export type FetchResult = {
  server: ServerKind
  url: string
  /** absolute */
  folder: string
  /** the files StageTwo converts, relative to the folder */
  saved: string[]
  /** jobs that take their Jenkinsfile from a repository: add those repositories to the project */
  elsewhere: { job: string; url?: string; script?: string }[]
  /** jobs of a kind StageTwo does not convert (Maven, matrix…) */
  skipped: { job: string; type: string }[]
  /** Jenkins: the shared libraries set on folders */
  libraries: { name: string; url?: string; version?: string; folder?: string }[]
  /** Jenkins: names the saved scripts load with @Library that no folder defines (global libraries) */
  undefinedLibraries: string[]
  /** Jenkins: folders whose settings the server would not show (no permission), so their libraries are unknown */
  unreadFolders: string[]
  /** whether the folder was added to stagetwo.toml as a repository */
  added: boolean
}

/** Written in the folder: says it is a server's copy, so fetching again may replace it. */
export const SERVER_FILE = 'stagetwo-server.json'

export const serverError = (message: string) => new StageTwoError('STAGETWO_SERVER', 12, message)

type Get = (url: string, as: 'json' | 'text') => Promise<unknown>

export async function fetchServer(dir: string, url: string, opts: FetchOptions = {}): Promise<FetchResult> {
  let base: URL
  try {
    base = new URL(url)
  } catch {
    throw serverError(`${url} is not a web address: use the address you open the server on, like https://jenkins.example.com`)
  }
  if (base.protocol !== 'https:' && base.protocol !== 'http:') throw serverError(`${url} is not an http or https address`)
  const root = base.href.replace(/\/+$/, '')
  const project = openProject(dir)
  const folder = path.resolve(project.root, opts.folder ?? path.join('servers', slug(base.host)))
  if (fs.existsSync(folder) && fs.readdirSync(folder).length && !fs.existsSync(path.join(folder, SERVER_FILE))) throw configError(`${folder} is there already and was not fetched by StageTwo: choose another folder`)

  const auth: Record<string, string> = opts.user ? { Authorization: `Basic ${Buffer.from(`${opts.user}:${opts.token ?? ''}`).toString('base64')}` } : opts.token ? { Authorization: `Bearer ${opts.token}` } : {}
  const request = async (u: string, accept: string) => {
    try {
      return await fetch(u, { headers: { ...auth, Accept: accept } })
    } catch (e) {
      throw serverError(`could not reach ${base.origin}: ${((e as { cause?: Error }).cause ?? (e as Error)).message}`)
    }
  }
  const refused = (r: Response) => {
    if (r.status === 401 || r.status === 403) throw serverError(`${base.origin} refused StageTwo (${r.status}): check the user and the token`)
  }
  const get: Get = async (u, as) => {
    const r = await request(u, as === 'json' ? 'application/json' : 'application/xml, text/xml, */*')
    refused(r)
    if (!r.ok) throw serverError(`${u} answered ${r.status} ${r.statusText}`)
    return as === 'json' ? r.json() : r.text()
  }

  // Which server: Jenkins says so in a header on every answer; TeamCity has /app/rest/server.
  let server: ServerKind
  const j = await request(`${root}/api/json?tree=mode`, 'application/json')
  if (j.headers.has('x-jenkins')) {
    refused(j)
    server = 'jenkins'
  } else {
    const t = await request(`${root}/app/rest/server`, 'application/json')
    refused(t)
    const body = t.ok ? ((await t.json().catch(() => ({}))) as { version?: unknown }) : {}
    if (typeof body.version !== 'string') throw serverError(`${root} does not look like a Jenkins or TeamCity server`)
    server = 'teamcity'
  }

  // Into a folder next to it first, so a failure halfway leaves the last copy as it was.
  const sub = server === 'jenkins' ? 'jobs' : '.teamcity'
  const temp = `${folder}.fetching`
  fs.rmSync(temp, { recursive: true, force: true })
  const write = (rel: string, text: string) => {
    const abs = path.resolve(temp, rel)
    if (path.relative(temp, abs).startsWith('..')) return false // a name that would land outside the folder
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, text)
    return true
  }
  const result: FetchResult = { server, url: root, folder, saved: [], elsewhere: [], skipped: [], libraries: [], undefinedLibraries: [], unreadFolders: [], added: false }
  try {
    if (server === 'jenkins') await jenkins(root, get, write, result, opts.progress)
    else await teamcity(root, get, write, result, opts.progress)
    fs.mkdirSync(folder, { recursive: true })
    fs.rmSync(path.join(folder, sub), { recursive: true, force: true })
    if (fs.existsSync(path.join(temp, sub))) fs.renameSync(path.join(temp, sub), path.join(folder, sub))
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
  fs.writeFileSync(path.join(folder, SERVER_FILE), JSON.stringify({ server, url: root, ...(result.libraries.length ? { libraries: result.libraries } : {}), fetched: new Date().toISOString() }, null, 2) + '\n')

  if (project.file && !project.repos.some((r) => r.path === folder)) {
    addRepo(project.root, folder)
    result.added = true
  }
  return result
}

type Write = (rel: string, text: string) => boolean

// ponytail: one request at a time; a few in parallel if big servers take too long.
async function jenkins(root: string, get: Get, write: Write, result: FetchResult, progress?: (line: string) => void): Promise<void> {
  const used: string[] = []
  const walk = async (urlPath: string, rel: string) => {
    const data = (await get(`${root}${urlPath}/api/json?tree=jobs[name,_class]`, 'json')) as { jobs?: { name: string; _class?: string }[] }
    for (const j of data.jobs ?? []) {
      if (j.name === '.' || j.name === '..') continue
      const p = `${urlPath}/job/${encodeURIComponent(j.name)}`
      const r = `${rel ? `${rel}/` : ''}jobs/${j.name}`
      if (/\.(Folder|OrganizationFolder)$/.test(j._class ?? '')) {
        // config.xml needs more permission than the job list: a folder it is refused for is named, not skipped silently.
        const name = jobName(`${r}/config.xml`)
        try {
          result.libraries.push(...folderLibraries((await get(`${root}${p}/config.xml`, 'text')) as string, name))
        } catch (e) {
          if (!/\(403\)|answered 404/.test((e as Error).message)) throw e
          result.unreadFolders.push(name)
        }
        await walk(p, r)
        continue
      }
      const xml = (await get(`${root}${p}/config.xml`, 'text')) as string
      const file = `${r}/config.xml`
      if (!write(file, xml)) continue
      const name = jobName(file)
      const info = jobKind(xml)
      if (info.kind === 'pipeline' || info.kind === 'freestyle') {
        result.saved.push(file)
        for (const n of libraryNames(xml)) if (!used.includes(n)) used.push(n)
      }
      else if (info.kind === 'repository') result.elsewhere.push({ job: name, ...(info.url ? { url: bare(info.url) } : {}), ...(info.script ? { script: info.script } : {}) })
      else result.skipped.push({ job: name, type: info.type })
      progress?.(name)
    }
  }
  await walk('', '')
  result.undefinedLibraries = used.filter((n) => !result.libraries.some((l) => l.name === n))
}

/** A repository address without the user and password in it: they must not be saved or printed. */
const bare = (url: string | undefined) => url?.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1')

/** The libraries a folder's config.xml sets: name, default version, and the repository of its git retriever. */
function folderLibraries(xml: string, folder: string): FetchResult['libraries'] {
  const find = (e: El | undefined, name: string): El | undefined => (e?.children ?? []).reduce<El | undefined>((hit, c) => hit ?? (c.name === name ? c : find(c, name)), undefined)
  const set = find(readXml(xml), 'org.jenkinsci.plugins.workflow.libs.FolderLibraries')
  return kids(kid(set, 'libraries'), 'org.jenkinsci.plugins.workflow.libs.LibraryConfiguration').flatMap((c) => {
    const name = kid(c, 'name')?.text.trim()
    if (!name) return []
    const url = bare((find(kid(c, 'retriever'), 'remote') ?? find(kid(c, 'retriever'), 'url'))?.text.trim())
    const version = kid(c, 'defaultVersion')?.text.trim()
    return [{ name, ...(url ? { url } : {}), ...(version ? { version } : {}), folder }]
  })
}

/** The names a job's script loads with @Library, without their @version; one string may name several ('a@v2,b'). */
function libraryNames(xml: string): string[] {
  const script = xml.replace(/&apos;/g, "'").replace(/&quot;/g, '"')
  return [...script.matchAll(/@Library\s*\(([^)]*)\)/g)].flatMap((m) => [...m[1].matchAll(/['"]([^'"]*)['"]/g)].flatMap((x) => x[1].split(',').map((s) => s.split('@')[0].trim()).filter(Boolean)))
}

type Props = { property?: { name: string; value?: string; type?: { rawValue?: string } }[] }
type Item = { id?: string; name?: string; type?: string; disabled?: boolean; properties?: Props }
type BuildTypeJson = {
  id: string
  name: string
  projectId: string
  settings?: Props
  parameters?: Props
  steps?: { step?: Item[] }
  triggers?: { trigger?: Item[] }
  features?: { feature?: Item[] }
  'snapshot-dependencies'?: { 'snapshot-dependency'?: { 'source-buildType'?: { id: string } }[] }
  'agent-requirements'?: { 'agent-requirement'?: Item[] }
}

async function teamcity(root: string, get: Get, write: Write, result: FetchResult, progress?: (line: string) => void): Promise<void> {
  const list = (await get(`${root}/app/rest/buildTypes?fields=buildType(id,projectId)`, 'json')) as { buildType?: { id: string; projectId: string }[] }
  for (const { id, projectId } of list.buildType ?? []) {
    const bt = (await get(`${root}/app/rest/buildTypes/id:${encodeURIComponent(id)}`, 'json')) as BuildTypeJson
    const file = `.teamcity/${projectId}/buildTypes/${id}.xml`
    if (write(file, buildTypeXml(bt, root))) result.saved.push(file)
    progress?.(`${projectId} / ${bt.name}`)
  }
}

/**
 * A build configuration from the REST API as TeamCity's own settings file. The API gives what the
 * build really uses: settings from its template and parameters from its projects included.
 */
export function buildTypeXml(bt: BuildTypeJson, from: string): string {
  const e = escapeXml
  const props = (p?: Props) => p?.property ?? []
  const params = (p: Props | undefined, indent: string) => props(p).map((x) => `${indent}<param name="${e(x.name)}" value="${e(x.value ?? '')}"${x.type?.rawValue ? ` spec="${e(x.type.rawValue)}"` : ''} />`)
  const items = (list: Item[] | undefined, tag: string) =>
    (list ?? []).filter((i) => !i.disabled).flatMap((i) => [`      <${tag} id="${e(i.id ?? '')}"${tag === 'runner' ? ` name="${e(i.name ?? '')}"` : ''} type="${e(i.type ?? '')}">`, '        <parameters>', ...params(i.properties, '          '), '        </parameters>', `      </${tag}>`])
  const requirements = (bt['agent-requirements']?.['agent-requirement'] ?? []).filter((r) => /^[\w.-]+$/.test(r.type ?? '')).map((r) => {
    const p = Object.fromEntries(props(r.properties).map((x) => [x.name, x.value ?? '']))
    return `      <${r.type} name="${e(p['property-name'] ?? '')}"${p['property-value'] !== undefined ? ` value="${e(p['property-value'])}"` : ''} />`
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!-- ${e(bt.id)}, fetched by StageTwo from ${e(from)} -->`,
    '<build-type>',
    `  <name>${e(bt.name)}</name>`,
    '  <settings>',
    '    <options>',
    ...props(bt.settings).map((x) => `      <option name="${e(x.name)}" value="${e(x.value ?? '')}" />`),
    '    </options>',
    '    <parameters>',
    ...params(bt.parameters, '      '),
    '    </parameters>',
    '    <build-runners>',
    ...items(bt.steps?.step, 'runner'),
    '    </build-runners>',
    '    <requirements>',
    ...requirements,
    '    </requirements>',
    '    <build-triggers>',
    ...items(bt.triggers?.trigger, 'build-trigger'),
    '    </build-triggers>',
    '    <build-extensions>',
    ...items(bt.features?.feature, 'extension'),
    '    </build-extensions>',
    '    <snapshot-dependencies>',
    ...(bt['snapshot-dependencies']?.['snapshot-dependency'] ?? []).flatMap((d) => (d['source-buildType'] ? [`      <depend-on sourceBuildTypeId="${e(d['source-buildType'].id)}" />`] : [])),
    '    </snapshot-dependencies>',
    '  </settings>',
    '</build-type>',
    '',
  ].join('\n')
}
