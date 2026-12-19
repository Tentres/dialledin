// Everything that leaves the extension goes through here.
//
// Deliberately no @supabase/supabase-js: the popup is plain unbundled ES
// modules so it can be loaded unpacked with no build step, and the three
// things it needs — sign in, read/write a table, call one Edge Function —
// are a handful of fetches. Pulling in a bundler to save them is not a
// trade worth making.
//
// CORS: Chrome exempts fetches made from extension pages to hosts listed in
// the manifest's host_permissions, so no preflight is involved and the
// function's browser allow-list is not consulted for this caller.
import { SUPABASE_URL, SUPABASE_KEY, OWNER_ID } from './config.js'

const AUTH = SUPABASE_URL + '/auth/v1'
const REST = SUPABASE_URL + '/rest/v1'
const FUNCTIONS = SUPABASE_URL + '/functions/v1'

const STORE_KEY = 'dialledin_session'

// ---------- session storage ----------
// chrome.storage.local, same trust boundary as the web app's localStorage:
// anything running inside the extension can read it, nothing outside can.

export async function getSession() {
  const got = await chrome.storage.local.get(STORE_KEY)
  return got[STORE_KEY] || null
}

async function putSession(s) {
  await chrome.storage.local.set({ [STORE_KEY]: s })
}

export async function signOut() {
  await chrome.storage.local.remove(STORE_KEY)
}

function storable(tok) {
  return {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token,
    // expires_in is seconds from now; store the absolute moment instead so a
    // popup opened days later can tell at a glance that it must refresh.
    expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000,
    email: tok.user?.email || '',
    user_id: tok.user?.id || '',
  }
}

// ---------- auth ----------

function authFetch(path, payload) {
  return fetch(AUTH + path, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

// Both sign-in routes end the same way: check the token really belongs to the
// owner, then store it. The ownership check is a courtesy, not a security
// boundary — RLS is what actually stops one account reading another's rows —
// but it turns "every request mysteriously returns nothing" into one clear
// message at the point the mistake was made.
async function finish(res, fallbackMessage, rewrite) {
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = body.error_description || body.msg || body.message || fallbackMessage
    throw new Error(rewrite(msg) || msg)
  }
  if (body.user?.id !== OWNER_ID) {
    throw new Error('That account is not the owner of this tracker.')
  }
  const session = storable(body)
  await putSession(session)
  return session
}

// Ask for a six-digit code by email. create_user: false matters — without it
// a typo in the address would silently create an account instead of saying
// the address is wrong.
//
// Whether the email actually contains a code depends on the Magic Link
// template in Supabase including {{ .Token }}. A template that only has the
// link will send a link, and there will be no code to type.
export async function sendCode(email) {
  const res = await authFetch('/otp', { email, create_user: false })
  if (res.ok) return true
  const body = await res.json().catch(() => ({}))
  const msg = body.error_description || body.msg || body.message || 'Could not send a code'
  if (/rate|seconds|too many/i.test(msg)) {
    throw new Error('A code was sent recently. Wait a minute, then try again.')
  }
  if (/signups not allowed|not found|invalid/i.test(msg)) {
    throw new Error('No account for that email address.')
  }
  throw new Error(msg)
}

// type: 'email' is the one-time-code grant. The code is single use and short
// lived; Supabase decides how short, not us.
export async function signInWithCode(email, token) {
  const res = await authFetch('/verify', { email, token: token.trim(), type: 'email' })
  return finish(res, 'Could not check that code', (msg) =>
    /expired|invalid/i.test(msg) ? 'That code is wrong or has expired. Ask for a new one.' : '')
}

export async function signIn(email, password) {
  const res = await authFetch('/token?grant_type=password', { email, password })
  return finish(res, 'Sign-in failed', (msg) =>
    /invalid login/i.test(msg) ? 'Wrong email or password.' : '')
}

async function refresh(session) {
  const res = await fetch(AUTH + '/token?grant_type=refresh_token', {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: session.refresh_token }),
  })
  if (!res.ok) {
    // The refresh token is spent or revoked; nothing to do but sign in again.
    await signOut()
    throw new Error('Session expired — sign in again.')
  }
  const next = storable(await res.json())
  await putSession(next)
  return next
}

// Returns a session with a token good for at least another minute.
async function fresh() {
  const session = await getSession()
  if (!session) throw new Error('Not signed in')
  if (Date.now() > session.expires_at - 60_000) return refresh(session)
  return session
}

