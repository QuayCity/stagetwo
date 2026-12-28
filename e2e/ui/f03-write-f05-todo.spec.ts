// F03 Write the files; F05 finish by hand with the to-do list; F04 the names on the new platform.
import { expect, test } from '@playwright/test'
import { expectNoA11yViolations, openNext, watchConsole, workspaces } from '../helpers'

test.describe('F03 Write, F04 Mappings and F05 To do', () => {
  let checkConsole: () => void
  test.beforeEach(async ({ page }) => {
    checkConsole = watchConsole(page)
    await page.goto('/')
    await openNext(page)
  })
  test.afterEach(() => checkConsole())

  test('F03-H1 write every repository, then the files are there and overwriting needs a tick', async ({ page }) => {
    await workspaces(page).getByRole('button', { name: 'Write' }).click()
    const table = page.getByRole('table', { name: 'Files for GitHub Actions' })
    await expect(table.getByRole('row').filter({ hasText: '.github/workflows/full.yml' })).toContainText('full')
    await expect(table.getByRole('row').filter({ hasText: '.github/workflows/package-legacy.yml' })).toContainText('shop-teamcity')
    await expect(page.getByText(/Not written:/)).toHaveCount(0)
    await expectNoA11yViolations(page, 'Write')
    const write = page.getByRole('button', { name: 'Write 7 files' })
    await write.dblclick() // F03-E2: a double click writes once, no error
    await expect(page.getByText('Wrote 7 files. Commit them when they look right.').first()).toBeVisible()
    await expect(page.getByText('7 files are there already')).toBeVisible()
    await expect(write).toBeDisabled()
    await page.getByRole('checkbox', { name: 'Overwrite them with the converted version' }).click()
    await write.click()
    await expect(page.getByText('Wrote 7 files. Commit them when they look right.').first()).toBeVisible()
  })

  test('F05-H1 the to-do list of a project: over all repositories, ticked off in todo.toml with who and when', async ({ page }) => {
    await workspaces(page).getByRole('button', { name: /^To do\s*,\s*25$/ }).click()
    await expect(page.getByText('25 of 25 left.')).toBeVisible()
    await expect(page.getByText('Kept on this computer')).toHaveCount(0)
    const platform = page.getByRole('region', { name: 'On the new platform' })
    await expectNoA11yViolations(page, 'To do')
    await platform.getByRole('checkbox', { name: /Done: Create the secret SHOP_DATABASE_URL/ }).click()
    await expect(page.getByText('24 of 25 left.')).toBeVisible()
    // The note's own row: the innermost item, inside the group of secrets.
    const row = platform.getByRole('listitem').filter({ hasText: 'SHOP_DATABASE_URL' }).last()
    await expect(row).toContainText(/done by you on \d{4}-\d\d-\d\d/)
    await expect(row).toContainText('shop: Jenkinsfile')
    await expect(platform.getByRole('button', { name: 'Copy SHOP_DATABASE_URL' })).toBeVisible()
  })

  test('F05-H2 a repository on its own keeps its ticks on this computer, also after a reload', async ({ page }) => {
    await page.getByRole('navigation', { name: 'Open projects' }).getByRole('button', { name: 'Open another project' }).click()
    await openNext(page)
    await workspaces(page).getByRole('button', { name: /^To do/ }).click()
    await expect(page.getByText('Kept on this computer')).toBeVisible()
    await page.getByRole('checkbox', { name: /Done: Create the secret SHOP_DB:/ }).click()
    await expect(page.getByText('7 of 8 left.')).toBeVisible()
    await page.reload()
    await openNext(page)
    await page.getByRole('navigation', { name: 'Open projects' }).getByRole('button', { name: 'Open another project' }).click()
    await openNext(page)
    await workspaces(page).getByRole('button', { name: /^To do/ }).click()
    await expect(page.getByText('7 of 8 left.')).toBeVisible()
  })

  test('F05-H4 to-dos of the same sort are one group, with how to fix them on the platform', async ({ page }) => {
    await workspaces(page).getByRole('button', { name: /^To do/ }).click()
    const platform = page.getByRole('region', { name: 'On the new platform' })
    const secrets = platform.getByRole('listitem').filter({ hasText: 'Create the secrets' }).first()
    await expect(secrets).toContainText('6 of 6 left')
    const how = secrets.getByRole('button', { name: 'How to fix these' })
    await expect(how).toHaveAttribute('aria-expanded', 'false')
    await how.click()
    await expect(how).toHaveAttribute('aria-expanded', 'true')
    await expect(secrets.getByText('Settings, Secrets and variables, Actions', { exact: false })).toBeVisible()
    await expect(secrets.locator('pre').filter({ hasText: 'gh secret set SHOP_DATABASE_URL' })).toContainText('gh secret set REGISTRY_USER')
    await expect(secrets.getByRole('link', { name: /Using secrets in GitHub Actions/ })).toHaveAttribute('href', /^https:\/\/docs\.github\.com\//)
    await expectNoA11yViolations(page, 'To do, with help open')

    // A single to-do has its own help, for the platform chosen on Write.
    await workspaces(page).getByRole('button', { name: 'Write' }).click()
    await page.getByRole('radio', { name: 'GitLab CI/CD' }).click()
    await workspaces(page).getByRole('button', { name: /^To do/ }).click()
    const files = page.getByRole('region', { name: 'In the written files' })
    const step = files.getByRole('listitem').filter({ hasText: "The step 'slackSend'" }).first()
    await step.getByRole('button', { name: 'How to fix' }).click()
    await expect(step.getByText('Turn on the chat integration')).toBeVisible()
  })

  test('F05-H3 a line on a note opens the pipeline at that line', async ({ page }) => {
    await workspaces(page).getByRole('button', { name: /^To do/ }).click()
    await page.getByRole('listitem').filter({ hasText: "The step 'slackSend'" }).getByRole('button', { name: 'line 47' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'full: Jenkinsfile' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Jenkinsfile', exact: true }).locator('[data-line="47"]')).toHaveClass(/outline-focus/)
  })

  test('F04-H1 mappings: every secret and runner label the pipelines use, with their names on the new platform', async ({ page }) => {
    await workspaces(page).getByRole('button', { name: 'Mappings' }).click()
    const secrets = page.getByRole('table', { name: 'Secret names' })
    await expect(secrets.getByLabel('Secret name for shop-db-url')).toHaveValue('SHOP_DATABASE_URL')
    await expect(secrets.getByLabel('Secret name for registry-password')).toHaveAttribute('placeholder', 'REGISTRY_PASSWORD')
    await expect(secrets.getByLabel('Secret name for env.DB_PASSWORD')).toHaveValue('DEPLOY_DB_PASSWORD')
    const runners = page.getByRole('table', { name: 'Runners per platform' })
    await expect(runners.getByLabel('GitHub Actions runner for windows')).toHaveValue('windows-2025')
    await expect(runners.getByLabel('Azure DevOps Pipelines runner for windows')).toHaveValue('')
    await expectNoA11yViolations(page, 'Mappings')
    const save = page.getByRole('button', { name: 'Save' })
    await expect(save).toBeDisabled()
    await runners.getByLabel('Azure DevOps Pipelines runner for windows').fill('windows-latest')
    await save.click()
    await expect(page.getByText('Saved in stagetwo.toml.').first()).toBeVisible()
    await expect(save).toBeDisabled()
  })
})
