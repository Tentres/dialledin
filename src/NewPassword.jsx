import React, { useState } from 'react'
import { supabase } from './supabase'
import Logo from './Logo.jsx'

// Shown after a recovery link is followed. At this point Supabase has already
// exchanged the link for a real session — the account is open. That is why
// there is a way out that is not "set a password": someone who clicked the
// link by mistake, or changed their mind, should be able to leave without
// being forced to pick a new one.
export default function NewPassword({ onDone }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function onSubmit(e) {
    e.preventDefault()
    if (password.length < 8) {
      setError('Use at least 8 characters.')
      return
    }
    if (password !== confirm) {
      setError('Those two do not match.')
      return
    }
    setBusy(true)
    setError('')
    const { error } = await supabase.auth.updateUser({ password })
    if (error) {
      // The recovery session is short-lived; a link opened hours later lands
      // here, and "it expired, ask for another" is more use than the raw text.
      setError(/session|jwt|expired/i.test(error.message)
        ? 'That link has expired. Ask for a new one from the sign-in page.'
        : error.message)
      setBusy(false)
      return
    }
    onDone()
  }

  async function cancel() {
    await supabase.auth.signOut()
    onDone()
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--color-bg)', color: 'var(--color-text)', fontFamily: 'var(--font-body)', display: 'grid', placeItems: 'center', padding: 'var(--space-4)' }}>
      <form className="dialog" style={{ width: 'min(380px, 100%)' }} onSubmit={onSubmit}>
        <div className="nav-brand" style={{ display: 'flex', alignItems: 'center', gap: 10, marginRight: 0 }}>
          <Logo size={20} />DialledIn
        </div>
        <div style={{ fontSize: 13, color: 'var(--color-neutral-400)', marginTop: -4 }}>
          Choose a new password.
        </div>
        <div className="field">
          <label htmlFor="new-password">New password</label>
          <input id="new-password" className="input" type="password" autoComplete="new-password" required
            value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="confirm-password">Confirm it</label>
          <input id="confirm-password" className="input" type="password" autoComplete="new-password" required
            value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </div>
        {!!error && <div style={{ fontSize: 13, color: 'var(--color-danger)' }}>{error}</div>}
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
          {busy && <i className="ph ph-circle-notch" style={{ fontSize: 15, animation: 'jat-spin 0.8s linear infinite' }} />}
          Save password
        </button>
        <button className="btn btn-secondary btn-block" type="button" onClick={cancel} disabled={busy}>
          Cancel and sign out
        </button>
      </form>
    </div>
  )
}
