/** M4.5D-3: real Next.js browser -> BFF -> FastAPI -> disposable MariaDB. No network mocks. */
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

if (process.env.UNG_M4_LIVE_MODE !== '1') throw new Error('STOP: live runner guard missing')
const fixturePath = process.env.UNG_M4_LIVE_FIXTURE
if (!fixturePath) throw new Error('STOP: isolated fixture path missing')
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  adminEmail:string; participantEmails:string[]; password:string;
  versionId:number; moduleId:number; moduleTitle:string; cohortIds:number[]; enrollmentIds:number[];
  moduleSequenceNumber?: number;
  docxInitial:string; docxReplacement:string; marker:string
}
const original = `M4 Live Learning ${fixture.marker}`
const revised = `M4 Live Revised ${fixture.marker}`
const moduleName = `Module ${fixture.moduleSequenceNumber ?? 1}: ${fixture.moduleTitle}`

async function loginAdmin(page:Page) {
  await page.goto('/admin/login')
  await page.locator('#email').fill(fixture.adminEmail)
  await page.locator('#password').fill(fixture.password)
  await page.getByRole('button',{name:'Sign in'}).click()
  await expect(page).toHaveURL(/\/admin\/?$/,{timeout:30000})
  await page.goto('/admin/learning-resources')
  await expect(page.getByRole('heading',{name:'Protected learning resources'})).toBeVisible()
  await page.locator('#resource-version').selectOption(String(fixture.versionId))
  await page.getByLabel('Curriculum module').selectOption(String(fixture.moduleId))
}
async function openLearningMaterials(page: Page) {
  await page.getByRole('button',{name:'Programme resources'}).click()
  await expect(page.getByText('Learning materials by curriculum module')).toBeVisible()
}

async function loginParticipant(page:Page,index:number) {
  await page.goto('/login')
  await page.locator('#participant-email').fill(fixture.participantEmails[index])
  await page.locator('#participant-password').fill(fixture.password)
  await page.getByRole('button',{name:'Sign in'}).click()
  await expect(page).toHaveURL(/\/portal\/?$/,{timeout:30000})
  await expect(page.getByRole('heading',{name:/Welcome,/})).toBeVisible({timeout:30000})
  await openLearningMaterials(page)
}
function resourceCard(page:Page,title:string) {
  return page.locator('div.flex.flex-wrap.items-center.justify-between.gap-3.rounded-md.border.p-3').filter({has:page.getByText(title,{exact:true})})
}

async function browserStatus(page: Page, url: string) {
  return page.evaluate(async endpoint => {
    const response = await fetch(endpoint, {credentials: 'same-origin', cache: 'no-store'})
    return response.status
  }, url)
}

async function expectDownload(page: Page, file: string) {
  const downloadEvent = page.waitForEvent('download')
  await page.getByRole('region', {name: moduleName}).getByRole('button', {name: 'Download DOCX'}).click()
  const download = await downloadEvent
  expect(download.suggestedFilename()).toBe(path.basename(file))
  expect(fs.readFileSync(await download.path())).toEqual(fs.readFileSync(file))
}

