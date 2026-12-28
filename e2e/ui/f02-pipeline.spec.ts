// F02 One pipeline next to its converted file, with the steps that need a hand linked both ways.
import { expect, test } from '@playwright/test'
import { expectNoA11yViolations, openNext, row, watchConsole, workspaces } from '../helpers'

test.describe('F02 Pipeline', () => {
  let checkConsole: () => void
  test.beforeEach(async ({ page }) => {
    checkConsole = watchConsole(page)
    await page.goto('/')
    await openNext(page)
  })
  test.afterEach(() => checkConsole())

  test('F02-H1 source and converted file side by side, with the names the project chose', async ({ page }) => {
    await row(page, 'Jenkinsfile', 'shop').click()
    await expect(page.getByRole('region', { name: 'Jenkinsfile', exact: true })).toContainText("sh 'npm ci && npm run build'")
    const output = page.getByRole('region', { name: '.github/workflows/shop.yml (not written yet)' })
    await expect(output).toContainText('run: npm ci && npm run build')
    await expect(output).toContainText('FLYWAY_URL: ${{ secrets.SHOP_DATABASE_URL }}')
    await expect(page.getByRole('radio', { name: 'GitHub Actions' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('region', { name: 'What to do by hand' })).toContainText('Create the secret SHOP_DATABASE_URL')
    await expectNoA11yViolations(page, 'Pipeline')
  })

  test('F02-H2 markers: a marked step in the output shows the source line it came from', async ({ page }) => {
    await row(page, 'Jenkinsfile', 'full').click()
    await expect(page.getByText('Partly', { exact: true })).toBeVisible()
    const source = page.getByRole('region', { name: 'Jenkinsfile', exact: true })
    const output = page.getByRole('region', { name: /full\.yml/ })
    await output.getByText('# Not converted (Jenkinsfile line 47)').click()
    const line47 = source.locator('[data-line="47"]')
    await expect(line47).toContainText('slackSend')
    await expect(line47).toHaveClass(/outline-focus/)
    await expect(line47).toBeInViewport()
    await page.getByRole('region', { name: 'What to do by hand' }).getByRole('button', { name: 'line 43' }).click()
    await expect(source.locator('[data-line="43"]')).toHaveClass(/outline-focus/)
  })

  test('F02-H3 another platform: the file it lands in, the mapped runner and that platform\'s own to-dos', async ({ page }) => {
    await row(page, 'ci/Jenkinsfile.release', 'shop').click()
    await expect(page.getByRole('region', { name: '.github/workflows/release.yml (not written yet)' })).toContainText('runs-on: windows-2025')
    const picker = page.getByRole('radiogroup', { name: 'Convert to' })
    await picker.getByRole('radio', { name: 'Azure DevOps Pipelines' }).click()
    await expect(page.getByRole('region', { name: '.azure-pipelines/release.yml (not written yet)' })).toContainText('name: windows')
    await expect(page.getByRole('region', { name: 'What to do by hand' })).toContainText("Make a runner available for the Jenkins label 'windows'")
    // GitLab with four pipelines in this repository: each a child pipeline in its own file.
    await picker.getByRole('radio', { name: 'GitLab CI/CD' }).click()
    await expect(page.getByRole('region', { name: '.gitlab/ci/release.yml (not written yet)' })).toContainText('- saas-windows-medium-amd64')
    await expect(page.getByRole('contentinfo')).toContainText('To GitLab CI/CD')
  })

  test('F02-E1 the target picker: arrow keys move the choice, and wrap around', async ({ page }) => {
    await row(page, 'Jenkinsfile', 'shop').click()
    await page.getByRole('radio', { name: 'GitHub Actions' }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByRole('radio', { name: 'Azure DevOps Pipelines' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('radio', { name: 'Azure DevOps Pipelines' })).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    await expect(page.getByRole('radio', { name: 'GitLab CI/CD' })).toHaveAttribute('aria-checked', 'true')
  })

  test('F02-E2 back to the list, still loaded', async ({ page }) => {
    await row(page, 'Jenkinsfile', 'shop').click()
    await page.getByRole('main').getByRole('button', { name: 'Pipelines', exact: true }).click()
    await expect(row(page, 'ci/Jenkinsfile.release', 'shop')).toBeVisible()
    await expect(workspaces(page).getByRole('button', { name: 'Pipelines' })).toHaveAttribute('aria-current', 'page')
  })
})
