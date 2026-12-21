import { NextRequest, NextResponse } from 'next/server'
import { rejectCrossSiteMutation } from '@/lib/server/request-security'

const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8010'
const maxUpload = 1024 * 1024

async function handler(request: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  const originError = rejectCrossSiteMutation(request)
  if (originError) return originError
  const token = request.cookies.get('admin_token')?.value
  if (!token) return NextResponse.json({ detail: 'Not authenticated' }, { status: 401 })

  const { action } = await params
  const upload = request.method === 'POST' && (action === 'preview' || action === 'confirm')
  if (!upload && !(request.method === 'GET' && action === 'template')) {
    return NextResponse.json({ detail: 'Not found' }, { status: 404 })
  }
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (upload && contentType !== 'application/zip') {
    return NextResponse.json({ detail: 'Upload a ZIP archive.' }, { status: 415 })
  }
  if (upload && Number(request.headers.get('content-length') ?? 0) > maxUpload) {
    return NextResponse.json({ detail: 'The ZIP exceeds the 1 MiB upload limit.' }, { status: 413 })
  }

  const url = new URL(`/api/v1/rdp/admin/builder/import/${action}`, backend)
  url.search = request.nextUrl.search
  const headers = new Headers({ Authorization: `Bearer ${token}` })
  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers, cache: 'no-store' }
  if (upload) {
    headers.set('Content-Type', 'application/zip')
    init.body = request.body
    init.duplex = 'half'
  }
  try {
    const response = await fetch(url, init)
    const outputHeaders = new Headers({ 'Cache-Control': 'private, no-store' })
    for (const name of ['content-type', 'content-disposition']) {
      const value = response.headers.get(name)
      if (value) outputHeaders.set(name, value)
    }
    return new NextResponse(response.body, { status: response.status, headers: outputHeaders })
  } catch {
    return NextResponse.json({ detail: 'Could not reach Programme Builder.' }, { status: 502 })
  }
}

export const GET = handler
export const POST = handler
