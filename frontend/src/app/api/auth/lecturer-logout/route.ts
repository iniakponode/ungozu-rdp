import { NextRequest, NextResponse } from 'next/server'
import { rejectCrossSiteMutation } from '@/lib/server/request-security'

const COOKIE = 'rdp_lecturer_token'

export async function POST(request: NextRequest) {
  const originError = rejectCrossSiteMutation(request)
  if (originError) return originError
  const res = NextResponse.json({ ok: true })
  res.cookies.set(COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  })
  return res
}
