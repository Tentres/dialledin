import React, { useState } from 'react'
import { supabase } from './supabase'

export default function Login() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function onSubmit(e) {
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

  return (
    <div style={{ minHeight: '100vh', background: 'var(--color-bg)', color: 'var(--color-text)', fontFamily: 'var(--font-body)', display: 'grid', placeItems: 'center', padding: 'var(--space-4)' }}>
      <form className="dialog" style={{ width: 'min(380px, 100%)' }} onSubmit={onSubmit}>
        <div className="nav-brand" style={{ display: 'flex', alignItems: 'center', gap: 10, marginRight: 0 }}>
          <i className="ph ph-target" style={{ color: 'var(--color-accent)', fontSize: 20 }} />Pursuit
        </div>
        <div style={{ fontSize: 13, color: 'var(--color-neutral-400)', marginTop: -4 }}>Sign in to your tracker.</div>
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" className="input" type="email" autoComplete="username" required
            value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" className="input" type="password" autoComplete="current-password" required
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {!!error && <div style={{ fontSize: 13, color: 'var(--color-accent-300)' }}>{error}</div>}
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
          {busy && <i className="ph ph-circle-notch" style={{ fontSize: 15, animation: 'jat-spin 0.8s linear infinite' }} />}
          Sign in
        </button>
      </form>
    </div>
  )
}