// One retry on 401: the token can expire between the check above and the
// server reading it, and a clock a little out of step should not surface to
// the user as a failure.
async function authed(url, init = {}, retried = false) {
  const session = await fresh()
  const res = await fetch(url, {
    ...init,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + session.access_token,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  })
  if (res.status === 401 && !retried) {
    await refresh(session)
    return authed(url, init, true)
  }
  return res
}

// ---------- the three calls the popup makes ----------

// Hands the page's text to the same Edge Function the web app's paste box
// uses, so a job logged from the toolbar is extracted by exactly the same
// brain — including the dynamic `extras` fields — as one logged by hand.
export async function analyse(text) {
  const res = await authed(FUNCTIONS + '/analyse-jd', {
    method: 'POST',
    body: JSON.stringify({ text }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.error) throw new Error(body.error || `Analysis failed (${res.status})`)
  return body
}

// Mirrors App.jsx's normName so the extension and the app agree on what
// counts as the same employer.
export function normName(s) {
  return (s || '').toLowerCase().replace(/&/g, 'and')
    .replace(/\b(ltd|limited|plc|llp|llc|uk|group|holdings|the|inc|co)\b/g, '')
    .replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()
}

export async function checkSponsor(company) {
  const q = normName(company)
  if (!q) return { checked: false, matches: [], picked: null }
  const res = await authed(REST + '/rpc/search_sponsors', {
    method: 'POST',
    body: JSON.stringify({ q }),
  })
  if (!res.ok) return { checked: false, matches: [], picked: null }
  const data = await res.json()
  const matches = (Array.isArray(data) ? data : []).map(m => ({ name: m.name, town: m.town, routes: m.routes }))

  // No match is only meaningful if the register has actually been uploaded.
  // Against an empty table every employer would come back "not licensed",
  // which is not a missing answer but a wrong one — and it would be written
  // onto the row. The web app guards this with its sponsorTotal count; the
  // equivalent here costs one request, and only on a miss.
  if (!matches.length) {
    const probe = await authed(`${REST}/sponsors?select=id&limit=1`)
    const rows = probe.ok ? await probe.json().catch(() => []) : []
    if (!rows.length) return { checked: false, matches: [], picked: null }
  }

  const exact = matches.length && normName(matches[0].name) === q ? matches[0] : null
  return { checked: true, matches, picked: exact }
}

// Catches the case where the same advert is logged twice — a tab reopened, or
// a role applied for from two job boards.
//
// Two plain queries rather than one `or=(...)`: inside an or-group PostgREST
// needs values containing commas, dots or brackets to be quoted and escaped,
// and a job URL is made of exactly those characters. A single filter per
// request has no such rule, so URLSearchParams can encode it and be right.
async function firstMatch(params) {
  const q = new URLSearchParams({ select: 'id,role,company,date_applied,status', limit: '1', ...params })
  const res = await authed(`${REST}/applications?${q}`)
  if (!res.ok) return null
  const rows = await res.json().catch(() => [])
  return rows[0] || null
}

export async function findDuplicate({ company, role, link }) {
  if (link) {
    const hit = await firstMatch({ link: 'eq.' + link })
    if (hit) return hit
  }
  if (company && role) {
    // ilike with no wildcards is just a case-insensitive exact match.
    return firstMatch({ company: 'ilike.' + company, role: 'ilike.' + role })
  }
  return null
}

export async function insertApplication(row) {
  const res = await authed(REST + '/applications', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify(row),
  })
  if (!res.ok) {
    const detail = await res.text()
    throw new Error(detail.slice(0, 200) || `Save failed (${res.status})`)
  }
  const rows = await res.json()
  return rows[0]
}

// Puts a CV request on the queue that the local watcher drains. The watcher
// runs Claude Code with the job-applicant skill, drops a .docx into the vault,
// and fires a Mac notification. Nothing happens here if that watcher is not
// running: the row simply waits, which is the behaviour we want.
export async function queueCvRequest(row) {
  const res = await authed(REST + '/cv_requests', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    // Only one target is implemented, but the column exists so a second one
    // later is a value rather than a migration.
    body: JSON.stringify({ ...row, target: 'claude-code' }),
  })
  if (!res.ok) {
    const detail = await res.text()
    throw new Error(detail.slice(0, 200) || `Could not queue that (${res.status})`)
  }
  const rows = await res.json()
  return rows[0]
}
