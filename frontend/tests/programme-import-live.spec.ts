import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'

const fixturePath = process.env.UNG_M4_LIVE_FIXTURE
if (process.env.UNG_RDP_PROGRAMME_IMPORT_MODE !== '1' || !fixturePath) {
  throw new Error('Run this test with the guarded acceptance runner.')
}
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf-8')) as {
  adminEmail: string; password: string; programmeZip: string; programmeSlug: string
}

async function savedProgramme(page: Page) {
  return page.evaluate(async slug => {
    const response = await fetch('/api/rdp-admin/builder/overview', { cache: 'no-store' })
    if (!response.ok) throw new Error(`Builder overview returned HTTP ${response.status}`)
    const data: { programmes: { slug: string; status: string; is_published: boolean }[] } = await response.json()
    return data.programmes.find(programme => programme.slug === slug) ?? null
  }, fixture.programmeSlug)
}

test('Previews a programme ZIP and creates a draft exactly once', async ({ page }) => {
  await page.goto('/admin/login')
  await page.getByLabel('Email').fill(fixture.adminEmail)
  await page.getByLabel('Password', { exact: true }).fill(fixture.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/\/admin\/?$/)
  await page.goto('/admin/builder/import')

  const templateDownload = page.waitForEvent('download')
  await page.getByRole('link', { name: 'Download CSV template ZIP' }).click()
  expect((await templateDownload).suggestedFilename()).toBe('rdp_programme_import_template.zip')

  await page.getByLabel('Programme ZIP (up to 1 MiB)').setInputFiles(fixture.programmeZip)
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.getByText('Import preview', { exact: true })).toBeVisible()
  await page.getByText('programme.csv (1)', { exact: true }).click()
  await expect(page.getByRole('cell', { name: fixture.programmeSlug, exact: true })).toBeVisible()
  expect(await savedProgramme(page)).toBeNull()

  const submit = page.getByRole('button', { name: 'Create draft programme' })
  await expect(submit).toBeDisabled()
  await page.getByRole('checkbox', { name: /I have reviewed this bundle/ }).check()
  await submit.click()
  await expect(page.getByText('Draft programme imported', { exact: true })).toBeVisible()
  expect(await savedProgramme(page)).toMatchObject({ status: 'draft', is_published: false })

  await page.reload()
  await page.getByLabel('Programme ZIP (up to 1 MiB)').setInputFiles(fixture.programmeZip)
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.getByText('This bundle was already imported', { exact: true })).toBeVisible()
  await expect(submit).toHaveCount(0)
})
