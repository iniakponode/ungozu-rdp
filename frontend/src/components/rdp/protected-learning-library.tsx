'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { BookOpen, Lock, Trash2, WifiOff } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { userErrorMessage } from '@/lib/api-errors'
import { downloadResource, participantResources, type LearningResource } from '@/lib/rdp-learning-resources-api'
import {
  clearCachedPdfsForUser,
  listCachedPdfsForUser,
  type CachedPdfRecord,
} from '@/lib/rdp-offline-reader-store'
import { ProtectedPdfReader } from '@/components/rdp/protected-pdf-reader'
import type { CatalogueModule } from '@/lib/rdp-catalogue'
import type { PortalDashboard } from '@/lib/rdp-portal-api'

type CohortResource = PortalDashboard['resources'][number]
type Group = { key: string; title: string; documents: LearningResource[]; links: CohortResource[] }

function safeExternalLink(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch { return null }
}

function cachedToResource(rec: CachedPdfRecord): LearningResource {
  return {
    id: rec.resourceId,
    programme_version_id: rec.versionId,
    module_id: rec.moduleId,
    resource_code: `OFFLINE-${rec.resourceId}`,
    title: rec.title,
    audience: 'participant',
    original_filename: rec.originalFilename,
    size_bytes: rec.sizeBytes,
    sha256: rec.sha256,
    is_published: true,
    is_archived: false,
    file_revision: rec.fileRevision,
  }
}

