import { NextRequest, NextResponse } from 'next/server'
import { rejectCrossSiteMutation } from '@/lib/server/request-security'

const BACKEND_URL = process.env.BACKEND_URL ?? 'http://127.0.0.1:8010'
const COOKIE = 'rdp_lecturer_token'
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024

async function handler(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const originError = rejectCrossSiteMutation(request)
  if (originError) return originError

  const token = request.cookies.get(COOKIE)?.value
  if (!token) return NextResponse.json({ detail: 'Not authenticated' }, { status: 401 })

  const { path } = await params
  const url = new URL(`/api/v1/rdp/lecturer/${path.join('/')}`, BACKEND_URL)
  request.nextUrl.searchParams.forEach((value, key) => url.searchParams.append(key, value))

  const headers = new Headers({ Authorization: `Bearer ${token}` })
  const contentType = request.headers.get('content-type')
  if (contentType) headers.set('Content-Type', contentType)

  const isUpload = request.method === 'POST' && path.length === 2 && path[0] === 'resources' && path[1] === 'upload'
  let body: BodyInit | null = null

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    if (isUpload) {
      const ct = (contentType ?? '').toLowerCase()
      const validType =
        !contentType ||
        ct.startsWith('application/pdf') ||
        ct.startsWith('application/vnd.openxmlformats-officedocument.wordprocessingml.document') ||
        ct.startsWith('application/octet-stream')
      if (!validType) {
        return NextResponse.json({ detail: 'Expected PDF or DOCX content type' }, { status: 415 })
      }
      const reader = request.body?.getReader()
      if (!reader) return NextResponse.json({ detail: 'Empty upload' }, { status: 400 })
      const chunks: Uint8Array[] = []
      let total = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          total += value.byteLength
          if (total > MAX_UPLOAD_BYTES) {
            return NextResponse.json({ detail: 'File exceeds 15 MiB' }, { status: 413 })
          }
          chunks.push(value)
        }
      }
      const merged = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        merged.set(chunk, offset)
        offset += chunk.byteLength
      }
      body = merged.buffer
    } else {
      body = (await request.text()) || null
    }
  }

  try {
    const r = await fetch(url.toString(), { method: request.method, headers, body })
    const outHeaders = new Headers()
    const ct = r.headers.get('content-type')
    if (ct) outHeaders.set('content-type', ct)
    const cd = r.headers.get('content-disposition')
    if (cd) outHeaders.set('content-disposition', cd)
    return new NextResponse(r.body, { status: r.status, headers: outHeaders })
  } catch {
    return NextResponse.json({ detail: 'Could not reach the backend server.' }, { status: 502 })
  }
}

export const GET = handler
export const POST = handler
export const PUT = handler
export const PATCH = handler
