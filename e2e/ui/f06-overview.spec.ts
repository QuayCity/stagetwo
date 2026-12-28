// F06 The overview: how much work each repository is and how much is done; a row opens its to-dos.
import { expect, test } from '@playwright/test'
import { expectNoA11yViolations, openNext, watchConsole, workspaces } from '../helpers'

test.describe('F06 Overview', () => {
  let checkConsole: () => void
  test.beforeEach(async ({ page }) => {
    checkConsole = watchConsole(page)
    await page.goto('/')
    await openNext(page)
  })
  test.afterEach(() => checkConsole())

  test('F06-H1 the overview lists each repository, and a row opens its to-dos', async ({ page }) => {
    await workspaces(page).getByRole('button', { name: 'Overview' }).click()
    const table = page.getByRole('table', { name: 'Overview for GitHub Actions' })
    for (const repo of ['shop', 'shop-teamcity', 'full']) await expect(table.getByRole('row').filter({ has: page.getByRole('cell', { name: repo, exact: true }) })).toHaveCount(1)
    await expect(page.getByText(/3 repositories, \d+ pipelines, \d+ to-dos, \d+ done/)).toBeVisible()
    await expectNoA11yViolations(page, 'Overview')
    await table.getByRole('row').filter({ has: page.getByRole('cell', { name: 'shop-teamcity', exact: true }) }).click()
    await expect(page.getByRole('heading', { name: 'To do by hand' })).toBeVisible()
    await expect(page.getByText('for shop-teamcity')).toBeVisible()
    await page.getByRole('button', { name: 'Show all' }).click()
    await expect(page.getByText('for shop-teamcity')).toHaveCount(0)
  })

  test('F06-H2 server jobs fold by folder', async ({ page }) => {
    const tabs = page.getByRole('navigation', { name: 'Open projects' })
    for (let i = 0; i < 2; i++) {
      await tabs.getByRole('button', { name: 'Open another project' }).click()
      await page.getByRole('button', { name: 'Open…' }).click()
      await expect(page.getByRole('heading', { name: 'Pipelines', exact: true })).toBeVisible()
    }
    await workspaces(page).getByRole('button', { name: 'Overview' }).click()
    const folder = page.getByRole('button', { name: 'platform/' })
    await expect(folder).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('cell', { name: 'build', exact: true })).toBeVisible()
    await folder.click()
    await expect(folder).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByRole('cell', { name: 'build', exact: true })).toHaveCount(0)
    // The server copy's own row opens all of its to-dos; its fold button only folds.
    const server = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'jenkins-server', exact: true }) })
    await server.getByRole('cell').nth(1).click()
    await expect(page.getByRole('heading', { name: 'To do by hand' })).toBeVisible()
    await expect(page.getByText('for jenkins-server')).toBeVisible()
  })

  test('F06-H3 export downloads the page', async ({ page }) => {
    await workspaces(page).getByRole('button', { name: 'Overview' }).click()
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Export' }).click()
    expect((await download).suggestedFilename()).toBe('shop-migration-overview.html')
  })
})