export function ProtectedLearningLibrary({
  versionId,
  modules,
  cohortResources,
  enrollmentId = null,
  participantName = '',
  participantEmail = '',
}: {
  versionId: number | null
  modules: CatalogueModule[]
  cohortResources: CohortResource[]
  enrollmentId?: number | null
  participantName?: string | null
  participantEmail?: string | null
}) {
  const userKey = (participantEmail || participantName || 'participant').toLowerCase()
  const [result, setResult] = useState<{ versionId: number; items: LearningResource[]; error: string; offlineFallback?: boolean } | null>(null)
  const [downloadError, setDownloadError] = useState('')
  const [cachedIds, setCachedIds] = useState<Set<number>>(new Set())
  const [activeResource, setActiveResource] = useState<LearningResource | null>(null)
  const [clearingCache, setClearingCache] = useState(false)

  const fetchError = result?.versionId === versionId ? result.error : ''
  const offlineFallback = result?.versionId === versionId && Boolean(result.offlineFallback)
  const loading = versionId !== null && result?.versionId !== versionId

  const refreshCachedIds = useCallback(async () => {
    const cached = await listCachedPdfsForUser(userKey)
    setCachedIds(new Set(cached.map(r => r.resourceId)))
    return cached
  }, [userKey])

  useEffect(() => {
    void refreshCachedIds()
  }, [refreshCachedIds])

  useEffect(() => {
    if (!versionId) return
    let active = true
    participantResources(versionId)
      .then(items => { if (active) setResult({ versionId, items, error: '', offlineFallback: false }) })
      .catch(async e => {
        const cached = await listCachedPdfsForUser(userKey)
        const matching = cached.filter(r => r.versionId === versionId).map(cachedToResource)
        if (!active) return
        if (matching.length > 0) {
          setResult({
            versionId,
            items: matching,
            error: '',
            offlineFallback: true,
          })
        } else {
          setResult({
            versionId,
            items: [],
            error: userErrorMessage(e, 'Unable to load protected learning documents'),
            offlineFallback: false,
          })
        }
      })
    return () => { active = false }
  }, [versionId, userKey])

  const groups = useMemo(() => {
    const documents = result?.versionId === versionId ? result.items : []
    const byModule = new Map<number, Group>()
    for (const curriculumModule of [...modules].sort((a, b) => a.sequence_number - b.sequence_number)) {
      byModule.set(curriculumModule.id, {
        key: `module-${curriculumModule.id}`, title: `Module ${curriculumModule.sequence_number}: ${curriculumModule.title}`,
        documents: [], links: [],
      })
    }
    const other: Group = { key: 'other', title: 'General programme materials', documents: [], links: [] }
    for (const item of documents) {
      const group = byModule.get(item.module_id)
      ;(group ?? other).documents.push(item)
    }
    for (const item of cohortResources) {
      const group = item.module_id == null ? null : byModule.get(item.module_id)
      ;(group ?? other).links.push(item)
    }
    const present = [...byModule.values()].filter(group => group.documents.length || group.links.length)
    if (other.documents.length || other.links.length) present.push(other)
    return present
  }, [modules, result, versionId, cohortResources])

  async function downloadLegacyDocx(item: LearningResource) {
    setDownloadError('')
    try { await downloadResource(item.id, 'mine', item.original_filename) }
    catch(e) { setDownloadError(userErrorMessage(e, 'Document download failed')) }
  }

  async function handleClearOfflineCache() {
    setClearingCache(true)
    try {
      await clearCachedPdfsForUser(userKey)
      setCachedIds(new Set())
    } finally {
      setClearingCache(false)
    }
  }

  return <>
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Lock className="h-4 w-4 text-primary" />
              <span>Protected learning materials by curriculum module</span>
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Materials open inside the watermarked, copy-protected reader with private highlighting, bookmarks, study notes, and offline access after first load. Direct PDF downloads are disabled to protect programme intellectual property.
            </p>
          </div>
          {cachedIds.size > 0 && (
            <Button
              variant="outline"
              size="sm"
              disabled={clearingCache}
              onClick={() => void handleClearOfflineCache()}
              title="Remove cached offline PDF copies from this browser (your notes and highlights are kept)"
            >
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              Clear offline copies ({cachedIds.size})
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        {offlineFallback && (
          <div role="status" className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
            <WifiOff className="h-4 w-4 shrink-0" />
            <span>Offline mode: showing materials previously opened and cached on this device.</span>
          </div>
        )}
        {(fetchError || downloadError) && <p role="alert" className="text-sm text-destructive">{fetchError || downloadError}</p>}
        {loading && <p role="status" className="text-sm text-muted-foreground">Loading protected learning documents…</p>}
        {!versionId && <p className="text-sm text-muted-foreground">No version-linked documents are available for this enrolment. Cohort references, if any, are listed below.</p>}
        {!loading && groups.length === 0 && !fetchError && <p className="text-sm text-muted-foreground">No learning materials have been published for this enrolment.</p>}
        {groups.map(group => <section key={group.key} aria-label={group.title} className="rounded-lg border p-4">
          <h3 className="font-semibold">{group.title}</h3>
          <div className="mt-3 space-y-3">
            {group.documents.map(item => {
              const isPdf = /\.pdf$/i.test(item.original_filename)
              const isOfflineReady = cachedIds.has(item.id)
              return <div key={`document-${item.id}`} className="flex flex-wrap items-start justify-between gap-3 rounded-md border p-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-medium uppercase text-muted-foreground">
                      Protected {isPdf ? 'PDF' : 'DOCX'} · Revision {item.file_revision ?? 1}
                    </p>
                    {isPdf && isOfflineReady && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                        <WifiOff className="h-3 w-3" />
                        Offline Ready
                      </span>
                    )}
                  </div>
                  <strong className="mt-0.5 block break-words">{item.title}</strong>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {(item.size_bytes / 1024).toFixed(0)} KiB · Watermarked &amp; copy-protected
                  </p>
                </div>
                {isPdf ? (
                  <Button size="sm" onClick={() => setActiveResource(item)}>
                    <BookOpen className="mr-1.5 h-4 w-4" />
                    Open Protected Reader
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => void downloadLegacyDocx(item)}>
                    Download DOCX
                  </Button>
                )}
              </div>
            })}
            {group.links.map(item => {
              const href = safeExternalLink(item.url)
              return <div key={`link-${item.id}`} className="rounded-md border p-3">
                <p className="text-xs font-medium uppercase text-muted-foreground">Cohort reference{item.month_number ? ` · Month ${item.month_number}` : ''} · {item.resource_type}</p>
                <strong className="block break-words">{item.title}</strong>
                {item.description && <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{item.description}</p>}
                {href && <a href={href} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm font-medium text-primary underline">Open reference</a>}
              </div>
            })}
          </div>
        </section>)}
      </CardContent>
    </Card>

    {activeResource && (
      <ProtectedPdfReader
        resource={activeResource}
        participantName={participantName || 'Participant'}
        participantEmail={participantEmail || ''}
        enrollmentId={enrollmentId}
        onClose={() => setActiveResource(null)}
        onCachedOffline={resourceId => {
          setCachedIds(prev => {
            const next = new Set(prev)
            next.add(resourceId)
            return next
          })
        }}
      />
    )}
  </>
}
