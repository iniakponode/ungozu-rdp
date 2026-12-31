'use client'

/**
 * IndexedDB persistence for the Protected In-Portal PDF Reader:
 * - Caches protected PDF bytes after first load for offline reading
 * - Persists page bookmarks, private study/follow-up notes, normalized highlight/pen strokes,
 *   and last-read page per participant & resource
 */

export type ReaderStroke = {
  id: string
  tool: 'highlight' | 'pen'
  color: string
  points: Array<{ x: number; y: number }>
}

export type ReaderNote = {
  id: string
  page: number
  text: string
  createdAt: string
}

export type ReaderAnnotationState = {
  key: string
  resourceId: number
  lastPage: number
  bookmarks: number[]
  notes: ReaderNote[]
  strokes: Record<number, ReaderStroke[]>
  updatedAt: string
}

export type CachedPdfRecord = {
  key: string
  userKey: string
  resourceId: number
  sha256: string
  title: string
  originalFilename: string
  sizeBytes: number
  moduleId: number
  versionId: number
  fileRevision: number
  bytes: ArrayBuffer
  cachedAt: string
}

const DB_NAME = 'ungozu_rdp_protected_reader_v1'
const DB_VERSION = 1
const STORE_PDFS = 'pdfs'
const STORE_ANNOTATIONS = 'annotations'

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !('indexedDB' in window)) {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = window.indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_PDFS)) {
        const store = db.createObjectStore(STORE_PDFS, { keyPath: 'key' })
        store.createIndex('by_user', 'userKey', { unique: false })
      }
      if (!db.objectStoreNames.contains(STORE_ANNOTATIONS)) {
        db.createObjectStore(STORE_ANNOTATIONS, { keyPath: 'key' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('Could not open offline reader storage'))
  })
}

export function pdfCacheKey(userKey: string, resourceId: number, sha256: string): string {
  return `${userKey.toLowerCase()}::${resourceId}::${sha256}`
}

export function annotationKey(userKey: string, resourceId: number): string {
  return `${userKey.toLowerCase()}::${resourceId}`
}

export async function getCachedPdf(
  userKey: string,
  resourceId: number,
  sha256: string,
): Promise<CachedPdfRecord | null> {
  try {
    const db = await openDb()
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PDFS, 'readonly')
      const req = tx.objectStore(STORE_PDFS).get(pdfCacheKey(userKey, resourceId, sha256))
      req.onsuccess = () => resolve((req.result as CachedPdfRecord | undefined) ?? null)
      req.onerror = () => reject(req.error)
    })
  } catch {
    return null
  }
}

export async function saveCachedPdf(record: Omit<CachedPdfRecord, 'key' | 'cachedAt'>): Promise<void> {
  try {
    const db = await openDb()
    const full: CachedPdfRecord = {
      ...record,
      key: pdfCacheKey(record.userKey, record.resourceId, record.sha256),
      cachedAt: new Date().toISOString(),
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PDFS, 'readwrite')
      tx.objectStore(STORE_PDFS).put(full)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    // Non-fatal: reading still works online if browser blocks IndexedDB (e.g. private browsing)
  }
}

export async function listCachedPdfsForUser(userKey: string): Promise<CachedPdfRecord[]> {
  try {
    const db = await openDb()
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_PDFS, 'readonly')
      const idx = tx.objectStore(STORE_PDFS).index('by_user')
      const req = idx.getAll(userKey.toLowerCase())
      req.onsuccess = () => resolve((req.result as CachedPdfRecord[]) ?? [])
      req.onerror = () => reject(req.error)
    })
  } catch {
    return []
  }
}

export async function clearCachedPdfsForUser(userKey: string): Promise<void> {
  try {
    const db = await openDb()
    const records = await listCachedPdfsForUser(userKey)
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PDFS, 'readwrite')
      const store = tx.objectStore(STORE_PDFS)
      for (const rec of records) store.delete(rec.key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    // Ignore storage cleanup errors
  }
}

export async function loadAnnotations(
  userKey: string,
  resourceId: number,
): Promise<ReaderAnnotationState> {
  const key = annotationKey(userKey, resourceId)
  const empty: ReaderAnnotationState = {
    key,
    resourceId,
    lastPage: 1,
    bookmarks: [],
    notes: [],
    strokes: {},
    updatedAt: new Date().toISOString(),
  }
  try {
    const db = await openDb()
    const found = await new Promise<ReaderAnnotationState | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_ANNOTATIONS, 'readonly')
      const req = tx.objectStore(STORE_ANNOTATIONS).get(key)
      req.onsuccess = () => resolve(req.result as ReaderAnnotationState | undefined)
      req.onerror = () => reject(req.error)
    })
    return found ?? empty
  } catch {
    return empty
  }
}

export async function saveAnnotations(state: ReaderAnnotationState): Promise<void> {
  try {
    const db = await openDb()
    const payload: ReaderAnnotationState = { ...state, updatedAt: new Date().toISOString() }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ANNOTATIONS, 'readwrite')
      tx.objectStore(STORE_ANNOTATIONS).put(payload)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    // Ignore if storage quota exceeded
  }
}