test('Real-browser full DOCX lifecycle through authenticated BFF and FastAPI', async ({browser}) => {
  const adminContext=await browser.newContext({acceptDownloads:true})
  const a=await adminContext.newPage()
  const participantContext=await browser.newContext({acceptDownloads:true})
  const p=await participantContext.newPage()
  const forbiddenContext=await browser.newContext()
  const other=await forbiddenContext.newPage()
  let downloadUrl: string
  try {
    await test.step('Admin login, version/module and original upload',async()=>{
      await loginAdmin(a)
      const resourceCode = `m4-live-${fixture.marker}`
      await a.locator('#resource-code').fill(resourceCode)
      await a.locator('#resource-title').fill(original)
      await a.locator('#resource-file').setInputFiles(fixture.docxInitial)
      const upload = a.waitForResponse(response => response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/rdp-learning-resources/admin/upload')
      await a.getByRole('button',{name:'Upload unpublished document'}).click()
      expect((await upload).status()).toBe(201)
      await expect(resourceCard(a,original)).toBeVisible({timeout:30000})
      await expect(resourceCard(a,original)).toContainText('Draft')

      const documents = await a.evaluate(async versionId => {
        const response = await fetch(`/api/rdp-learning-resources/admin?programme_version_id=${versionId}`, {
          credentials: 'same-origin', cache: 'no-store',
        })
        if (!response.ok) throw new Error(`Browser admin resource list returned HTTP ${response.status}`)
        return await response.json() as {id: number; module_id: number; resource_code: string}[]
      }, fixture.versionId)
      const matches = documents.filter(document => document.resource_code === resourceCode)
      expect(matches).toHaveLength(1)
      const [document] = matches
      expect(document.module_id).toBe(fixture.moduleId)
      downloadUrl = `/api/rdp-learning-resources/mine/${document.id}/download`
    })
    await test.step('Unpublished DOCX hidden in participant portal',async()=>{
      await loginParticipant(p,0)
      await expect(p.getByText(original,{exact:true})).toHaveCount(0)
      expect(await browserStatus(p, downloadUrl)).toBe(404)
      await loginParticipant(other,1)
      await expect(other.getByText(original,{exact:true})).toHaveCount(0)
    })
    await test.step('Publish and confirm participant visibility and cohort isolation',async()=>{
      await resourceCard(a,original).getByRole('button',{name:'Publish',exact:true}).click()
      await expect(resourceCard(a,original)).toContainText('Published')
      await p.reload()
      await openLearningMaterials(p)
      await expect(p.getByRole('region', {name: moduleName}).getByText(original,{exact:true})).toBeVisible()
      await other.reload()
      await openLearningMaterials(other)
      await expect(other.getByText(original,{exact:true})).toHaveCount(0)
      expect(await browserStatus(other, downloadUrl)).toBe(404)
      await expectDownload(p, fixture.docxInitial)
    })
    await test.step('Metadata edits, previous revision and enforced unpublish on replacement',async()=>{
      await resourceCard(a,original).getByRole('button',{name:'Edit metadata'}).click()
      await resourceCard(a,original).locator('input[id^="doc-title-"]').fill(revised)
      await resourceCard(a,original).getByRole('button',{name:'Save metadata'}).click()
      await expect(resourceCard(a,revised)).toBeVisible()
      await resourceCard(a,revised).locator('input[id^="doc-replace-"]').setInputFiles(fixture.docxReplacement)
      a.once('dialog',async dialog=>dialog.accept())
      await resourceCard(a,revised).getByRole('button',{name:'Replace (save previous revision)'}).click()
      await expect(resourceCard(a,revised)).toContainText('revision 2',{timeout:30000})
      await expect(resourceCard(a,revised)).toContainText('Draft')
      await resourceCard(a,revised).getByRole('button',{name:/Revision history/}).click()
      await expect(a.getByText('Current revision: 2')).toBeVisible()
      await expect(a.getByText(`v1: ${path.basename(fixture.docxInitial)}`, {exact: false})).toBeVisible()
      await p.reload()
      await openLearningMaterials(p)
      await expect(p.getByText(revised,{exact:true})).toHaveCount(0)
      expect(await browserStatus(p, downloadUrl)).toBe(404)
    })
    await test.step('Archive, restore-as-draft and republish',async()=>{
      a.once('dialog',async d=>d.accept())
      await resourceCard(a,revised).getByRole('button',{name:'Archive document'}).click()
      await expect(resourceCard(a,revised)).toContainText('Archived')
      expect(await browserStatus(p, downloadUrl)).toBe(404)
      a.once('dialog',async d=>d.accept())
      await resourceCard(a,revised).getByRole('button',{name:'Restore draft'}).click()
      await expect(resourceCard(a,revised)).toContainText('Draft')
      expect(await browserStatus(p, downloadUrl)).toBe(404)
      await resourceCard(a,revised).getByRole('button',{name:'Publish',exact:true}).click()
      await expect(resourceCard(a,revised)).toContainText('Published')
      await p.reload()
      await openLearningMaterials(p)
      await expect(p.getByRole('region', {name: moduleName}).getByText(revised,{exact:true})).toBeVisible()
      expect(await browserStatus(other, downloadUrl)).toBe(404)
      await expectDownload(p, fixture.docxReplacement)
    })
  } finally {
    await adminContext.close();await participantContext.close();await forbiddenContext.close()
  }
})

test('Bulk DOCX uploads keep successful drafts and retry a conflicting document', async ({ page }) => {
  const existingCode = `bulk-existing-${fixture.marker}`
  const firstCode = `bulk-first-${fixture.marker}`
  const secondCode = `bulk-second-${fixture.marker}`
  await loginAdmin(page)
  await page.getByLabel('Resource code (unique per version)').fill(existingCode)
  await page.getByLabel('Document title', { exact: true }).fill('Existing upload for bulk test')
  await page.getByLabel('DOCX file (maximum 15 MiB)').setInputFiles(fixture.docxInitial)
  await page.getByRole('button', { name: 'Upload unpublished document' }).click()
  await expect(resourceCard(page, 'Existing upload for bulk test')).toContainText('Draft')

  const batch = page.getByRole('form', { name: 'Bulk DOCX upload' })
  await batch.getByLabel('Batch audience').selectOption('staff')
  await batch.getByLabel('DOCX files (up to 15 MiB each)').setInputFiles([
    fixture.docxInitial, fixture.docxReplacement,
  ])
  const first = batch.getByRole('listitem').filter({ hasText: path.basename(fixture.docxInitial) })
  const second = batch.getByRole('listitem').filter({ hasText: path.basename(fixture.docxReplacement) })
  await first.getByLabel('Title', { exact: true }).fill('First bulk document')
  await first.getByLabel('Resource code').fill(firstCode)
  await second.getByLabel('Title', { exact: true }).fill('Second bulk document')
  await second.getByLabel('Resource code').fill(existingCode)
  await batch.getByRole('button', { name: 'Upload documents as drafts' }).click()
  await expect(batch.getByRole('status')).toHaveText('1 saved, 1 failed, 0 pending')
  await expect(first).toContainText('Saved as an unpublished draft')
  await expect(second).toContainText('Resource code already exists in this version.')
  await expect(resourceCard(page, 'First bulk document')).toContainText('staff')
  await expect(resourceCard(page, 'First bulk document')).toContainText('Draft')

  const retryCodes: string[] = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (request.method() === 'POST' && url.pathname === '/api/rdp-learning-resources/admin/upload') {
      retryCodes.push(url.searchParams.get('resource_code') ?? '')
    }
  })
  await second.getByLabel('Resource code').fill(secondCode)
  await batch.getByRole('button', { name: 'Upload remaining documents' }).click()
  await expect(batch.getByRole('status')).toHaveText('2 saved, 0 failed, 0 pending')
  await expect(resourceCard(page, 'Second bulk document')).toContainText('Draft')
  await expect(resourceCard(page, 'Second bulk document')).toContainText('staff')
  expect(retryCodes).toEqual([secondCode])
})
