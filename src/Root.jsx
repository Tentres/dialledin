import React, { useEffect, useState } from 'react'
import { arrivedFromRecoveryLink } from './recovery.js'
import { supabase } from './supabase'
import Login from './Login.jsx'
import NewPassword from './NewPassword.jsx'
import App from './App.jsx'

export default function Root() {
  const [session, setSession] = useState(null)
  const [ready, setReady] = useState(false)
  // A recovery link signs the user straight in, so without this the tracker
  // would simply open and the whole point of the link — setting a new
  // password — would be skipped.
  const [recovering, setRecovering] = useState(arrivedFromRecoveryLink)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s)
      if (event === 'PASSWORD_RECOVERY') setRecovering(true)
      if (event === 'SIGNED_OUT') setRecovering(false)
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // Hold the first paint until the stored session is resolved, so a signed-in
  // reload never flashes the login screen.
  if (!ready) return <div style={{ minHeight: '100vh', background: 'var(--color-bg)' }} />
  if (!session) return <Login />
  if (recovering) return <NewPassword onDone={() => setRecovering(false)} />
  // Remount the tracker per session so a re-login starts from a clean load.
  return <App key={session.user.id} />
}
