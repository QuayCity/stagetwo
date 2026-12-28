// The screenshots in docs/images: each screen of the app in a browser, on the core's sample data
// (src/fake.json). Run again after changing a screen: npm run screenshots (in e2e/).
import { expect, test, type Page } from '@playwright/test'
import * as path from 'node:path'
import { openNext, row, workspaces } from '../helpers'

const dir = path.resolve(import.meta.dirname, '../../docs/images')
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(dir, `${name}.png`) })

test('the screens of the desktop app', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('button', { name: 'Open…' })).toBeVisible()
  await shot(page, 'start')

  await openNext(page)
  await shot(page, 'pipelines')
  await page.getByRole('button', { name: 'Diagram' }).click()
  await expect(page.getByRole('listitem').filter({ hasText: '.teamcity/settings.kts' }).first()).toBeVisible()
  await shot(page, 'diagram')

  await workspaces(page).getByRole('button', { name: 'Overview' }).click()
  await expect(page.getByRole('table', { name: /^Overview for/ })).toBeVisible()
  await shot(page, 'overview')

  await workspaces(page).getByRole('button', { name: /^Repositories/ }).click()
  await expect(page.getByRole('table', { name: 'Repositories in this project' })).toBeVisible()
  await shot(page, 'repositories')

  await workspaces(page).getByRole('button', { name: /^Pipelines/ }).click()
  await page.getByRole('button', { name: 'Table' }).click()
  await row(page, 'Jenkinsfile', 'shop').click()
  await expect(page.getByRole('heading', { level: 1, name: 'shop: Jenkinsfile' })).toBeVisible()
  await expect(page.getByText('runs-on', { exact: false }).first()).toBeVisible()
  await shot(page, 'pipeline')

  await workspaces(page).getByRole('button', { name: /^To do/ }).click()
  await expect(page.getByRole('heading', { name: 'To do by hand' })).toBeVisible()
  await shot(page, 'todo')

  await workspaces(page).getByRole('button', { name: 'Write' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Write the pipelines' })).toBeVisible()
  await expect(page.getByRole('cell', { name: /\.github\/workflows\// }).first()).toBeVisible()
  await shot(page, 'write')

  await workspaces(page).getByRole('button', { name: /^Mappings/ }).click()
  await expect(page.getByRole('heading', { name: 'Mappings', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox').first()).toBeVisible()
  await shot(page, 'mappings')
})
