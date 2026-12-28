// The real desktop app: the Electron window and the TypeScript core, launched by Playwright, on a
// copy of the test project (stagetwo.toml and the three repositories next to it). Needs a built app:
// `npm run build && npm run build:electron` in apps/desktop. It backs up and restores the app's
// recent-projects file.
import { _electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expectNoA11yViolations, row, watchConsole, workspaces } from '../helpers'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const desktop = path.join(root, 'apps/desktop')
const electron = path.join(desktop, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const built = path.join(desktop, 'dist-electron/main.mjs')
const appData = process.platform === 'win32' ? (process.env.APPDATA ?? path.join(os.homedir(), 'AppData/Roaming')) : process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support') : (process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'))
const recentFile = path.join(appData, 'app.stagetwo.desktop/recent.json')
const fixtures = path.join(root, 'packages/stagetwo/test/fixtures')
const golden = path.join(root, 'packages/stagetwo/test/golden')

test.skip(!fs.existsSync(built), 'needs a built desktop app')
test.describe.configure({ mode: 'serial' })

let dir: string
let project: string
let saved: string | null
let app: ElectronApplication
let page: Page
let checkConsole: () => void

test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bl-app-'))
  for (const f of ['project', 'shop', 'teamcity', 'full']) fs.cpSync(path.join(fixtures, f), path.join(dir, f), { recursive: true })
  project = path.join(dir, 'project')
  saved = fs.existsSync(recentFile) ? fs.readFileSync(recentFile, 'utf8') : null
  fs.mkdirSync(path.dirname(recentFile), { recursive: true })
  fs.writeFileSync(recentFile, JSON.stringify([project, path.join(dir, 'full'), path.join(os.tmpdir(), 'bl-no-such-folder')]))
  app = await _electron.launch({ executablePath: electron, args: [desktop] })
  page = await app.firstWindow()
  checkConsole = watchConsole(page)
})

