'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Highlighter,
  Lock,
  Maximize2,
  Minimize2,
  MousePointer,
  PenTool,
  Plus,
  StickyNote,
  Trash2,
  Undo2,
  WifiOff,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { fetchResourceBytes, type LearningResource } from '@/lib/rdp-learning-resources-api'
import {
  getCachedPdf,
  loadAnnotations,
  saveAnnotations,
  saveCachedPdf,
  type ReaderAnnotationState,
  type ReaderNote,
  type ReaderStroke,
} from '@/lib/rdp-offline-reader-store'

type ToolMode = 'read' | 'highlight' | 'pen'
type ReaderTheme = 'light' | 'sepia' | 'dark'

const HIGHLIGHT_COLORS = [
  { label: 'Yellow', value: 'rgba(250, 204, 21, 0.38)' },
  { label: 'Mint', value: 'rgba(52, 211, 153, 0.34)' },
  { label: 'Rose', value: 'rgba(251, 113, 133, 0.32)' },
]

const PEN_COLORS = [
  { label: 'Navy', value: '#0F2B46' },
  { label: 'Crimson', value: '#DC2626' },
  { label: 'Teal', value: '#0D9488' },
]

export function ProtectedPdfReader({
  resource,
  participantName,
  participantEmail,
  enrollmentId,
  onClose,
  onCachedOffline,
  fetchBytes,
  watermarkRole,
}: {
  resource: LearningResource
  participantName: string
  participantEmail: string
  enrollmentId: number | null
  onClose: () => void
  onCachedOffline?: (resourceId: number) => void
  fetchBytes?: (resourceId: number) => Promise<ArrayBuffer>
  watermarkRole?: string
}) {
  const userKey = (participantEmail || participantName || 'participant').toLowerCase()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const pdfCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfDocRef = useRef<any>(null)
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [numPages, setNumPages] = useState(0)
  const [page, setPage] = useState(1)
  const [jumpInput, setJumpInput] = useState('1')
  const [scale, setScale] = useState(1.15)
  const [theme, setTheme] = useState<ReaderTheme>('light')
  const [tool, setTool] = useState<ToolMode>('read')
  const [highlightColor, setHighlightColor] = useState(HIGHLIGHT_COLORS[0].value)
  const [penColor, setPenColor] = useState(PEN_COLORS[0].value)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [noteDraft, setNoteDraft] = useState('')
  const [isBlurred, setIsBlurred] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [offlineSource, setOfflineSource] = useState<'cached' | 'network'>('network')
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 })

  const [annotations, setAnnotations] = useState<ReaderAnnotationState | null>(null)
  const drawingStrokeRef = useRef<ReaderStroke | null>(null)
  const [liveStroke, setLiveStroke] = useState<ReaderStroke | null>(null)

  const openedStamp = useMemo(() => {
    const d = new Date()
    return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`
  }, [])

  const watermarkText = useMemo(() => {
    const rolePart = watermarkRole ? `${watermarkRole} · ` : ''
    const idPart = enrollmentId ? ` · Enrolment #${enrollmentId}` : ''
    return `CONFIDENTIAL · ${rolePart}${participantName || 'Participant'} (${participantEmail || 'Verified'})${idPart} · ${openedStamp} · Ungozu R & D`
  }, [watermarkRole, participantName, participantEmail, enrollmentId, openedStamp])

  // Load saved annotations + PDF bytes (offline-first via IndexedDB, then authenticated network)
  useEffect(() => {
    let active = true
    async function init() {
      setLoading(true)
      setError('')
      try {
        const saved = await loadAnnotations(userKey, resource.id)
        if (!active) return
        setAnnotations(saved)
        setPage(Math.max(1, saved.lastPage || 1))
        setJumpInput(String(Math.max(1, saved.lastPage || 1)))

        let bytes: ArrayBuffer
        const cached = await getCachedPdf(userKey, resource.id, resource.sha256)
        if (cached && cached.bytes && cached.bytes.byteLength > 0) {
          bytes = cached.bytes.slice(0)
          setOfflineSource('cached')
        } else {
          const downloaded = fetchBytes
            ? await fetchBytes(resource.id)
            : await fetchResourceBytes(resource.id, 'mine')
          bytes = downloaded.slice(0)
          setOfflineSource('network')
          await saveCachedPdf({
            userKey,
            resourceId: resource.id,
            sha256: resource.sha256,
            title: resource.title,
            originalFilename: resource.original_filename,
            sizeBytes: resource.size_bytes,
            moduleId: resource.module_id,
            versionId: resource.programme_version_id,
            fileRevision: resource.file_revision ?? 1,
            bytes: downloaded.slice(0),
          })
          onCachedOffline?.(resource.id)
        }

        const pdfjs = await import('pdfjs-dist')
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'

        const task = pdfjs.getDocument({
          data: new Uint8Array(bytes),
          useSystemFonts: true,
        })
        const doc = await task.promise
        if (!active) {
          await task.destroy()
          return
        }
        pdfDocRef.current = doc
        setNumPages(doc.numPages)
        const clamped = Math.min(Math.max(1, saved.lastPage || 1), doc.numPages)
        setPage(clamped)
        setJumpInput(String(clamped))
      } catch (e) {
        if (!active) return
        setError(
          e instanceof Error
            ? e.message
            : 'Unable to open protected document. Check your connection if opening for the first time.',
        )
      } finally {
        if (active) setLoading(false)
      }
    }
    void init()
    return () => {
      active = false
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel()
        } catch {
          // ignore
        }
      }
      if (pdfDocRef.current) {
        if (typeof pdfDocRef.current.destroy === 'function') {
          void pdfDocRef.current.destroy()
        } else if (typeof pdfDocRef.current.cleanup === 'function') {
          void pdfDocRef.current.cleanup()
        }
        pdfDocRef.current = null
      }
    }
  }, [resource, userKey, onCachedOffline])

  // Persist annotations whenever changed
  const persist = useCallback((next: ReaderAnnotationState) => {
    setAnnotations(next)
    void saveAnnotations(next)
  }, [])

  // Render current page onto canvas + burn diagonal forensic watermark directly into canvas pixels
  useEffect(() => {
    const doc = pdfDocRef.current
    const canvas = pdfCanvasRef.current
    if (!doc || !canvas || numPages === 0) return

    let cancelled = false
    async function renderPage() {
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel()
          } catch {
            // ignore
          }
        }
        const pdfPage = await doc.getPage(page)
        if (cancelled) return

        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const viewport = pdfPage.getViewport({ scale })
        const ctx = canvas!.getContext('2d')
        if (!ctx) return

        canvas!.width = Math.floor(viewport.width * dpr)
        canvas!.height = Math.floor(viewport.height * dpr)
        canvas!.style.width = `${Math.floor(viewport.width)}px`
        canvas!.style.height = `${Math.floor(viewport.height)}px`
        setCanvasSize({ width: Math.floor(viewport.width), height: Math.floor(viewport.height) })

        ctx.save()
        ctx.scale(dpr, dpr)
        const task = pdfPage.render({ canvasContext: ctx, viewport })
        renderTaskRef.current = task
        await task.promise
        if (cancelled) return

        // Burn personalized forensic watermark directly into the rendered canvas pixels
        ctx.save()
        ctx.globalAlpha = 0.13
        ctx.fillStyle = '#0F2B46'
        ctx.font = '600 13px system-ui, -apple-system, Segoe UI, sans-serif'
        ctx.textAlign = 'center'
        const stepX = 340
        const stepY = 175
        for (let y = -100; y < viewport.height + 200; y += stepY) {
          for (let x = -120; x < viewport.width + 240; x += stepX) {
            ctx.save()
            ctx.translate(x, y)
            ctx.rotate((-28 * Math.PI) / 180)
            ctx.fillText(watermarkText, 0, 0)
            ctx.restore()
          }
        }
        // Subtle footer stamp on every page
        ctx.globalAlpha = 0.45
        ctx.fillStyle = '#475569'
        ctx.font = '600 10px system-ui, sans-serif'
        ctx.textAlign = 'left'
        ctx.fillText(watermarkText, 14, viewport.height - 10)
        ctx.restore()

        ctx.restore()
      } catch (e) {
        if ((e as { name?: string })?.name !== 'RenderingCancelledException') {
          console.error('PDF render error', e)
        }
      }
    }
    void renderPage()
    return () => {
      cancelled = true
    }
  }, [page, scale, numPages, watermarkText])

  // Redraw annotation strokes layer whenever page, zoom, or strokes change
  useEffect(() => {
    const drawCanvas = drawCanvasRef.current
    if (!drawCanvas || canvasSize.width === 0 || canvasSize.height === 0) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    drawCanvas.width = Math.floor(canvasSize.width * dpr)
    drawCanvas.height = Math.floor(canvasSize.height * dpr)
    drawCanvas.style.width = `${canvasSize.width}px`
    drawCanvas.style.height = `${canvasSize.height}px`

    const ctx = drawCanvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, drawCanvas.width, drawCanvas.height)
    ctx.save()
    ctx.scale(dpr, dpr)

    const pageStrokes = annotations?.strokes[page] ?? []
    const allStrokes = liveStroke ? [...pageStrokes, liveStroke] : pageStrokes

    for (const s of allStrokes) {
      if (s.points.length < 2) continue
      ctx.beginPath()
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.strokeStyle = s.color
      ctx.lineWidth = s.tool === 'highlight' ? 18 * scale : 2.5 * scale
      ctx.moveTo(s.points[0].x * canvasSize.width, s.points[0].y * canvasSize.height)
      for (let i = 1; i < s.points.length; i++) {
        ctx.lineTo(s.points[i].x * canvasSize.width, s.points[i].y * canvasSize.height)
      }
      ctx.stroke()
    }
    ctx.restore()
  }, [annotations, page, canvasSize, scale, liveStroke])

  // Anti-copy, anti-print, keyboard navigation, and blur-on-focus-loss privacy curtain
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (
        (mod && ['c', 's', 'p', 'u', 'a'].includes(key)) ||
        e.key === 'PrintScreen' ||
        e.key === 'F12'
      ) {
        e.preventDefault()
        e.stopPropagation()
        if (e.key === 'PrintScreen') setIsBlurred(true)
        return
      }
      // Don't hijack arrow keys when typing inside a note textarea or page input
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'TEXTAREA' || tag === 'INPUT') return
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault()
        goToPage(page + 1)
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault()
        goToPage(page - 1)
      } else if (e.key === 'Escape' && !document.fullscreenElement) {
        onClose()
      }
    }
    const onBlur = () => setIsBlurred(true)
    const onVis = () => {
      if (document.hidden) setIsBlurred(true)
    }
    const onFs = () => setIsFullscreen(!!document.fullscreenElement)

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVis)
    document.addEventListener('fullscreenchange', onFs)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVis)
      document.removeEventListener('fullscreenchange', onFs)
    }
  })

  function goToPage(target: number) {
    if (numPages === 0) return
    const next = Math.min(Math.max(1, target), numPages)
    setPage(next)
    setJumpInput(String(next))
    if (annotations && annotations.lastPage !== next) {
      persist({ ...annotations, lastPage: next })
    }
  }

  function toggleBookmark() {
    if (!annotations) return
    const exists = annotations.bookmarks.includes(page)
    const bookmarks = exists
      ? annotations.bookmarks.filter((p) => p !== page)
      : [...annotations.bookmarks, page].sort((a, b) => a - b)
    persist({ ...annotations, bookmarks })
  }

  function addNote() {
    if (!annotations || !noteDraft.trim()) return
    const note: ReaderNote = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      page,
      text: noteDraft.trim(),
      createdAt: new Date().toISOString(),
    }
    persist({ ...annotations, notes: [note, ...annotations.notes] })
    setNoteDraft('')
  }

  function deleteNote(noteId: string) {
    if (!annotations) return
    persist({ ...annotations, notes: annotations.notes.filter((n) => n.id !== noteId) })
  }

  function undoStroke() {
    if (!annotations) return
    const list = annotations.strokes[page] ?? []
    if (list.length === 0) return
    persist({
      ...annotations,
      strokes: { ...annotations.strokes, [page]: list.slice(0, -1) },
    })
  }

  function clearPageStrokes() {
    if (!annotations) return
    const next = { ...annotations.strokes }
    delete next[page]
    persist({ ...annotations, strokes: next })
  }

  function normalizedPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    }
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (tool === 'read') return
    e.currentTarget.setPointerCapture(e.pointerId)
    const pt = normalizedPoint(e)
    const stroke: ReaderStroke = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      tool,
      color: tool === 'highlight' ? highlightColor : penColor,
      points: [pt],
    }
    drawingStrokeRef.current = stroke
    setLiveStroke(stroke)
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingStrokeRef.current) return
    const pt = normalizedPoint(e)
    const updated: ReaderStroke = {
      ...drawingStrokeRef.current,
      points: [...drawingStrokeRef.current.points, pt],
    }
    drawingStrokeRef.current = updated
    setLiveStroke(updated)
  }

  function onPointerUp() {
    if (!drawingStrokeRef.current || !annotations) return
    const finished = drawingStrokeRef.current
    drawingStrokeRef.current = null
    setLiveStroke(null)
    if (finished.points.length >= 2) {
      const prev = annotations.strokes[page] ?? []
      persist({
        ...annotations,
        strokes: { ...annotations.strokes, [page]: [...prev, finished] },
      })
    }
  }

  async function toggleFullscreen() {
    if (!containerRef.current) return
    if (document.fullscreenElement) {
      await document.exitFullscreen()
    } else {
      await containerRef.current.requestFullscreen()
    }
  }

  const isBookmarked = annotations?.bookmarks.includes(page) ?? false
  const pageFilter =
    theme === 'dark'
      ? 'invert(0.9) hue-rotate(180deg)'
      : theme === 'sepia'
        ? 'sepia(0.28) contrast(0.96)'
        : 'none'

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Protected Reader: ${resource.title}`}
      onContextMenu={(e) => e.preventDefault()}
      onCopy={(e) => e.preventDefault()}
      onCut={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      className="fixed inset-0 z-50 flex flex-col bg-slate-950 text-slate-100 select-none"
    >
      <style>{`@media print { body * { display: none !important; } }`}</style>

      {/* Top Toolbar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <Lock className="h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-white">{resource.title}</p>
            <p className="flex items-center gap-2 text-[11px] text-slate-400">
              <span>Protected View · No Download / Copy</span>
              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                <WifiOff className="h-3 w-3" />
                {offlineSource === 'cached' ? 'Loaded Offline' : 'Saved for Offline'}
              </span>
            </p>
          </div>
        </div>

        {/* Navigation & Zoom */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-slate-200 hover:bg-slate-800"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
            aria-label="Previous page"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const n = Number(jumpInput)
              if (Number.isFinite(n)) goToPage(n)
            }}
            className="flex items-center gap-1 text-xs"
          >
            <input
              aria-label="Jump to page"
              value={jumpInput}
              onChange={(e) => setJumpInput(e.target.value)}
              className="w-12 rounded border border-slate-700 bg-slate-800 px-1.5 py-1 text-center text-xs text-white"
            />
            <span className="text-slate-400">/ {numPages || '—'}</span>
          </form>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-slate-200 hover:bg-slate-800"
            disabled={page >= numPages}
            onClick={() => goToPage(page + 1)}
            aria-label="Next page"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>

          <span className="mx-1 h-4 w-px bg-slate-700" />

          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-slate-200 hover:bg-slate-800"
            onClick={() => setScale((s) => Math.max(0.65, +(s - 0.15).toFixed(2)))}
            aria-label="Zoom out"
          >
            <ZoomOut className="h-4 w-4" />
          </Button>
          <span className="w-11 text-center text-xs text-slate-300">{Math.round(scale * 100)}%</span>
          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-slate-200 hover:bg-slate-800"
            onClick={() => setScale((s) => Math.min(2.0, +(s + 0.15).toFixed(2)))}
            aria-label="Zoom in"
          >
            <ZoomIn className="h-4 w-4" />
          </Button>

          <span className="mx-1 h-4 w-px bg-slate-700" />

          {/* Theme Switcher */}
          <div className="flex overflow-hidden rounded border border-slate-700 text-[11px]">
            {(['light', 'sepia', 'dark'] as ReaderTheme[]).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTheme(t)}
                className={`px-2 py-1 capitalize ${
                  theme === t ? 'bg-amber-400 font-semibold text-slate-950' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <Button
            size="sm"
            variant="ghost"
            className={`h-8 px-2 ${isBookmarked ? 'text-amber-400' : 'text-slate-200'} hover:bg-slate-800`}
            onClick={toggleBookmark}
            aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark this page'}
            title="Bookmark page"
          >
            <Bookmark className="h-4 w-4" fill={isBookmarked ? 'currentColor' : 'none'} />
          </Button>

          <Button
            size="sm"
            variant="ghost"
            className={`h-8 gap-1 px-2 text-xs ${sidebarOpen ? 'bg-slate-800 text-amber-300' : 'text-slate-200'} hover:bg-slate-800`}
            onClick={() => setSidebarOpen((v) => !v)}
          >
            <StickyNote className="h-4 w-4" />
            <span className="hidden sm:inline">Notes ({annotations?.notes.length ?? 0})</span>
          </Button>

          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-slate-200 hover:bg-slate-800"
            onClick={() => void toggleFullscreen()}
            aria-label="Toggle fullscreen"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </Button>

          <Button
            size="sm"
            variant="ghost"
            className="h-8 px-2 text-slate-200 hover:bg-red-500/20 hover:text-red-300"
            onClick={onClose}
            aria-label="Close reader"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </header>

      {/* Annotation Sub-Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-slate-400">Annotate:</span>
          <button
            type="button"
            onClick={() => setTool('read')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 ${tool === 'read' ? 'bg-amber-400 font-semibold text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'}`}
          >
            <MousePointer className="h-3.5 w-3.5" /> Read
          </button>
          <button
            type="button"
            onClick={() => setTool('highlight')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 ${tool === 'highlight' ? 'bg-amber-400 font-semibold text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'}`}
          >
            <Highlighter className="h-3.5 w-3.5" /> Highlight
          </button>
          <button
            type="button"
            onClick={() => setTool('pen')}
            className={`inline-flex items-center gap-1 rounded px-2 py-1 ${tool === 'pen' ? 'bg-amber-400 font-semibold text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700'}`}
          >
            <PenTool className="h-3.5 w-3.5" /> Pen
          </button>

          {tool === 'highlight' && (
            <div className="ml-1 flex items-center gap-1">
              {HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c.label}
                  type="button"
                  title={c.label}
                  onClick={() => setHighlightColor(c.value)}
                  className={`h-5 w-5 rounded-full border-2 ${highlightColor === c.value ? 'border-white' : 'border-slate-600'}`}
                  style={{ background: c.value.replace(/0\.\d+\)/, '0.9)') }}
                />
              ))}
            </div>
          )}
          {tool === 'pen' && (
            <div className="ml-1 flex items-center gap-1">
              {PEN_COLORS.map((c) => (
                <button
                  key={c.label}
                  type="button"
                  title={c.label}
                  onClick={() => setPenColor(c.value)}
                  className={`h-5 w-5 rounded-full border-2 ${penColor === c.value ? 'border-white' : 'border-slate-600'}`}
                  style={{ background: c.value }}
                />
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={undoStroke}
            disabled={!(annotations?.strokes[page]?.length)}
            className="ml-2 inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            <Undo2 className="h-3.5 w-3.5" /> Undo
          </button>
          <button
            type="button"
            onClick={clearPageStrokes}
            disabled={!(annotations?.strokes[page]?.length)}
            className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            <Eraser className="h-3.5 w-3.5" /> Clear page marks
          </button>
        </div>

        {/* Reading progress bar */}
        {numPages > 0 && (
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <div className="h-1.5 w-28 overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-amber-400 transition-all"
                style={{ width: `${Math.round((page / numPages) * 100)}%` }}
              />
            </div>
            <span>{Math.round((page / numPages) * 100)}%</span>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      <div className="relative flex min-h-0 flex-1">
        {/* Scrollable Canvas Stage */}
        <div className="relative flex-1 overflow-auto bg-slate-950 p-4 sm:p-6">
          {loading && (
            <div className="flex h-full items-center justify-center text-sm text-slate-400">
              Loading protected document & applying watermark…
            </div>
          )}
          {error && (
            <div className="mx-auto max-w-lg rounded-lg border border-red-500/40 bg-red-950/40 p-4 text-sm text-red-200">
              {error}
            </div>
          )}
          {!loading && !error && (
            <div className="mx-auto flex justify-center">
              <div
                className={`relative shadow-2xl transition-all duration-150 ${isBlurred ? 'blur-2xl' : ''}`}
                style={{ width: canvasSize.width || 'auto', height: canvasSize.height || 'auto' }}
              >
                <canvas
                  ref={pdfCanvasRef}
                  className="block rounded bg-white"
                  style={{ filter: pageFilter }}
                />
                <canvas
                  ref={drawCanvasRef}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerUp}
                  className={`absolute inset-0 touch-none ${
                    tool === 'read' ? 'pointer-events-none' : 'cursor-crosshair'
                  }`}
                />
              </div>
            </div>
          )}

          {/* Blur-on-focus-loss privacy curtain */}
          {isBlurred && (
            <button
              type="button"
              onClick={() => setIsBlurred(false)}
              className="fixed inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-slate-950/80 backdrop-blur-md"
            >
              <Lock className="h-10 w-10 text-amber-400" />
              <p className="text-base font-semibold text-white">Protected Reader Paused</p>
              <p className="max-w-md text-center text-xs text-slate-300">
                Content is hidden whenever this window loses focus. Click anywhere to resume reading.
              </p>
            </button>
          )}
        </div>

        {/* Private Study Notes & Bookmarks Drawer */}
        {sidebarOpen && (
          <aside className="flex w-80 shrink-0 flex-col border-l border-slate-800 bg-slate-900">
            <div className="border-b border-slate-800 p-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-amber-400">
                Bookmarks ({annotations?.bookmarks.length ?? 0})
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {annotations?.bookmarks.length ? (
                  annotations.bookmarks.map((bp) => (
                    <button
                      key={bp}
                      type="button"
                      onClick={() => goToPage(bp)}
                      className={`rounded px-2 py-0.5 text-xs ${
                        bp === page
                          ? 'bg-amber-400 font-semibold text-slate-950'
                          : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                      }`}
                    >
                      p.{bp}
                    </button>
                  ))
                ) : (
                  <p className="text-xs text-slate-500">Click the bookmark icon to save key pages.</p>
                )}
              </div>
            </div>

            <div className="border-b border-slate-800 p-3">
              <label htmlFor="reader-note-input" className="block text-xs font-semibold uppercase tracking-wider text-amber-400">
                Add Reference Note (Page {page})
              </label>
              <textarea
                id="reader-note-input"
                rows={3}
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                placeholder="Write a private study note or follow-up reminder for this page…"
                className="mt-2 w-full rounded border border-slate-700 bg-slate-950 p-2 text-xs text-slate-100 placeholder:text-slate-500 select-text focus:border-amber-400 focus:outline-none"
              />
              <Button
                size="sm"
                onClick={addNote}
                disabled={!noteDraft.trim()}
                className="mt-2 w-full gap-1 bg-amber-400 text-slate-950 hover:bg-amber-300"
              >
                <Plus className="h-3.5 w-3.5" /> Save Note to Page {page}
              </Button>
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto p-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Saved Study Notes ({annotations?.notes.length ?? 0})
              </p>
              {annotations?.notes.length ? (
                annotations.notes.map((n) => (
                  <div key={n.id} className="rounded border border-slate-800 bg-slate-950 p-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => goToPage(n.page)}
                        className="font-semibold text-amber-300 hover:underline"
                      >
                        Jump to Page {n.page}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteNote(n.id)}
                        aria-label="Delete note"
                        className="text-slate-500 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="mt-1.5 whitespace-pre-wrap text-slate-200">{n.text}</p>
                  </div>
                ))
              ) : (
                <p className="text-xs text-slate-500">
                  Your private notes and highlights are saved locally for offline study.
                </p>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
