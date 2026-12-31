import { apiErrorFromResponse } from './api-errors'
import type { LearningResource } from './rdp-learning-resources-api'

const adminBase = '/api/rdp-admin/lecturers'
const lecturerBase = '/api/rdp-lecturer'

async function parseJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw await apiErrorFromResponse(response)
  return response.json() as Promise<T>
}

export type GuestLecturerAssignment = {
  id: number
  user_id: number
  cohort_id: number
  cohort_label: string
  cohort_slug: string
  programme_version_id: number | null
  module_id: number
  module_sequence: number
  module_title: string
  can_assess: boolean
  can_upload_drafts: boolean
  is_active: boolean
  currently_valid: boolean
  access_starts_at: string | null
  access_expires_at: string | null
  notes: string | null
  created_at: string | null
}

export type AdminGuestLecturer = {
  user_id: number
  full_name: string
  email: string
  role: string
  is_active: boolean
  assignments: GuestLecturerAssignment[]
}

export type AdminCohortModuleOption = {
  id: number
  label: string
  slug: string
  status: string
  programme_version_id: number
  modules: Array<{ id: number; sequence_number: number; title: string; status: string }>
}

export type AdminLecturersResponse = {
  lecturers: AdminGuestLecturer[]
  cohorts: AdminCohortModuleOption[]
}

export type AssignGuestLecturerPayload = {
  full_name: string
  email: string
  cohort_id: number
  module_ids: number[]
  can_assess: boolean
  can_upload_drafts: boolean
  access_starts_at?: string | null
  access_expires_at?: string | null
  notes?: string | null
  send_invite_email: boolean
}

export async function adminListGuestLecturers(): Promise<AdminLecturersResponse> {
  return parseJson<AdminLecturersResponse>(await fetch(adminBase, { cache: 'no-store' }))
}

export async function adminAssignGuestLecturer(payload: AssignGuestLecturerPayload) {
  return parseJson<{
    user_id: number
    full_name: string
    email: string
    invite_url: string
    email_sent: boolean
    assignments: GuestLecturerAssignment[]
  }>(
    await fetch(adminBase, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
}

export async function adminUpdateLecturerAssignment(
  assignmentId: number,
  payload: {
    can_assess?: boolean
    can_upload_drafts?: boolean
    is_active?: boolean
    access_expires_at?: string | null
    clear_expiry?: boolean
    notes?: string | null
  },
): Promise<GuestLecturerAssignment> {
  return parseJson<GuestLecturerAssignment>(
    await fetch(`${adminBase}/assignments/${assignmentId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  )
}

export async function adminDeleteLecturerAssignment(assignmentId: number): Promise<void> {
  const res = await fetch(`${adminBase}/assignments/${assignmentId}`, { method: 'DELETE' })
  if (!res.ok) throw await apiErrorFromResponse(res)
}

export async function adminResendLecturerInvite(userId: number) {
  return parseJson<{ invite_url: string; email_sent: boolean }>(
    await fetch(`${adminBase}/${userId}/resend-invite`, { method: 'POST' }),
  )
}

export async function adminSetLecturerStatus(userId: number, is_active: boolean) {
  return parseJson<{ user_id: number; is_active: boolean }>(
    await fetch(`${adminBase}/${userId}/status`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_active }),
    }),
  )
}

// ---------------------------------------------------------------------------
// Guest Lecturer Portal API
// ---------------------------------------------------------------------------

export type LecturerDashboardAssignment = GuestLecturerAssignment & {
  module_summary: string | null
  learning_outcomes: string | null
  completion_criteria: string | null
  curriculum_items: Array<{
    id: number
    module_id: number
    sequence_number: number
    item_type: string
    title: string
    description: string | null
    instructions: string | null
    estimated_minutes: number | null
    completion_required: boolean
  }>
  assessment_criteria: Array<{
    id: number
    code: string
    title: string
    description: string | null
    category: string
    max_score: number
    pass_score: number
    required: boolean
  }>
}

export type LecturerDashboard = {
  lecturer: { id: number; full_name: string; email: string }
  assignments: LecturerDashboardAssignment[]
  events: Array<{
    id: number
    cohort_id: number
    title: string
    event_type: string
    starts_at: string
    ends_at: string | null
    delivery_mode: string | null
    meeting_url: string | null
    description: string | null
  }>
}

export type LecturerModuleAssessments = {
  cohort_id: number
  cohort_label: string
  module_id: number
  module_title: string
  criteria: Array<{
    id: number
    code: string
    title: string
    description: string | null
    max_score: number
    pass_score: number
    required: boolean
  }>
  participants: Array<{
    enrollment_id: number
    participant_name: string
    completion_status: string
    submissions: Array<{
      item_id: number
      title: string
      item_type: string
      status: string
      evidence: string | null
      reviewed_feedback: string | null
      submitted_at: string | null
      reviewed_at: string | null
    }>
    rubric_evaluations: Array<{
      criterion_id: number
      code: string
      title: string
      max_score: number
      pass_score: number
      evaluation: {
        id: number
        score: number
        evidence: string
        feedback: string
        assessed_at: string
      } | null
    }>
  }>
}

export async function getLecturerDashboard(): Promise<LecturerDashboard> {
  return parseJson<LecturerDashboard>(await fetch(`${lecturerBase}/dashboard`, { cache: 'no-store' }))
}

export async function getLecturerResources(): Promise<LearningResource[]> {
  return parseJson<LearningResource[]>(await fetch(`${lecturerBase}/resources`, { cache: 'no-store' }))
}

export async function fetchLecturerResourceBytes(resourceId: number): Promise<ArrayBuffer> {
  const response = await fetch(`${lecturerBase}/resources/${resourceId}/download`, { cache: 'no-store' })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return response.arrayBuffer()
}

export async function uploadLecturerDraftResource(fields: {
  module_id: number
  title: string
  audience: 'participant' | 'staff'
  file: File
}): Promise<LearningResource> {
  const mime = /\.pdf$/i.test(fields.file.name)
    ? 'application/pdf'
    : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  const q = new URLSearchParams({
    module_id: String(fields.module_id),
    title: fields.title,
    audience: fields.audience,
    original_filename: fields.file.name,
  })
  return parseJson<LearningResource>(
    await fetch(`${lecturerBase}/resources/upload?${q}`, {
      method: 'POST',
      headers: { 'Content-Type': mime },
      body: fields.file,
    }),
  )
}

export async function getLecturerModuleAssessments(
  cohortId: number,
  moduleId: number,
): Promise<LecturerModuleAssessments> {
  return parseJson<LecturerModuleAssessments>(
    await fetch(`${lecturerBase}/assessments/${cohortId}/${moduleId}`, { cache: 'no-store' }),
  )
}

export async function reviewLecturerSubmission(
  cohortId: number,
  moduleId: number,
  enrollmentId: number,
  itemId: number,
  payload: { status: 'reviewed' | 'needs_work'; feedback: string },
) {
  return parseJson(
    await fetch(
      `${lecturerBase}/assessments/${cohortId}/${moduleId}/enrollments/${enrollmentId}/items/${itemId}/review`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
  )
}

export async function recordLecturerEvaluation(
  cohortId: number,
  moduleId: number,
  enrollmentId: number,
  payload: { criterion_id: number; score: number; evidence: string; feedback: string },
) {
  return parseJson(
    await fetch(
      `${lecturerBase}/assessments/${cohortId}/${moduleId}/enrollments/${enrollmentId}/evaluations`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
  )
}
