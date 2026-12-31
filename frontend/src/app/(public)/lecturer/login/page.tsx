'use client'

import { FormEvent, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { requestRdpPasswordReset } from '@/lib/rdp-api'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PasswordInput } from '@/components/ui/password-input'
import { RDPSectionHeading } from '@/components/rdp/rdp-ui'

export default function LecturerLoginPage() {
  const router = useRouter()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [resetMsg, setResetMsg] = useState('')

  async function handleLogin(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/auth/lecturer-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const b = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(b.error ?? 'Login failed')
      router.push('/lecturer')
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed')
    } finally {
      setBusy(false)
    }
  }

  async function handleReset() {
    if (!email) {
      setResetMsg('Enter your email first.')
      return
    }
    try {
      const r = await requestRdpPasswordReset(email)
      setResetMsg(r.message)
    } catch (err) {
      setResetMsg(err instanceof Error ? err.message : 'Could not request reset')
    }
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-14 sm:px-6">
      <RDPSectionHeading
        eyebrow="Guest Lecturer & Facilitator Portal"
        title="Guest Lecturer Sign In"
        text="Access materials, upload draft slides, and review module assessments for your assigned Ungozu R & D module(s)."
      />
      <Card className="mt-8">
        <CardHeader>
          <CardTitle className="text-lg">Facilitator credentials</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <Label htmlFor="lecturer-email">Email</Label>
              <Input
                id="lecturer-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div>
              <Label htmlFor="lecturer-password">Password</Label>
              <PasswordInput
                id="lecturer-password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button className="w-full" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in to Lecturer Portal'}
            </Button>
          </form>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <button type="button" onClick={() => void handleReset()} className="underline hover:text-foreground">
              Need a password reset link?
            </button>
            <Link href="/login" className="underline hover:text-foreground">
              Participant login →
            </Link>
          </div>
          {resetMsg && <p className="mt-2 text-xs text-muted-foreground">{resetMsg}</p>}
        </CardContent>
      </Card>
    </div>
  )
}
