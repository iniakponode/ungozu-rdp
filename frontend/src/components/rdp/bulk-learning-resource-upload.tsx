'use client'

import { useRef, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { userErrorMessage } from '@/lib/api-errors'
import type { Module } from '@/lib/rdp-builder-api'
import { MAX_LEARNING_RESOURCE_BYTES, uploadResource } from '@/lib/rdp-learning-resources-api'

type Audience = 'participant' | 'staff'
type UploadRow = {
  id: number
  file: File
  title: string
  code: string
  moduleId: number
  status: 'pending' | 'uploading' | 'uploaded' | 'failed'
  error?: string
}

type Props = {
  versionId: number
  modules: Module[]
  defaultModuleId: number
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onUploaded: () => Promise<void>
}

function newRow(file: File, id: number, moduleId: number): UploadRow {
  const stem = file.name.replace(/\.(pdf|docx)$/i, '').trim()
  const slug = stem.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  return {
    id, file, moduleId,
    title: (stem.length >= 3 ? stem : `Document ${stem || id}`).slice(0, 255),
    code: (slug.length >= 3 ? slug : `document-${slug || id}`).slice(0, 100),
    status: 'pending',
  }
}

function validationError(row: UploadRow, modules: Module[], duplicate: boolean) {
  const { file, code, title, moduleId } = row
  if (!/^[^/\\\x00-\x1f]+\.(pdf|docx)$/i.test(file.name) || file.name.length > 255 ||
      file.size === 0 || file.size > MAX_LEARNING_RESOURCE_BYTES) {
    return 'Select a nonempty PDF or DOCX file no larger than 15 MiB, with a valid filename of at most 255 characters.'
  }
  if (title.trim().length < 3) return 'Enter a title with at least 3 characters.'
  if (!/^[a-z0-9][a-z0-9_-]{2,99}$/.test(code.trim())) {
    return 'Enter a 3 to 100 character code using lowercase letters, digits, hyphens or underscores, starting with a letter or digit.'
  }
  if (duplicate) return 'Use a different resource code for each document.'
  if (!modules.some(module => module.id === moduleId)) return 'Choose a module in the selected programme version.'
}

export function BulkLearningResourceUpload({
  versionId, modules, defaultModuleId, busy, onBusyChange, onUploaded,
}: Props) {
  const nextId = useRef(0)
  const [rows, setRows] = useState<UploadRow[]>([])
  const [audience, setAudience] = useState<Audience>('participant')
  const remaining = rows.filter(row => row.status !== 'uploaded')
  const uploadedCount = rows.length - remaining.length
  const failedCount = rows.filter(row => row.status === 'failed').length

  function updateRow(id: number, change: Partial<UploadRow>) {
    setRows(current => current.map(row => row.id === id ? { ...row, ...change } : row))
  }

  async function uploadBatch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !versionId || !remaining.length) return

    onBusyChange(true)
    let saved = false
    const codeCounts = new Map<string, number>()
    for (const row of rows) {
      const code = row.code.trim()
      codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1)
    }

    try {
      for (const row of remaining) {
        const code = row.code.trim()
        const error = validationError(row, modules, (codeCounts.get(code) ?? 0) > 1)
        if (error) {
          updateRow(row.id, { status: 'failed', error })
          continue
        }

        updateRow(row.id, { status: 'uploading', error: undefined })
        const filename = row.file.name.replace(/\.pdf$/i, '.pdf').replace(/\.docx$/i, '.docx')
        const file = filename === row.file.name ? row.file : new File([row.file], filename, {
          type: row.file.type, lastModified: row.file.lastModified,
        })
        try {
          await uploadResource({
            programme_version_id: versionId, module_id: row.moduleId, audience, file,
            resource_code: code, title: row.title.trim(),
          })
          saved = true
          updateRow(row.id, { status: 'uploaded' })
        } catch (error) {
          updateRow(row.id, { status: 'failed', error: userErrorMessage(error, 'Upload failed') })
        }
      }
      if (saved) await onUploaded()
    } finally {
      onBusyChange(false)
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>Bulk upload PDF / DOCX</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={uploadBatch} aria-label="Bulk DOCX upload" className="space-y-4">
          <fieldset disabled={busy || !versionId || !modules.length} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="bulk-resource-files">PDF or DOCX files (up to 15 MiB each)</Label>
                <Input id="bulk-resource-files" className="mt-1" type="file" accept=".pdf,.docx" multiple
                  onChange={event => {
                    const files = Array.from(event.currentTarget.files ?? [])
                    const additions = files.map(file => newRow(file, ++nextId.current, defaultModuleId))
                    setRows(current => [...current, ...additions])
                    event.currentTarget.value = ''
                  }} />
              </div>
              <div>
                <Label htmlFor="bulk-resource-audience">Batch audience</Label>
                <select id="bulk-resource-audience" value={audience} className="mt-1 w-full rounded-md border bg-background p-2 text-sm"
                  onChange={event => setAudience(event.target.value as Audience)}>
                  <option value="participant">Participant</option><option value="staff">Staff only</option>
                </select>
              </div>
            </div>
            {rows.length > 0 && (
              <ul className="space-y-3">
                {rows.map(row => (
                  <li key={row.id} className="space-y-3 rounded-md border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong className="break-all text-sm">{row.file.name}</strong>
                      <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${row.file.name}`}
                        onClick={() => setRows(current => current.filter(item => item.id !== row.id))}>Remove</Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div><Label htmlFor={`bulk-title-${row.id}`}>Title</Label>
                        <Input id={`bulk-title-${row.id}`} value={row.title} readOnly={row.status === 'uploaded'} maxLength={255}
                          onChange={event => updateRow(row.id, { title: event.target.value })} /></div>
                      <div><Label htmlFor={`bulk-code-${row.id}`}>Resource code</Label>
                        <Input id={`bulk-code-${row.id}`} value={row.code} readOnly={row.status === 'uploaded'} maxLength={100}
                          onChange={event => updateRow(row.id, { code: event.target.value })} /></div>
                      <div><Label htmlFor={`bulk-module-${row.id}`}>Module</Label>
                        <select id={`bulk-module-${row.id}`} value={row.moduleId} disabled={row.status === 'uploaded'}
                          className="w-full rounded-md border bg-background p-2 text-sm"
                          onChange={event => updateRow(row.id, { moduleId: Number(event.target.value) })}>
                          {modules.map(module => <option key={module.id} value={module.id}>{module.sequence_number}. {module.title}</option>)}
                        </select></div>
                    </div>
                    {row.status === 'uploaded' && <p className="text-sm">Saved as an unpublished draft</p>}
                    {row.status === 'uploading' && <p className="text-sm">Uploading…</p>}
                    {row.error && <p className="text-sm text-destructive">{row.error}</p>}
                  </li>
                ))}
              </ul>
            )}
            <Button type="submit" disabled={busy || !remaining.length}>
              {busy ? 'Working…' : failedCount ? 'Upload remaining documents' : 'Upload documents as drafts'}
            </Button>
          </fieldset>
          {rows.length > 0 && <p role="status" className="text-sm text-muted-foreground">
            {uploadedCount} saved, {failedCount} failed, {remaining.length - failedCount} pending
          </p>}
        </form>
      </CardContent>
    </Card>
  )
}
