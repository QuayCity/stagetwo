// F01 Open a project and see every pipeline of every repository. Browser preview with the core's sample data.
import { expect, test } from '@playwright/test'
import { expectNoA11yViolations, openNext, row, watchConsole, workspaces } from '../helpers'

test.describe('F01 Projects and pipelines', () => {
  let checkConsole: () => void
  test.beforeEach(async ({ page }) => {
    checkConsole = watchConsole(page)
    await page.goto('/')
  })
  test.afterEach(() => checkConsole())

  test('F01-H1 every pipeline of every repository, with its source, stages, database tools and status', async ({ page }) => {
    await expectNoA11yViolations(page, 'Start')
    await openNext(page)
    const jenkinsfile = row(page, 'Jenkinsfile', 'shop')
    await expect(jenkinsfile).toContainText('Jenkins · declarative')
    await expect(jenkinsfile).toContainText('4 stages')
    await expect(jenkinsfile).toContainText('flyway')
    // One status per platform: GitHub Actions, Azure DevOps, GitLab (which needs an image added).
    await expect(jenkinsfile.getByText('Converted')).toHaveCount(2)
    await expect(jenkinsfile.getByText('Partly')).toHaveCount(1)
    await expect(row(page, '.teamcity/settings.kts', 'shop-teamcity')).toContainText('TeamCity · Kotlin DSL')
    await expect(row(page, 'Jenkinsfile', 'full').getByText('Partly')).toHaveCount(3)
    await expect(page.getByText('7 found, 7 can be converted now.')).toBeVisible()
    await expect(page.getByRole('contentinfo')).toContainText('To GitHub Actions')
    await expectNoA11yViolations(page, 'Pipelines')
  })

  test('F01-H7 the pipelines as a diagram: jobs inside each, an arrow from one to the one that runs after it', async ({ page }) => {
    await openNext(page)
    await page.getByRole('button', { name: 'Diagram' }).click()
    const card = page.getByRole('listitem').filter({ hasText: 'shop-teamcity' }).filter({ hasText: '.teamcity/settings.kts' })
    await expect(card.getByLabel('Jobs')).toContainText('Build and test')
    await expect(card.getByLabel('Jobs')).toContainText('Nightly refresh')
    await expectNoA11yViolations(page, 'Pipelines as a diagram')
    await card.getByRole('button').click()
    await expect(page.getByRole('heading', { level: 1, name: 'shop-teamcity: .teamcity/settings.kts' })).toBeVisible()

    // The third sample: jobs from a Jenkins server, deploy runs after build.
    const tabs = page.getByRole('navigation', { name: 'Open projects' })
    for (let i = 0; i < 2; i++) {
      await tabs.getByRole('button', { name: 'Open another project' }).click()
      await page.getByRole('button', { name: 'Open…' }).click()
      await expect(page.getByRole('heading', { name: 'Pipelines', exact: true })).toBeVisible()
    }
    await page.getByRole('button', { name: 'Diagram' }).click()
    await expect(page.getByRole('list', { name: 'Step 2 of the chain' })).toContainText('jobs/platform/jobs/deploy/config.xml')
    await expect(page.locator('svg path[marker-end]')).toHaveCount(1)
  })

  test('F01-H2 the repositories of the project, and a repository on its own', async ({ page }) => {
    await openNext(page)
    await workspaces(page).getByRole('button', { name: /^Repositories/ }).click()
    const table = page.getByRole('table', { name: 'Repositories in this project' })
    await expect(table.getByRole('row')).toHaveCount(4)
    await expect(table.getByRole('row').filter({ hasText: 'shop-teamcity' })).toContainText('../teamcity')
    await expect(table.getByRole('row').filter({ hasText: 'shop-teamcity' })).toContainText('2')
    await expect(table.getByRole('button', { name: 'Remove full from the project' })).toBeVisible()
    await expectNoA11yViolations(page, 'Repositories')
    // In the browser preview the folders are samples: changing them is for the desktop app.
    await page.getByRole('button', { name: 'Add repository…' }).click()
    await expect(page.getByText(/works in the desktop app/).first()).toBeVisible()

    // The second sample is one repository: it offers to become a project.
    const tabs = page.getByRole('navigation', { name: 'Open projects' })
    await tabs.getByRole('button', { name: 'Open another project' }).click()
    await openNext(page)
    await expect(tabs.getByRole('button', { name: 'full', exact: true })).toHaveAttribute('aria-current', 'page')
    await workspaces(page).getByRole('button', { name: 'Repositories' }).click()
    await expect(page.getByText('Moving more than one repository?')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Make it a project' })).toBeVisible()
    // Back to the project: still on its own screen.
    await tabs.getByRole('button', { name: 'shop-migration', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Repositories' })).toBeVisible()
  })

  test('F01-H6 fetch from a server: what was saved, and the jobs whose Jenkinsfile is in a repository', async ({ page }) => {
    await openNext(page)
    await workspaces(page).getByRole('button', { name: /^Repositories/ }).click()
    await page.getByRole('button', { name: 'Fetch from server…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Fetch from server' })
    await expect(dialog.getByRole('button', { name: 'Fetch', exact: true })).toBeDisabled()
    await dialog.getByLabel('Server').fill('https://jenkins.example.com')
    await dialog.getByLabel('User').fill('ana')
    await dialog.getByLabel('API token').fill('a-token')
    await expectNoA11yViolations(page, 'Fetch from server')
    await dialog.getByRole('button', { name: 'Fetch', exact: true }).click()
    await expect(dialog.getByText('Saved 2 jobs from Jenkins')).toBeVisible()
    await expect(dialog.getByRole('region', { name: 'These jobs take their Jenkinsfile from a repository' })).toContainText('shop: https://git.example.com/shop/shop.git (Jenkinsfile)')
    await expect(dialog.getByRole('region', { name: 'Not converted' })).toContainText('maven app')
    await expectNoA11yViolations(page, 'Fetch from server, done')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toBeHidden()
    // Opened again: empty, the token is gone.
    await page.getByRole('button', { name: 'Fetch from server…' }).click()
    await expect(dialog.getByLabel('API token')).toHaveValue('')
  })

  test('F01-H3 New project: folder, name and platform', async ({ page }) => {
    await page.getByRole('button', { name: 'New project…' }).click()
    const dialog = page.getByRole('dialog', { name: 'New project' })
    await expect(dialog.getByRole('button', { name: 'Create project' })).toBeDisabled()
    await dialog.getByRole('button', { name: 'Choose…' }).click()
    await expect(dialog.getByLabel('Name')).toHaveValue('project')
    await dialog.getByRole('radio', { name: 'GitLab CI/CD' }).check()
    await expectNoA11yViolations(page, 'New project')
    await dialog.getByRole('button', { name: 'Create project' }).click()
    await expect(dialog.getByText(/works in the desktop app/)).toBeVisible()
  })

  test('F01-E2 keyboard only: a row opens with Enter', async ({ page }) => {
    await openNext(page)
    await row(page, 'Jenkinsfile', 'shop').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { level: 1, name: 'shop: Jenkinsfile' })).toBeVisible()
  })

  test('F01-E3 a narrow window: the table scrolls, the page does not', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 })
    await openNext(page)
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(wide, 'the page scrolls sideways').toBe(false)
  })

  test('F02-H4 a TeamCity pipeline: build types become jobs', async ({ page }) => {
    await openNext(page)
    await row(page, '.teamcity/settings.kts', 'shop').click()
    await expect(page.getByRole('region', { name: '.teamcity/settings.kts', exact: true })).toContainText('object DeployDatabase : BuildType')
    const output = page.getByRole('region', { name: '.github/workflows/teamcity.yml (not written yet)' })
    await expect(output).toContainText('run: SqlPackage /Action:Publish /SourceFile:Shop.dacpac')
    await expect(output).toContainText('workflow_dispatch:')
  })

  test('the design page renders, in both themes', async ({ page }) => {
    for (const theme of ['light', 'dark']) {
      await page.goto(`/?design&theme=${theme}`)
      await expect(page.getByRole('heading', { name: 'StageTwo design system' })).toBeVisible()
    }
  })
})
