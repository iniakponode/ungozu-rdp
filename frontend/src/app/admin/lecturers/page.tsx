'use client'

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react'
import { Check, Copy, Mail, ShieldCheck, Trash2, UserPlus, UserX } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { userErrorMessage } from '@/lib/api-errors'
import {
  adminAssignGuestLecturer,
  adminDeleteLecturerAssignment,
  adminListGuestLecturers,
  adminResendLecturerInvite,
  adminSetLecturerStatus,
  adminUpdateLecturerAssignment,
  type AdminCohortModuleOption,
  type AdminGuestLecturer,
  type GuestLecturerAssignment,
} from '@/lib/rdp-lecturers-api'

export default function AdminGuestLecturersPage() {
  const [lecturers, setLecturers] = useState<AdminGuestLecturer[]>([])
  const [cohorts, setCohorts] = useState<AdminCohortModuleOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Form state
  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [cohortId, setCohortId] = useState<number | ''>('')
  const [selectedModules, setSelectedModules] = useState<number[]>([])
  const [canAssess, setCanAssess] = useState(false)
  const [canUploadDrafts, setCanUploadDrafts] = useState(true)
  const [expiresAt, setExpiresAt] = useState('')
  const [notes, setNotes] = useState('')
  const [sendInviteEmail, setSendInviteEmail] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [lastInvite, setLastInvite] = useState<{ email: string; url: string; emailSent: boolean } | null>(null)
  const [copiedInvite, setCopiedInvite] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await adminListGuestLecturers()
      setLecturers(res.lecturers)
      setCohorts(res.cohorts)
      if (res.cohorts.length > 0 && cohortId === '') {
        setCohortId(res.cohorts[0].id)
      }
    } catch (e) {
      setError(userErrorMessage(e, 'Could not load guest lecturers'))
    } finally {
      setLoading(false)
    }
  }, [cohortId])

  useEffect(() => {
    void load()
  }, [load])

  const selectedCohort = useMemo(
    () => cohorts.find((c) => c.id === cohortId) ?? null,
    [cohorts, cohortId],
  )

  function toggleModule(moduleId: number) {
    setSelectedModules((prev) =>
      prev.includes(moduleId) ? prev.filter((id) => id !== moduleId) : [...prev, moduleId],
    )
  }

  async function handleAssign(e: FormEvent) {
    e.preventDefault()
    if (!cohortId || selectedModules.length === 0) {
      toast.error('Select a cohort and at least one module to assign.')
      return
    }
    setSubmitting(true)
    try {
      const res = await adminAssignGuestLecturer({
        full_name: fullName.trim(),
        email: email.trim(),
        cohort_id: Number(cohortId),
        module_ids: selectedModules,
        can_assess: canAssess,
        can_upload_drafts: canUploadDrafts,
        access_expires_at: expiresAt ? new Date(`${expiresAt}T23:59:59Z`).toISOString() : null,
        notes: notes.trim() || null,
        send_invite_email: sendInviteEmail,
      })
      setLastInvite({ email: res.email, url: res.invite_url, emailSent: res.email_sent })
      toast.success(
        res.email_sent
          ? `Guest lecturer assigned and invite email sent to ${res.email}`
          : `Guest lecturer assigned. Copy the password-setup link below to share with ${res.email}.`,
      )
      setFullName('')
      setEmail('')
      setSelectedModules([])
      setNotes('')
      await load()
    } catch (err) {
      toast.error(userErrorMessage(err, 'Could not assign guest lecturer'))
    } finally {
      setSubmitting(false)
    }
  }

  async function togglePermission(
    assignment: GuestLecturerAssignment,
    field: 'can_assess' | 'can_upload_drafts' | 'is_active',
  ) {
    try {
      await adminUpdateLecturerAssignment(assignment.id, { [field]: !assignment[field] })
      toast.success('Guest lecturer permission updated')
      await load()
    } catch (err) {
      toast.error(userErrorMessage(err, 'Could not update permission'))
    }
  }

  async function removeAssignment(assignment: GuestLecturerAssignment) {
    if (!window.confirm(`Remove Module ${assignment.module_sequence}: ${assignment.module_title} from this lecturer?`)) {
      return
    }
    try {
      await adminDeleteLecturerAssignment(assignment.id)
      toast.success('Module assignment removed')
      await load()
    } catch (err) {
      toast.error(userErrorMessage(err, 'Could not remove assignment'))
    }
  }

  async function resendInvite(lecturer: AdminGuestLecturer) {
    try {
      const res = await adminResendLecturerInvite(lecturer.user_id)
      setLastInvite({ email: lecturer.email, url: res.invite_url, emailSent: res.email_sent })
      toast.success(
        res.email_sent
          ? `Fresh setup email sent to ${lecturer.email}`
          : 'Fresh setup link generated below (SMTP not configured).',
      )
    } catch (err) {
      toast.error(userErrorMessage(err, 'Could not resend invitation'))
    }
  }

  async function toggleAccountStatus(lecturer: AdminGuestLecturer) {
    try {
      await adminSetLecturerStatus(lecturer.user_id, !lecturer.is_active)
      toast.success(lecturer.is_active ? 'Guest lecturer account suspended' : 'Guest lecturer account reactivated')
      await load()
    } catch (err) {
      toast.error(userErrorMessage(err, 'Could not update account status'))
    }
  }

  async function copyInviteUrl(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedInvite(true)
      toast.success('Invite link copied to clipboard')
      window.setTimeout(() => setCopiedInvite(false), 2000)
    } catch {
      toast.error('Copy failed — select and copy the link manually.')
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Guest Lecturers &amp; Module Facilitators</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Assign visiting facilitators to specific modules only. Guest lecturers read assigned module materials inside
          the watermarked, copy-protected reader, can optionally upload draft slides for your review, and can optionally
          assess submissions for their assigned module(s).
        </p>
      </div>

      {lastInvite && (
        <Card className="border-emerald-500/40 bg-emerald-500/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-5">
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-semibold text-emerald-800 dark:text-emerald-200">
                Guest Lecturer Setup Link for {lastInvite.email}
              </p>
              <p className="text-xs text-muted-foreground">
                {lastInvite.emailSent
                  ? 'Invitation email sent via SMTP. You can also copy this link to share directly (e.g. on WhatsApp):'
                  : 'Copy and send this secure password-setup link to the guest lecturer:'}
              </p>
              <code className="block break-all rounded bg-background px-2 py-1 text-xs">{lastInvite.url}</code>
            </div>
            <Button size="sm" variant="outline" onClick={() => void copyInviteUrl(lastInvite.url)}>
              {copiedInvite ? <Check className="mr-1.5 h-4 w-4" /> : <Copy className="mr-1.5 h-4 w-4" />}
              {copiedInvite ? 'Copied' : 'Copy link'}
            </Button>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <UserPlus className="h-5 w-5 text-primary" />
            <span>Invite or Assign Guest Lecturer</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleAssign} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="gl-name">Full name</Label>
                <Input
                  id="gl-name"
                  placeholder="e.g. Dr. Adaora Okafor"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  required
                />
              </div>
              <div>
                <Label htmlFor="gl-email">Email address</Label>
                <Input
                  id="gl-email"
                  type="email"
                  placeholder="lecturer@university.edu"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="gl-cohort">Cohort</Label>
                <select
                  id="gl-cohort"
                  className="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  value={cohortId}
                  onChange={(e) => {
                    setCohortId(e.target.value ? Number(e.target.value) : '')
                    setSelectedModules([])
                  }}
                  required
                >
                  <option value="">Select cohort…</option>
                  {cohorts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label} ({c.status.replaceAll('_', ' ')})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="gl-expiry">Access expiry date (optional, recommended)</Label>
                <Input
                  id="gl-expiry"
                  type="date"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                />
              </div>
            </div>

            <div>
              <Label className="mb-2 block">Assigned module(s) — lecturer can ONLY access checked modules</Label>
              {selectedCohort && selectedCohort.modules.length > 0 ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  {selectedCohort.modules.map((m) => {
                    const checked = selectedModules.includes(m.id)
                    return (
                      <label
                        key={m.id}
                        className={`flex cursor-pointer items-start gap-2 rounded-md border p-3 text-sm transition-colors ${
                          checked ? 'border-primary bg-primary/5' : 'hover:bg-accent/50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={checked}
                          onChange={() => toggleModule(m.id)}
                        />
                        <span>
                          <strong className="block">Module {m.sequence_number}</strong>
                          <span className="text-xs text-muted-foreground">{m.title}</span>
                        </span>
                      </label>
                    )
                  })}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Select a cohort with curriculum modules.</p>
              )}
            </div>

            <div className="grid gap-3 rounded-lg border bg-muted/30 p-4 sm:grid-cols-3">
              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={canUploadDrafts}
                  onChange={(e) => setCanUploadDrafts(e.target.checked)}
                />
                <span>
                  <strong className="block">Allow draft slide uploads</strong>
                  <span className="text-xs text-muted-foreground">
                    Uploads are saved as unpublished drafts until Admin reviews &amp; publishes.
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={canAssess}
                  onChange={(e) => setCanAssess(e.target.checked)}
                />
                <span>
                  <strong className="block">Allow module assessment</strong>
                  <span className="text-xs text-muted-foreground">
                    Review submissions &amp; record rubric scores for assigned module(s) only.
                  </span>
                </span>
              </label>

              <label className="flex cursor-pointer items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={sendInviteEmail}
                  onChange={(e) => setSendInviteEmail(e.target.checked)}
                />
                <span>
                  <strong className="block">Send invitation email</strong>
                  <span className="text-xs text-muted-foreground">
                    Emails a secure password-setup link + Guest Lecturer Portal URL.
                  </span>
                </span>
              </label>
            </div>

            <div>
              <Label htmlFor="gl-notes">Internal notes (optional)</Label>
              <Textarea
                id="gl-notes"
                rows={2}
                placeholder="e.g. Facilitating Week 3 workshop on Systematic Reviews"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <Button type="submit" disabled={submitting}>
              {submitting ? 'Saving & sending invite…' : 'Assign Guest Lecturer'}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Assigned Guest Lecturers ({lecturers.length})</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {error && <p className="text-sm text-destructive">{error}</p>}
          {loading && <p className="text-sm text-muted-foreground">Loading guest lecturers…</p>}
          {!loading && lecturers.length === 0 && (
            <p className="text-sm text-muted-foreground">No guest lecturers have been assigned yet.</p>
          )}
          {lecturers.map((lecturer) => (
            <div key={lecturer.user_id} className="rounded-lg border p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold">{lecturer.full_name}</h3>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        lecturer.is_active
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'bg-destructive/10 text-destructive'
                      }`}
                    >
                      {lecturer.is_active ? 'Active' : 'Suspended'}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">{lecturer.email}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => void resendInvite(lecturer)}>
                    <Mail className="mr-1.5 h-3.5 w-3.5" />
                    Resend setup link
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void toggleAccountStatus(lecturer)}
                  >
                    {lecturer.is_active ? (
                      <>
                        <UserX className="mr-1.5 h-3.5 w-3.5" />
                        Suspend
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                        Reactivate
                      </>
                    )}
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                {lecturer.assignments.map((a) => (
                  <div
                    key={a.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/20 p-3 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-medium">
                        {a.cohort_label} · Module {a.module_sequence}: {a.module_title}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Status: {a.currently_valid ? 'Active access' : a.is_active ? 'Expired / Scheduled' : 'Paused'}
                        {a.access_expires_at ? ` · Expires ${a.access_expires_at.slice(0, 10)}` : ' · No expiry set'}
                      </p>
                      {a.notes && <p className="mt-1 text-xs text-muted-foreground">{a.notes}</p>}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant={a.can_upload_drafts ? 'default' : 'outline'}
                        onClick={() => void togglePermission(a, 'can_upload_drafts')}
                      >
                        Draft Uploads: {a.can_upload_drafts ? 'ON' : 'OFF'}
                      </Button>
                      <Button
                        size="sm"
                        variant={a.can_assess ? 'default' : 'outline'}
                        onClick={() => void togglePermission(a, 'can_assess')}
                      >
                        Assess Module: {a.can_assess ? 'ON' : 'OFF'}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void togglePermission(a, 'is_active')}
                      >
                        {a.is_active ? 'Pause' : 'Enable'}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-destructive hover:text-destructive"
                        onClick={() => void removeAssignment(a)}
                        title="Remove module assignment"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  )
}
