import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

/** Collects console errors and uncaught exceptions; call the returned check at the end of a test. */
export function watchConsole(page: Page) {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(`uncaught: ${e.message}`))
  return () => expect(errors, 'console errors').toEqual([])
}

/** axe scan; failures list rule id, impact and the first offending element. */
export async function expectNoA11yViolations(page: Page, label: string) {
  // Legacy mode runs entirely in this page: Electron cannot open the extra page axe otherwise uses.
  const r = await new AxeBuilder({ page }).setLegacyMode(true).analyze()
  const found = r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes[0]?.target.join(' ')} - ${v.help}`)
  expect(found, `axe violations on ${label}`).toEqual([])
}

/**
 * Opens the next sample folder from the start page. In the browser: first the migration project
 * (shop, shop-teamcity and full), then the full repository on its own.
 */
export async function openNext(page: Page) {
  await page.getByRole('button', { name: 'Open…' }).click()
  await expect(page.getByRole('heading', { name: 'Pipelines', exact: true })).toBeVisible()
  await expect(page.getByRole('cell', { name: 'Jenkinsfile', exact: true }).first()).toBeVisible()
}

/** A pipeline's row; repo only matters in a project of several repositories. */
export const row = (page: Page, path: string, repo?: string) => {
  let r = page.getByRole('row').filter({ has: page.getByRole('cell', { name: path, exact: true }) })
  if (repo) r = r.filter({ has: page.getByRole('cell', { name: repo, exact: true }) })
  return r
}

export const workspaces = (page: Page) => page.getByRole('navigation', { name: 'Workspaces' })
