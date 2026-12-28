// F07 Libraries: where a shared library lives on each platform, kept in stagetwo.toml.
import { expect, test } from '@playwright/test'
import { watchConsole, workspaces } from '../helpers'

test.describe('F07 Libraries', () => {
  let checkConsole: () => void
  test.beforeEach(async ({ page }) => {
    checkConsole = watchConsole(page)
    await page.goto('/')
    // The fourth sample folder is the library project: the first three are opened before it.
    await page.getByRole('button', { name: 'Open…' }).click()
    const tabs = page.getByRole('navigation', { name: 'Open projects' })
    for (let i = 0; i < 3; i++) {
      await expect(page.getByRole('heading', { name: 'Pipelines', exact: true })).toBeVisible()
      await tabs.getByRole('button', { name: 'Open another project' }).click()
      await page.getByRole('button', { name: 'Open…' }).click()
    }
    await expect(page.getByRole('heading', { name: 'Pipelines', exact: true })).toBeVisible()
  })
  test.afterEach(() => checkConsole())

  test('F07-H1 a library\'s location per platform', async ({ page }) => {
    await workspaces(page).getByRole('button', { name: 'Mappings' }).click()
    await expect(page.getByRole('heading', { name: 'Libraries' })).toBeVisible()
    const libraries = page.getByRole('table', { name: 'Libraries per platform' })
    await expect(libraries.getByLabel('GitHub Actions location for shop-steps')).toHaveValue('quaycity/shop-steps')
    await libraries.getByLabel('GitLab CI/CD location for shop-steps').fill('shop/shop-steps')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByText('Saved in stagetwo.toml.').first()).toBeVisible()
    await workspaces(page).getByRole('button', { name: 'Pipelines' }).click()
    await workspaces(page).getByRole('button', { name: 'Mappings' }).click()
    await expect(libraries.getByLabel('GitLab CI/CD location for shop-steps')).toHaveValue('shop/shop-steps')
  })
})
