import React, { useState } from 'react'
import { supabase } from './supabase'
import Logo from './Logo.jsx'

const shell = {
  minHeight: '100vh',
  background: 'var(--color-bg)',
  color: 'var(--color-text)',
  fontFamily: 'var(--font-body)',
  display: 'grid',
  placeItems: 'center',
  padding: 'var(--space-4)',
}
const sub = { fontSize: 13, color: 'var(--color-neutral-400)', marginTop: -4 }
const linkBtn = {
  background: 'none',
  border: 0,
  padding: 0,
  font: 'inherit',
  fontSize: 13,
  color: 'var(--color-accent)',
  cursor: 'pointer',
  textDecoration: 'underline',
  textUnderlineOffset: 3,
  justifySelf: 'center',
}

export default function Login() {
  // 'in' = sign in, 'forgot' = ask for a reset link, 'sent' = we sent one.
  const [mode, setMode] = useState('in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function signIn(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    // on success the auth listener swaps this screen out, so only failure lands here
    if (error) {
      setError(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : error.message)
      setBusy(false)
    }
  }

  async function sendReset(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    // BASE_URL keeps this correct across the dev server and GitHub Pages,
    // where the app is served from a subpath. Whatever this resolves to has
    // to be on the redirect allow-list in Supabase's auth settings, or the
    // link in the email refuses to come back here.
    const redirectTo = window.location.origin + import.meta.env.BASE_URL
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo })
    if (error) {
      setError(/rate|seconds/i.test(error.message)
        ? 'A link was sent recently. Wait a minute before asking for another.'
        : error.message)
      setBusy(false)
      return
    }
    setBusy(false)
    setMode('sent')
  }

  function back() {
    setMode('in')
    setError('')
  }

  if (mode === 'sent') {
    return (
      <div style={shell}>
        <div className="dialog" style={{ width: 'min(380px, 100%)' }}>
          <div className="nav-brand" style={{ display: 'flex', alignItems: 'center', gap: 10, marginRight: 0 }}>
            <Logo size={20} />DialledIn
          </div>
          <div style={sub}>
            If an account exists for <strong>{email.trim()}</strong>, a reset link is on its way.
            It expires after an hour.
          </div>
          <div style={{ ...sub, marginTop: 0 }}>
            Nothing arrived? Check spam, and give it a minute — the mail is rate limited.
          </div>
          <button className="btn btn-secondary btn-block" type="button" onClick={back}>
            Back to sign in
          </button>
        </div>
      </div>
    )
  }

  const forgot = mode === 'forgot'

  return (
    <div style={shell}>
      <form className="dialog" style={{ width: 'min(380px, 100%)' }} onSubmit={forgot ? sendReset : signIn}>
        <div className="nav-brand" style={{ display: 'flex', alignItems: 'center', gap: 10, marginRight: 0 }}>
          <Logo size={20} />DialledIn
        </div>
        <div style={sub}>
          {forgot ? 'We will email you a link to set a new one.' : 'Sign in to your tracker.'}
        </div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" className="input" type="email" autoComplete="username" required
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        {!forgot && (
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" className="input" type="password" autoComplete="current-password" required
              value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        )}
        {!!error && <div style={{ fontSize: 13, color: 'var(--color-danger)' }}>{error}</div>}
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
          {busy && <i className="ph ph-circle-notch" style={{ fontSize: 15, animation: 'jat-spin 0.8s linear infinite' }} />}
          {forgot ? 'Email me a link' : 'Sign in'}
        </button>
        <button type="button" style={linkBtn} onClick={forgot ? back : () => { setMode('forgot'); setError('') }}>
          {forgot ? 'Back to sign in' : 'Forgot your password?'}
        </button>
      </form>
    </div>
  )
}
