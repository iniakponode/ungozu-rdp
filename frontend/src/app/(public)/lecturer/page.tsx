'use client'

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  BookOpen,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Lock,
  Upload,
  WifiOff,
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ProtectedPdfReader } from '@/components/rdp/protected-pdf-reader'
import { userErrorMessage } from '@/lib/api-errors'
import { formatRdpEventTime } from '@/lib/rdp-event-time'
import type { LearningResource } from '@/lib/rdp-learning-resources-api'
import {
  fetchLecturerResourceBytes,
  getLecturerDashboard,
  getLecturerModuleAssessments,
  getLecturerResources,
  recordLecturerEvaluation,
  reviewLecturerSubmission,
  uploadLecturerDraftResource,
  type LecturerDashboard,
  type LecturerModuleAssessments,
} from '@/lib/rdp-lecturers-api'
import { listCachedPdfsForUser } from '@/lib/rdp-offline-reader-store'

type LecturerTab = 'modules' | 'upload' | 'assessments' | 'events'

export default function GuestLecturerPortalPage() {
  const router = useRouter()
  const [tab, setTab] = useState<LecturerTab>('modules')
  const [dashboard, setDashboard] = useState<LecturerDashboard | null>(null)
  const [resources, setResources] = useState<LearningResource[]>([])
  const [cachedIds, setCachedIds] = useState<Set<number>>(new Set())
  const [activeResource, setActiveResource] = useState<LearningResource | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  // Draft upload state
  const [uploadModuleId, setUploadModuleId] = useState<number | ''>('')
  const [uploadTitle, setUploadTitle] = useState('')
  const [uploadAudience, setUploadAudience] = useState<'participant' | 'staff'>('participant')
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)

  // Module assessment state
  const [selectedAssessmentKey, setSelectedAssessmentKey] = useState('')
  const [assessmentData, setAssessmentData] = useState<LecturerModuleAssessments | null>(null)
  const [loadingAssessments, setLoadingAssessments] = useState(false)
  const [reviewFeedback, setReviewFeedback] = useState<Record<string, string>>({})
  const [evalDraft, setEvalDraft] = useState<
    Record<number, { criterion_id: string; score: string; evidence: string; feedback: string }>
  >({})

  const loadPortal = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [dash, resList] = await Promise.all([getLecturerDashboard(), getLecturerResources()])
      setDashboard(dash)
      setResources(resList)
      const userKey = (dash.lecturer.email || dash.lecturer.full_name || 'lecturer').toLowerCase()
      const cached = await listCachedPdfsForUser(userKey)
      setCachedIds(new Set(cached.map((r) => r.resourceId)))

      const firstUploadable = dash.assignments.find((a) => a.can_upload_drafts)
      if (firstUploadable) setUploadModuleId(firstUploadable.module_id)

      const firstAssessable = dash.assignments.find((a) => a.can_assess)
      if (firstAssessable) {
        setSelectedAssessmentKey(`${firstAssessable.cohort_id}:${firstAssessable.module_id}`)
      }
    } catch (e) {
      setError(userErrorMessage(e, 'Could not load Guest Lecturer Portal'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadPortal()
  }, [loadPortal])

  const assessableAssignments = useMemo(
    () => (dashboard?.assignments ?? []).filter((a) => a.can_assess),
    [dashboard],
  )
  const uploadableAssignments = useMemo(
    () => (dashboard?.assignments ?? []).filter((a) => a.can_upload_drafts),
    [dashboard],
  )

  const loadModuleAssessments = useCallback(async (key: string) => {
    if (!key) return
    const [cohortStr, moduleStr] = key.split(':')
    const cohortId = Number(cohortStr)
    const moduleId = Number(moduleStr)
    if (!cohortId || !moduleId) return
    setLoadingAssessments(true)
    try {
      const data = await getLecturerModuleAssessments(cohortId, moduleId)
      setAssessmentData(data)
    } catch (e) {
      toast.error(userErrorMessage(e, 'Could not load module assessments'))
    } finally {
      setLoadingAssessments(false)
    }
  }, [])

  useEffect(() => {
    if (tab === 'assessments' && selectedAssessmentKey) {
      void loadModuleAssessments(selectedAssessmentKey)
    }
  }, [tab, selectedAssessmentKey, loadModuleAssessments])

  async function handleLogout() {
    await fetch('/api/auth/lecturer-logout', { method: 'POST' })
    router.push('/lecturer/login')
    router.refresh()
  }

  async function handleUploadDraft(e: FormEvent) {
    e.preventDefault()
    if (!uploadModuleId || !uploadFile) {
      toast.error('Select a module and a PDF or DOCX file.')
      return
    }
    setUploading(true)
    try {
      await uploadLecturerDraftResource({
        module_id: Number(uploadModuleId),
        title: uploadTitle.trim(),
        audience: uploadAudience,
        file: uploadFile,
      })
      toast.success('Draft uploaded! It is saved as unpublished until the Programme Admin reviews and publishes it.')
      setUploadTitle('')
      setUploadFile(null)
      const updated = await getLecturerResources()
      setResources(updated)
      setTab('modules')
    } catch (err) {
      toast.error(userErrorMessage(err, 'Could not upload draft material'))
    } finally {
      setUploading(false)
    }
  }

  async function handleReviewSubmission(
    enrollmentId: number,
    itemId: number,
    status: 'reviewed' | 'needs_work',
  ) {
    if (!assessmentData) return
    const key = `${enrollmentId}:${itemId}`
    const feedback = (reviewFeedback[key] ?? '').trim()
    if (feedback.length < 5) {
      toast.error('Enter at least 5 characters of feedback before submitting a review.')
      return
    }
    try {
      await reviewLecturerSubmission(assessmentData.cohort_id, assessmentData.module_id, enrollmentId, itemId, {
        status,
        feedback,
      })
      toast.success(status === 'reviewed' ? 'Submission marked as reviewed' : 'Revision requested from participant')
      await loadModuleAssessments(selectedAssessmentKey)
    } catch (err) {
      toast.error(userErrorMessage(err, 'Could not submit review'))
    }
  }

  async function handleRecordEvaluation(enrollmentId: number) {
    if (!assessmentData) return
    const draft = evalDraft[enrollmentId]
    if (!draft?.criterion_id || draft.score === '' || draft.evidence.trim().length < 10 || draft.feedback.trim().length < 5) {
      toast.error('Select a rubric criterion, enter a score, evidence (10+ chars), and feedback (5+ chars).')
      return
    }
    try {
      await recordLecturerEvaluation(assessmentData.cohort_id, assessmentData.module_id, enrollmentId, {
        criterion_id: Number(draft.criterion_id),
        score: Number(draft.score),
        evidence: draft.evidence.trim(),
        feedback: draft.feedback.trim(),
      })
      toast.success('Rubric evaluation recorded')
      setEvalDraft((prev) => ({
        ...prev,
        [enrollmentId]: { criterion_id: '', score: '', evidence: '', feedback: '' },
      }))
      await loadModuleAssessments(selectedAssessmentKey)
    } catch (err) {
      toast.error(userErrorMessage(err, 'Could not save rubric evaluation'))
    }
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-16 text-sm text-muted-foreground sm:px-6">
        Loading Guest Lecturer Portal…
      </div>
    )
  }

  if (error || !dashboard) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 sm:px-6">
        <Card>
          <CardContent className="pt-6 space-y-4">
            <p className="text-sm text-destructive">{error || 'Please sign in as a Guest Lecturer.'}</p>
            <div className="flex gap-3">
              <Button onClick={() => router.push('/lecturer/login')}>Sign in</Button>
              <Button variant="outline" onClick={() => void loadPortal()}>
                Retry
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  const tabs: Array<{ id: LecturerTab; label: string; show: boolean }> = [
    { id: 'modules', label: 'Assigned Modules & Materials', show: true },
    { id: 'upload', label: 'Upload Draft Slides', show: uploadableAssignments.length > 0 },
    { id: 'assessments', label: 'Module Assessments', show: assessableAssignments.length > 0 },
    { id: 'events', label: `Cohort Events (${dashboard.events.length})`, show: true },
  ]

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-8 sm:px-6">
      <div className="rounded-xl border bg-card p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">
              Guest Lecturer &amp; Module Facilitator Portal
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">
              Welcome, {dashboard.lecturer.full_name}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {dashboard.lecturer.email} · {dashboard.assignments.length} assigned module
              {dashboard.assignments.length === 1 ? '' : 's'}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void handleLogout()}>
            Sign out
          </Button>
        </div>
      </div>

      <nav aria-label="Guest lecturer workspace" className="flex flex-wrap gap-2 rounded-xl border bg-card p-3">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? 'page' : undefined}
              className={`rounded-lg border px-3 py-2 text-sm font-medium transition-colors ${
                tab === t.id
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground'
              }`}
            >
              {t.label}
            </button>
          ))}
      </nav>

      {tab === 'modules' && (
        <div className="space-y-5">
          {dashboard.assignments.map((a) => {
            const modResources = resources.filter((r) => r.module_id === a.module_id)
            return (
              <Card key={a.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-primary">
                        {a.cohort_label}
                      </p>
                      <CardTitle className="mt-1">
                        Module {a.module_sequence}: {a.module_title}
                      </CardTitle>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs">
                      {a.access_expires_at && (
                        <span className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-muted-foreground">
                          <Clock className="h-3.5 w-3.5" />
                          Access until {a.access_expires_at.slice(0, 10)}
                        </span>
                      )}
                      {a.can_assess && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 font-medium text-emerald-700 dark:text-emerald-300">
                          <ClipboardCheck className="h-3.5 w-3.5" />
                          Module Assessor
                        </span>
                      )}
                    </div>
                  </div>
                  {a.module_summary && <p className="mt-2 text-sm text-muted-foreground">{a.module_summary}</p>}
                </CardHeader>
                <CardContent className="space-y-5">
                  {(a.learning_outcomes || a.completion_criteria) && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      {a.learning_outcomes && (
                        <div className="rounded-md border bg-muted/20 p-3 text-sm">
                          <p className="text-xs font-semibold uppercase text-muted-foreground">Learning outcomes</p>
                          <p className="mt-1 whitespace-pre-wrap">{a.learning_outcomes}</p>
                        </div>
                      )}
                      {a.completion_criteria && (
                        <div className="rounded-md border bg-muted/20 p-3 text-sm">
                          <p className="text-xs font-semibold uppercase text-muted-foreground">Completion criteria</p>
                          <p className="mt-1 whitespace-pre-wrap">{a.completion_criteria}</p>
                        </div>
                      )}
                    </div>
                  )}

                  <div>
                    <h3 className="flex items-center gap-2 text-sm font-semibold">
                      <Lock className="h-4 w-4 text-primary" />
                      <span>Protected Module Materials ({modResources.length})</span>
                    </h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      Includes both Participant resources and Facilitator/Staff guides for this module. Documents open in
                      the watermarked, copy-protected reader with offline access after first load.
                    </p>
                    <div className="mt-3 space-y-2">
                      {modResources.length === 0 && (
                        <p className="text-sm text-muted-foreground">No materials uploaded for this module yet.</p>
                      )}
                      {modResources.map((item) => {
                        const isPdf = /\.pdf$/i.test(item.original_filename)
                        const isOfflineReady = cachedIds.has(item.id)
                        return (
                          <div
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-medium uppercase text-muted-foreground">
                                  {item.audience === 'staff' ? 'Facilitator Guide' : 'Participant Material'} · Rev{' '}
                                  {item.file_revision}
                                </span>
                                {!item.is_published && (
                                  <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                                    Draft · Pending Admin Review
                                  </span>
                                )}
                                {isPdf && isOfflineReady && (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                                    <WifiOff className="h-3 w-3" />
                                    Offline Ready
                                  </span>
                                )}
                              </div>
                              <strong className="mt-0.5 block break-words text-sm">{item.title}</strong>
                              <p className="text-xs text-muted-foreground">
                                {(item.size_bytes / 1024).toFixed(0)} KiB · Watermarked &amp; copy-protected
                              </p>
                            </div>
                            {isPdf ? (
                              <Button size="sm" onClick={() => setActiveResource(item)}>
                                <BookOpen className="mr-1.5 h-4 w-4" />
                                Open Protected Reader
                              </Button>
                            ) : (
                              <span className="text-xs text-muted-foreground">DOCX Draft (awaiting PDF publish)</span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  {a.assessment_criteria.length > 0 && (
                    <details className="rounded-md border p-3 text-sm">
                      <summary className="cursor-pointer font-medium">
                        View programme assessment rubric ({a.assessment_criteria.length} criteria)
                      </summary>
                      <div className="mt-3 space-y-2">
                        {a.assessment_criteria.map((c) => (
                          <div key={c.id} className="rounded border bg-muted/20 p-2.5 text-xs">
                            <p className="font-semibold">
                              {c.title} (Pass: {c.pass_score}/{c.max_score})
                            </p>
                            {c.description && <p className="mt-1 text-muted-foreground">{c.description}</p>}
                          </div>
                        ))}
                      </div>
                    </details>
                  )}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {tab === 'upload' && uploadableAssignments.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <Upload className="h-5 w-5 text-primary" />
              <span>Upload Supplementary Slides or Readings (Draft)</span>
            </CardTitle>
            <p className="text-sm text-muted-foreground">
              Uploaded files are scoped strictly to your assigned module and saved as{' '}
              <strong>unpublished drafts</strong> until the Programme Administrator reviews and publishes them.
            </p>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleUploadDraft} className="space-y-4">
              <div>
                <Label htmlFor="draft-module">Assigned module</Label>
                <select
                  id="draft-module"
                  className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={uploadModuleId}
                  onChange={(e) => setUploadModuleId(e.target.value ? Number(e.target.value) : '')}
                  required
                >
                  {uploadableAssignments.map((a) => (
                    <option key={a.id} value={a.module_id}>
                      {a.cohort_label} — Module {a.module_sequence}: {a.module_title}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <Label htmlFor="draft-title">Document title</Label>
                  <Input
                    id="draft-title"
                    placeholder="e.g. Week 2 Guest Slides — Research Gap Mapping"
                    value={uploadTitle}
                    onChange={(e) => setUploadTitle(e.target.value)}
                    required
                  />
                </div>
                <div>
                  <Label htmlFor="draft-audience">Intended audience</Label>
                  <select
                    id="draft-audience"
                    className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                    value={uploadAudience}
                    onChange={(e) => setUploadAudience(e.target.value as 'participant' | 'staff')}
                  >
                    <option value="participant">Participant material (slides / reading)</option>
                    <option value="staff">Facilitator / staff guide</option>
                  </select>
                </div>
              </div>

              <div>
                <Label htmlFor="draft-file">PDF or DOCX file (max 15 MiB, PDF recommended)</Label>
                <Input
                  id="draft-file"
                  type="file"
                  accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
                  required
                />
              </div>

              <Button type="submit" disabled={uploading}>
                {uploading ? 'Uploading draft…' : 'Submit Draft for Admin Review'}
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      {tab === 'assessments' && assessableAssignments.length > 0 && (
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-lg">Module-Scoped Assessments</CardTitle>
                  <p className="text-sm text-muted-foreground">
                    Review participant submissions and record rubric evaluations for your assigned module(s). Final
                    programme completion and certificates remain under Admin sign-off.
                  </p>
                </div>
                <select
                  aria-label="Assigned module for assessment"
                  className="rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={selectedAssessmentKey}
                  onChange={(e) => setSelectedAssessmentKey(e.target.value)}
                >
                  {assessableAssignments.map((a) => (
                    <option key={a.id} value={`${a.cohort_id}:${a.module_id}`}>
                      {a.cohort_label} — Module {a.module_sequence}: {a.module_title}
                    </option>
                  ))}
                </select>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {loadingAssessments && <p className="text-sm text-muted-foreground">Loading submissions…</p>}
              {!loadingAssessments && assessmentData && assessmentData.participants.length === 0 && (
                <p className="text-sm text-muted-foreground">No active enrolled participants in this cohort yet.</p>
              )}
              {!loadingAssessments &&
                assessmentData?.participants.map((p) => {
                  const evDraft = evalDraft[p.enrollment_id] ?? {
                    criterion_id: '',
                    score: '',
                    evidence: '',
                    feedback: '',
                  }
                  return (
                    <div key={p.enrollment_id} className="rounded-lg border p-4 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-semibold">{p.participant_name}</h3>
                        <span className="text-xs uppercase text-muted-foreground">
                          Enrolment #{p.enrollment_id} · {p.completion_status.replaceAll('_', ' ')}
                        </span>
                      </div>

                      <div className="space-y-2">
                        <p className="text-xs font-semibold uppercase text-muted-foreground">
                          Module curriculum submissions
                        </p>
                        {p.submissions.map((sub) => {
                          const key = `${p.enrollment_id}:${sub.item_id}`
                          return (
                            <div key={sub.item_id} className="rounded-md border bg-muted/20 p-3 space-y-2 text-sm">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <strong>{sub.title}</strong>
                                <span className="rounded-full bg-background px-2 py-0.5 text-xs capitalize">
                                  {sub.status.replaceAll('_', ' ')}
                                </span>
                              </div>
                              {sub.evidence ? (
                                <>
                                  <p className="whitespace-pre-wrap text-xs text-muted-foreground">{sub.evidence}</p>
                                  {sub.reviewed_feedback && (
                                    <p className="text-xs text-primary">
                                      Previous feedback: {sub.reviewed_feedback}
                                    </p>
                                  )}
                                  <div className="flex flex-wrap gap-2 pt-1">
                                    <Input
                                      placeholder="Enter review feedback for participant…"
                                      value={reviewFeedback[key] ?? ''}
                                      onChange={(e) =>
                                        setReviewFeedback((prev) => ({ ...prev, [key]: e.target.value }))
                                      }
                                      className="min-w-[220px] flex-1"
                                    />
                                    <Button
                                      size="sm"
                                      onClick={() => void handleReviewSubmission(p.enrollment_id, sub.item_id, 'reviewed')}
                                    >
                                      <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                                      Mark Reviewed
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      onClick={() =>
                                        void handleReviewSubmission(p.enrollment_id, sub.item_id, 'needs_work')
                                      }
                                    >
                                      Needs Work
                                    </Button>
                                  </div>
                                </>
                              ) : (
                                <p className="text-xs text-muted-foreground">No submission yet.</p>
                              )}
                            </div>
                          )
                        })}
                      </div>

                      {assessmentData.criteria.length > 0 && (
                        <div className="rounded-md border p-3 space-y-3">
                          <p className="text-xs font-semibold uppercase text-muted-foreground">
                            Record Rubric Evaluation
                          </p>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <select
                              className="rounded-md border border-input bg-background px-3 py-2 text-xs"
                              value={evDraft.criterion_id}
                              onChange={(e) =>
                                setEvalDraft((prev) => ({
                                  ...prev,
                                  [p.enrollment_id]: { ...evDraft, criterion_id: e.target.value },
                                }))
                              }
                            >
                              <option value="">Select rubric criterion…</option>
                              {assessmentData.criteria.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.title} (max {c.max_score}, pass {c.pass_score})
                                </option>
                              ))}
                            </select>
                            <Input
                              type="number"
                              min={0}
                              placeholder="Score"
                              value={evDraft.score}
                              onChange={(e) =>
                                setEvalDraft((prev) => ({
                                  ...prev,
                                  [p.enrollment_id]: { ...evDraft, score: e.target.value },
                                }))
                              }
                            />
                          </div>
                          <Textarea
                            rows={2}
                            placeholder="Assessment evidence summary (10+ characters)…"
                            value={evDraft.evidence}
                            onChange={(e) =>
                              setEvalDraft((prev) => ({
                                ...prev,
                                [p.enrollment_id]: { ...evDraft, evidence: e.target.value },
                              }))
                            }
                          />
                          <Textarea
                            rows={2}
                            placeholder="Constructive feedback for participant (5+ characters)…"
                            value={evDraft.feedback}
                            onChange={(e) =>
                              setEvalDraft((prev) => ({
                                ...prev,
                                [p.enrollment_id]: { ...evDraft, feedback: e.target.value },
                              }))
                            }
                          />
                          <Button size="sm" onClick={() => void handleRecordEvaluation(p.enrollment_id)}>
                            Save Rubric Score
                          </Button>
                        </div>
                      )}
                    </div>
                  )
                })}
            </CardContent>
          </Card>
        </div>
      )}

      {tab === 'events' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <CalendarDays className="h-5 w-5 text-primary" />
              <span>Upcoming Cohort Events &amp; Live Sessions</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {dashboard.events.length === 0 ? (
              <p className="text-sm text-muted-foreground">No upcoming events published for your cohort(s).</p>
            ) : (
              dashboard.events.map((e) => (
                <div key={e.id} className="rounded-md border p-3">
                  <p className="font-medium">{e.title}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {formatRdpEventTime(e.starts_at)} · {e.delivery_mode ?? e.event_type}
                  </p>
                  {e.description && <p className="mt-2 text-sm text-muted-foreground">{e.description}</p>}
                  {e.meeting_url && (
                    <a
                      href={e.meeting_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-2 inline-block text-sm font-medium text-primary underline"
                    >
                      Open meeting link
                    </a>
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      )}

      {activeResource && (
        <ProtectedPdfReader
          resource={activeResource}
          participantName={dashboard.lecturer.full_name}
          participantEmail={dashboard.lecturer.email}
          enrollmentId={null}
          watermarkRole="GUEST LECTURER"
          fetchBytes={fetchLecturerResourceBytes}
          onClose={() => setActiveResource(null)}
          onCachedOffline={(resourceId) => {
            setCachedIds((prev) => {
              const next = new Set(prev)
              next.add(resourceId)
              return next
            })
          }}
        />
      )}
    </div>
  )
}