test.afterAll(async () => {
  await app?.close()
  if (saved === null) fs.rmSync(recentFile, { force: true })
  else fs.writeFileSync(recentFile, saved)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('F01-H3 / F01-N1 the recent list: the project opens with its repositories; a folder that is gone cannot', async () => {
  await expect(page.getByRole('heading', { name: 'StageTwo' })).toBeVisible()
  await expect(page.getByRole('button', { name: /bl-no-such-folder.*not found/ })).toBeDisabled()
  await page.getByRole('button', { name: /^project/ }).click()
  await expect(row(page, 'Jenkinsfile', 'shop')).toContainText('Converted')
  await expect(page.getByText('7 found, 7 can be converted now.')).toBeVisible()
  await workspaces(page).getByRole('button', { name: /^Repositories/ }).click()
  await expect(page.getByRole('table', { name: 'Repositories in this project' }).getByRole('row')).toHaveCount(4)
  await expectNoA11yViolations(page, 'Repositories (app)')
})

test('F02-H1 a pipeline next to its converted file, read from disk, with the mapped secret', async () => {
  await workspaces(page).getByRole('button', { name: 'Pipelines' }).click()
  await row(page, 'Jenkinsfile', 'shop').click()
  await expect(page.getByRole('region', { name: 'Jenkinsfile', exact: true })).toContainText("sh 'flyway -url=$FLYWAY_URL migrate'")
  await expect(page.getByRole('region', { name: '.github/workflows/shop.yml (not written yet)' })).toContainText('${{ secrets.SHOP_DATABASE_URL }}')
})

test('F03-H2 / F03-E1 writing puts the files in each repository, and never overwrites unasked', async () => {
  await workspaces(page).getByRole('button', { name: 'Write' }).click()
  await page.getByRole('button', { name: 'Write 7 files' }).click()
  await expect(page.getByText('Wrote 7 files. Commit them when they look right.').first()).toBeVisible()
  expect(fs.readFileSync(path.join(dir, 'full/.github/workflows/full.yml'), 'utf8')).toBe(fs.readFileSync(path.join(golden, 'full/.github/workflows/full.yml'), 'utf8'))
  expect(fs.existsSync(path.join(dir, 'teamcity/.github/workflows/package-legacy.yml'))).toBe(true)
  expect(fs.readFileSync(path.join(dir, 'shop/.github/workflows/shop.yml'), 'utf8')).toContain('secrets.SHOP_DATABASE_URL')
  // Someone edits a written file; writing again must not touch it until Overwrite is ticked.
  const shop = path.join(dir, 'shop/.github/workflows/shop.yml')
  fs.writeFileSync(shop, '# edited by hand\n')
  await workspaces(page).getByRole('button', { name: 'Pipelines' }).click()
  await workspaces(page).getByRole('button', { name: 'Write' }).click()
  await expect(page.getByText('7 files are there already')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Write 7 files' })).toBeDisabled()
  expect(fs.readFileSync(shop, 'utf8')).toBe('# edited by hand\n')
  await page.getByRole('row').filter({ hasText: '.github/workflows/shop.yml' }).getByRole('button', { name: /^Compare/ }).click()
  const dialog = page.getByRole('dialog', { name: '.github/workflows/shop.yml' })
  await expect(dialog.getByRole('table', { name: 'In the repository now compared with Converted' })).toContainText('# edited by hand')
  await dialog.getByRole('button', { name: 'Close' }).first().click()
})

test('F05-H1 ticking a to-do off writes todo.toml next to stagetwo.toml', async () => {
  await workspaces(page).getByRole('button', { name: /^To do/ }).click()
  await page.getByRole('checkbox', { name: /Done: Create the secret SHOP_DATABASE_URL/ }).click()
  await expect(page.getByRole('listitem').filter({ hasText: 'SHOP_DATABASE_URL' }).last()).toContainText(/done by .+ on \d{4}-\d\d-\d\d/)
  const todo = fs.readFileSync(path.join(project, 'todo.toml'), 'utf8')
  expect(todo).toContain('repo = "shop"')
  expect(todo).toContain('pipeline = "Jenkinsfile"')
})

test('F04-H1 mappings are saved in stagetwo.toml, and the files follow', async () => {
  await workspaces(page).getByRole('button', { name: 'Mappings' }).click()
  await page.getByLabel('Secret name for shop-db', { exact: true }).fill('REPORTING_DB')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Saved in stagetwo.toml.').first()).toBeVisible()
  expect(fs.readFileSync(path.join(project, 'stagetwo.toml'), 'utf8')).toMatch(/shop-db = "REPORTING_DB"/)
  await workspaces(page).getByRole('button', { name: 'Pipelines' }).click()
  await row(page, 'Jenkinsfile', 'full').click()
  await expect(page.getByRole('region', { name: '.github/workflows/full.yml' })).toContainText('${{ secrets.REPORTING_DB }}')
})

test('F01-H4 removing a repository takes it out of stagetwo.toml; its folder stays', async () => {
  await workspaces(page).getByRole('button', { name: /^Repositories/ }).click()
  await page.getByRole('button', { name: 'Remove full from the project' }).click()
  await expect(page.getByRole('table', { name: 'Repositories in this project' }).getByRole('row')).toHaveCount(3)
  expect(fs.readFileSync(path.join(project, 'stagetwo.toml'), 'utf8')).not.toContain('../full')
  expect(fs.existsSync(path.join(dir, 'full/Jenkinsfile'))).toBe(true)
})

test('F01-H6 fetch from a Jenkins: its jobs land in the project and are read like a repository', async () => {
  // A Jenkins with one freestyle job, as far as fetch talks to it.
  const job = fs.readFileSync(path.join(fixtures, 'jenkins-server/jobs/nightly-backup/config.xml'), 'utf8')
  const server = http.createServer((req, res) => {
    res.setHeader('X-Jenkins', '2.462.3')
    if (req.headers.authorization !== `Basic ${Buffer.from('ana:a-token').toString('base64')}`) return res.writeHead(401).end()
    if (req.url!.startsWith('/api/json')) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jobs: [{ name: 'nightly-backup', _class: 'hudson.model.FreeStyleProject' }] }))
    if (req.url === '/job/nightly-backup/config.xml') return res.writeHead(200).end(job)
    res.writeHead(404).end()
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const port = (server.address() as AddressInfo).port
  const url = `http://127.0.0.1:${port}`
  const repo = `127-0-0-1-${port}`
  try {
    await workspaces(page).getByRole('button', { name: /^Repositories/ }).click()
    await page.getByRole('button', { name: 'Fetch from server…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Fetch from server' })
    await dialog.getByLabel('Server').fill(url)
    await dialog.getByLabel('User').fill('ana')
    await dialog.getByLabel('API token').fill('wrong')
    await dialog.getByRole('button', { name: 'Fetch', exact: true }).click()
    await expect(dialog.getByText(/refused StageTwo \(401\)/)).toBeVisible()
    await dialog.getByLabel('API token').fill('a-token')
    await dialog.getByRole('button', { name: 'Fetch', exact: true }).click()
    await expect(dialog.getByText('Saved 1 job from Jenkins')).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(page.getByRole('table', { name: 'Repositories in this project' }).getByRole('row').filter({ hasText: repo })).toContainText('1')
    expect(fs.existsSync(path.join(project, 'servers', repo, 'jobs/nightly-backup/config.xml'))).toBe(true)
    await workspaces(page).getByRole('button', { name: 'Pipelines' }).click()
    await expect(row(page, 'jobs/nightly-backup/config.xml', repo)).toContainText('Jenkins · freestyle job')
  } finally {
    server.close()
  }
})

test('F01-H5 a repository on its own becomes a project', async () => {
  await page.getByRole('navigation', { name: 'Open projects' }).getByRole('button', { name: 'Open another project' }).click()
  await page.getByRole('button', { name: /^full/ }).click()
  await workspaces(page).getByRole('button', { name: /^Repositories/ }).click()
  await page.getByRole('button', { name: 'Make it a project' }).click()
  await expect(page.getByText('This folder is a project now').first()).toBeVisible()
  expect(fs.readFileSync(path.join(dir, 'full/stagetwo.toml'), 'utf8')).toMatch(/\[\[repos\]\]\npath = "\."/)
  await expect(page.getByRole('button', { name: 'Add repository…' })).toBeVisible()
  checkConsole()
})
