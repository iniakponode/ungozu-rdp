'use client'

import Link from 'next/link'
import { useState } from 'react'

import { ApiErrorAlert } from '@/components/ui/api-error-alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { apiErrorFromResponse, userErrorMessage } from '@/lib/api-errors'

const base = '/api/rdp-admin/builder/import'
type Receipt = { programme_slug: string; row_counts: Record<string, number> }
type Preview = {
  bundle_sha256: string
  can_import: boolean
  receipt: Receipt | null
  errors: { file: string; line: number | null; message: string }[]
  warnings: string[]
  datasets: { file: string; columns: string[]; rows: { line: number; values: Record<string, string> }[] }[]
}

async function upload<T>(endpoint: string, file: File): Promise<T> {
  const response = await fetch(`${base}/${endpoint}`, {
    method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file, cache: 'no-store',
  })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return response.json() as Promise<T>
}

export default function ProgrammeImportPage() {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null)
  const [error, setError] = useState('')

  function selectFile(selected: File | null) {
    setFile(selected)
    setPreview(null)
    setReceipt(null)
    setConfirmed(false)
    setError('')
  }

  async function previewFile(event: React.FormEvent) {
    event.preventDefault()
    if (!file || busy) return
    setPreview(null)
    setReceipt(null)
    setConfirmed(false)
    if (!file.name.toLowerCase().endsWith('.zip') || !file.size || file.size > 1024 * 1024) {
      setError('Choose a nonempty ZIP of up to 1 MiB.')
      return
    }
    setError('')
    setBusy('preview')
    try {
      setPreview(await upload<Preview>('preview', file))
    } catch (err) {
      setError(userErrorMessage(err, 'Could not preview the programme bundle.'))
    } finally {
      setBusy(null)
    }
  }

  async function importDraft() {
    if (!file || !preview?.can_import || !confirmed || busy || receipt) return
    setError('')
    setBusy('import')
    try {
      const query = new URLSearchParams({ bundle_sha256: preview.bundle_sha256, confirmed: 'yes' })
      setReceipt(await upload<Receipt>(`confirm?${query}`, file))
    } catch (err) {
      setError(userErrorMessage(err, 'Could not import the programme bundle.'))
    } finally {
      setBusy(null)
    }
  }

  const imported = receipt ?? preview?.receipt
  return (
    <div className="max-w-5xl space-y-6">
      <header className="space-y-2">
        <Link href="/admin/builder" className="text-sm text-primary underline">Programme Builder</Link>
        <h1 className="text-2xl font-bold">Import programme</h1>
        <p className="text-sm text-muted-foreground">Preview a CSV bundle before creating a draft programme, version and cohorts.</p>
      </header>
      <Card>
        <CardHeader><CardTitle>Upload CSV bundle</CardTitle></CardHeader>
        <CardContent>
          <form onSubmit={previewFile} className="space-y-4">
            <p className="text-sm text-muted-foreground">Fill in the template CSVs and keep all ten files at the top level of the ZIP. Use UTF-8, dates in YYYY-MM-DD and whole amounts in currency minor units. Fee plan codes must be unique across the bundle.</p>
            <a href={`${base}/template`} className="inline-block text-sm text-primary underline" download>Download CSV template ZIP</a>
            <div className="space-y-2">
              <Label htmlFor="programme-import-zip">Programme ZIP (up to 1 MiB)</Label>
              <Input id="programme-import-zip" type="file" accept=".zip,application/zip" disabled={busy !== null}
                onChange={event => selectFile(event.target.files?.[0] ?? null)} required />
            </div>
            <Button type="submit" disabled={!file || busy !== null}>{busy === 'preview' ? 'Checking bundle…' : 'Preview import'}</Button>
          </form>
        </CardContent>
      </Card>
      <ApiErrorAlert message={error} />
      {imported && <Card><CardContent className="space-y-2 pt-6" role="status">
        <p className="font-semibold">{receipt ? 'Draft programme imported' : 'This bundle was already imported'}</p>
        <p className="text-sm">Programme slug <strong>{imported.programme_slug}</strong></p>
        <Link href="/admin/builder" className="text-sm text-primary underline">Open Programme Builder</Link>
      </CardContent></Card>}
      {preview && <Card>
        <CardHeader><CardTitle>Import preview</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {preview.errors.length > 0 && <section className="space-y-2" aria-label="Validation errors" role="alert">
            <p className="font-semibold">{preview.errors.length} {preview.errors.length === 1 ? 'error' : 'errors'} to correct</p>
            <ul className="max-h-72 list-disc space-y-1 overflow-auto pl-5 text-sm">
              {preview.errors.map((issue, index) => <li key={index}><strong>{issue.file}{issue.line !== null && `, line ${issue.line}`}</strong> {issue.message}</li>)}
            </ul>
          </section>}
          {preview.warnings.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            {preview.warnings.map(warning => <li key={warning}>{warning}</li>)}
          </ul>}
          <div className="space-y-2">
            {preview.datasets.map(dataset => <details key={dataset.file} className="rounded-md border p-3">
              <summary className="cursor-pointer text-sm font-medium">{dataset.file} ({dataset.rows.length})</summary>
              {dataset.rows.length > 0 && <div className="mt-3 max-h-80 overflow-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr><th scope="col" className="p-2">Line</th>{dataset.columns.map(column => <th key={column} scope="col" className="p-2">{column}</th>)}</tr></thead>
                  <tbody>{dataset.rows.map(row => <tr key={row.line} className="border-t">
                    <td className="p-2 align-top">{row.line}</td>{dataset.columns.map(column => <td key={column} className="max-w-80 whitespace-pre-wrap break-words p-2 align-top">{row.values[column]}</td>)}
                  </tr>)}</tbody>
                </table>
              </div>}
            </details>)}
          </div>
          {preview.can_import && !imported && <div className="space-y-3 border-t pt-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={confirmed} disabled={busy !== null} onChange={event => setConfirmed(event.target.checked)} />
              I have reviewed this bundle and want to create these draft records.
            </label>
            <Button type="button" disabled={!confirmed || busy !== null} onClick={importDraft}>
              {busy === 'import' ? 'Creating drafts…' : 'Create draft programme'}
            </Button>
          </div>}
        </CardContent>
      </Card>}
    </div>
  )
}
