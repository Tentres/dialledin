import React, { useEffect, useState } from 'react'
import { supabase } from './supabase'
import Login from './Login.jsx'
import App from './App.jsx'

export default function Root() {
  const [session, setSession] = useState(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  // Hold the first paint until the stored session is resolved, so a signed-in
  // reload never flashes the login screen.
  if (!ready) return <div style={{ minHeight: '100vh', background: 'var(--color-bg)' }} />
  if (!session) return <Login />
  // Remount the tracker per session so a re-login starts from a clean load.
  return <App key={session.user.id} />
}
