import { APP_URL } from './config.js'
import { getSession, signIn, sendCode, signInWithCode, signOut, analyse, checkSponsor, findDuplicate, insertApplication, queueCvRequest } from './api.js'
import { scrapeJob } from './scrape.js'

const $ = (id) => document.getElementById(id)
const VIEWS = ['view-auth', 'view-busy', 'view-error', 'view-form', 'view-done']

function show(id) {
  for (const v of VIEWS) $(v).hidden = v !== id
}

function busy(msg) {
  $('busy-text').textContent = msg
  show('view-busy')
}

function fail(msg) {
  $('error-text').textContent = msg
  show('view-error')
}

function todayISO() {
  const d = new Date()
  // Local date, not UTC: at 00:30 GMT+1 toISOString() would file the
  // application under yesterday and quietly break the streak.
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}

// Pages that are not a real advert, or that Chrome keeps extensions out of.
function unreadable(url) {
  if (!url) return 'Chrome will not let an extension read this tab.'
  if (/^(chrome|edge|about|devtools|view-source):/i.test(url)) return 'Chrome will not let an extension read its own pages. Open the job advert first.'
  if (/^https:\/\/chromewebstore\.google\.com/i.test(url)) return 'Chrome will not let an extension read the Web Store. Open the job advert first.'
  if (/^file:/i.test(url)) return 'Local files are blocked unless you tick “Allow access to file URLs” on the extension’s details page.'
  return ''
}

// ---------- state held while the popup is open ----------
let page = null       // what the scraper found
let sponsor = null    // the jsonb written to applications.sponsor
let extracted = {}    // what the model returned

// ---------- extras rows ----------
function extraRow(label = '', value = '') {
  const wrap = document.createElement('div')
  wrap.className = 'extra'

  const l = document.createElement('input')
  l.type = 'text'; l.placeholder = 'Label'; l.value = label
  const v = document.createElement('input')
  v.type = 'text'; v.placeholder = 'Value'; v.value = value
  const x = document.createElement('button')
  x.type = 'button'; x.className = 'x'; x.textContent = '×'
  x.title = 'Remove this field'
  x.addEventListener('click', () => { wrap.remove(); countExtras() })

  wrap.append(l, v, x)
  return wrap
}

function countExtras() {
  const n = $('extras').children.length
  $('extras-count').textContent = n ? `· ${n}` : ''
}

function readExtras() {
  return [...$('extras').children]
    .map(r => ({ label: r.children[0].value.trim(), value: r.children[1].value.trim() }))
    .filter(e => e.label && e.value)
}

function setExtras(list) {
  $('extras').replaceChildren(...list.map(e => extraRow(e.label, e.value)))
  countExtras()
}

// ---------- the pipeline ----------
async function readPage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const blocked = unreadable(tab?.url)
  if (blocked) throw new Error(blocked)

  // allFrames because employers routinely embed Greenhouse/Lever/Workable in
  // an iframe; the advert is then in a child frame, not the top one.
  let frames
  try {
    frames = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: scrapeJob,
    })
  } catch {
    // allFrames can fail outright on some pages; the top frame alone is
    // better than nothing.
    frames = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: scrapeJob })
  }

  const results = frames.map(f => f.result).filter(Boolean)
  if (!results.length) throw new Error('Could not read this page.')

  const top = results.find(r => r.isTop) || results[0]
  // Richest frame wins for the advert text; the top frame still owns the URL,
  // because an iframe's own src is not the page the user applied through.
  const richest = results.reduce((a, b) => (b.text.length > a.text.length ? b : a))
  const withPosting = results.find(r => r.posting) || null

  return {
    url: top.url,
    title: top.title || richest.title,
    posting: withPosting?.posting || null,
    postingCount: Math.max(...results.map(r => r.postingCount || 0)),
    ogTitle: top.ogTitle || richest.ogTitle,
    ogDescription: top.ogDescription || richest.ogDescription,
    text: richest.text,
  }
}

// What the model is given. Structured data goes in as labelled fact so it is
// not left to infer from prose what the page already stated outright.
function promptFor(p) {
  const head = [`Job advert page: ${p.url}`, `Page title: ${p.title}`]
  if (p.posting) {
    const f = p.posting
    head.push(
      '',
      'The page publishes this structured JobPosting data, which is authoritative:',
      f.role && `- Title: ${f.role}`,
      f.company && `- Employer: ${f.company}`,
      f.salary && `- Salary: ${f.salary}`,
      f.location && `- Location: ${f.location}`,
      f.employmentType && `- Employment type: ${f.employmentType}`,
      f.datePosted && `- Posted: ${f.datePosted}`,
      f.deadline && `- Closes: ${f.deadline}`,
    )
  } else {
    // No structured data. The social-sharing tags are the next most reliable
    // thing on the page — on Greenhouse, for instance, og:title is the exact
    // role and og:description the locations.
    if (p.ogTitle) head.push('', `Advert headline: ${p.ogTitle}`)
    if (p.ogDescription) head.push(`Page description: ${p.ogDescription}`)
  }
  head.push('', '--- advert text ---', '', p.text)
  return head.filter(Boolean).join('\n')
}

function fillForm(j, p) {
  $('listwarn').hidden = true
  $('f-role').value = j.role || p.posting?.role || ''
  $('f-company').value = j.company || p.posting?.company || ''
  $('f-date').value = todayISO()
  $('f-status').value = 'Applied'
  $('f-salary').value = j.salary || p.posting?.salary || ''
  $('f-deadline').value = /^\d{4}-\d{2}-\d{2}$/.test(j.deadline || '') ? j.deadline : (p.posting?.deadline || '')
  // One column in the table, so a name and an address are joined — same rule
  // the web app's form uses.
  $('f-contact').value = [j.contact_name, j.contact_email].filter(Boolean).join(' — ')
  $('f-notes').value = j.notes || ''
  // The page you are standing on is a better link than one the model read out
  // of the body text.
  $('f-link').value = p.url || j.link || ''

  // applications has no location column, so it rides in extras, where the web
  // app will show and let you edit it like any other extra field.
  const location = j.location || p.posting?.location || ''
  const extras = Array.isArray(j.extras) ? j.extras.filter(e => e?.label && e?.value) : []
  if (location && !extras.some(e => /^location$/i.test(e.label))) {
    extras.unshift({ label: 'Location', value: location })
  }
  setExtras(extras)

  if (j.summary || j.sponsorship_mention) {
    $('summary-wrap').hidden = false
    $('f-summary').textContent = j.summary || ''
    $('f-sponsor-quote').hidden = !j.sponsorship_mention
    $('f-sponsor-quote').textContent = j.sponsorship_mention || ''
  } else {
    $('summary-wrap').hidden = true
  }
}

// Runs after the form is already on screen — neither result is worth making
// the user wait for.
async function enrich(company, role, link) {
  $('dupe').hidden = true
  $('sponsor').hidden = true
  sponsor = null

  checkSponsor(company).then(r => {
    if (!r.checked) return
    sponsor = r.picked
      ? { licensed: true, name: r.picked.name, town: r.picked.town, routes: r.picked.routes }
      : { licensed: false }
    const el = $('sponsor')
    el.hidden = false
    el.innerHTML = ''
    const tag = document.createElement('span')
    tag.className = 'tag ' + (r.picked ? 'yes' : 'no')
    tag.textContent = r.picked ? 'Licensed sponsor' : 'Not on the register'
    const note = document.createElement('span')
    note.textContent = r.picked ? `${r.picked.name} — ${r.picked.routes}` : 'No close match — this employer likely cannot sponsor.'
    el.append(tag, note)
  }).catch(() => {})

  findDuplicate({ company, role, link }).then(hit => {
    if (!hit) return
    $('dupe').hidden = false
    $('dupe').textContent = `You already logged ${hit.role} at ${hit.company} on ${hit.date_applied} — currently ${hit.status}. Saving will add a second entry.`
  }).catch(() => {})
}

async function run() {
  try {
    busy('Reading this page…')
    page = await readPage()

    if ((page.text || '').trim().length < 200 && !page.posting) {
      throw new Error('There is not enough text on this page to read as a job advert. Open the advert itself, then try again.')
    }

    busy('Pulling out the details…')
    extracted = await analyse(promptFor(page))

    fillForm(extracted, page)
    $('listwarn').hidden = page.postingCount <= 1
    show('view-form')
    enrich($('f-company').value, $('f-role').value, $('f-link').value)
  } catch (e) {
    fail(e.message || String(e))
  }
}

// ---------- copy for an AI tool ----------
// Built from the form rather than from the raw page, so your corrections are
// in what gets pasted. Key facts first, then the advert in full: that order
// means a truncated paste still carries the important part.
function buildBrief() {
  const role = $('f-role').value.trim()
  const company = $('f-company').value.trim()
  const out = [[role, company].filter(Boolean).join(' — ') || 'Job advert']

  for (const [label, value] of [
    ['Salary', $('f-salary').value.trim()],
    ['Closing date', $('f-deadline').value],
    ['Contact', $('f-contact').value.trim()],
    ['Link', $('f-link').value.trim()],
  ]) if (value) out.push(`${label}: ${value}`)

  // Location lives here, along with anything else the advert turned up.
  for (const e of readExtras()) out.push(`${e.label}: ${e.value}`)

  const notes = $('f-notes').value.trim()
  if (notes) out.push('', `My notes: ${notes}`)
  if (extracted.summary) out.push('', `In short: ${extracted.summary}`)
  if (extracted.sponsorship_mention) out.push('', `Right to work: ${extracted.sponsorship_mention}`)

  const body = (page?.text || '').trim()
  if (body) out.push('', '--- Full job description ---', '', body)

  return out.join('\n')
}

async function toClipboard(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // The async clipboard API needs a user gesture, which a click gives us,
    // but fall back rather than silently copying nothing.
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;top:-9999px;opacity:0'
    document.body.append(ta)
    ta.select()
    let ok = false
    try { ok = document.execCommand('copy') } catch { ok = false }
    ta.remove()
    return ok
  }
}

function wireCopy(id) {
  const btn = $(id)
  if (!btn) return
  btn.addEventListener('click', async () => {
    const label = btn.textContent
    const ok = await toClipboard(buildBrief())
    btn.textContent = ok ? 'Copied ✓' : 'Could not copy'
    btn.disabled = true
    setTimeout(() => { btn.textContent = label; btn.disabled = false }, 1600)
  })
}

// ---------- push to Claude ----------
// Writes a row to cv_requests. A watcher on the Mac picks it up within 30
// seconds, runs the job-applicant skill, and notifies when the .docx is ready.
//
// On success the button stays disabled rather than resetting: a second press
// would queue a second run of the same advert, which costs a second lot of
// tokens for a document you already have. Reopening the popup clears it.
function wirePush(id) {
  const btn = $(id)
  if (!btn) return
  btn.addEventListener('click', async () => {
    const label = btn.textContent
    btn.disabled = true
    btn.textContent = 'Queueing…'
    $('push-error').hidden = true

    try {
      await queueCvRequest({
        application_id: savedId,
        role: $('f-role').value.trim(),
        company: $('f-company').value.trim(),
        link: $('f-link').value.trim() || null,
        // The brief, not the raw page: your corrections to the form are in it.
        description: buildBrief(),
      })
      btn.textContent = 'Claude is on it ✓'
    } catch (e) {
      $('push-error').textContent = e.message || 'Could not queue that.'
      $('push-error').hidden = false
      btn.textContent = label
      btn.disabled = false
    }
  })
}

// ---------- saving ----------
// The id of the application just logged, so a CV request can point at it.
// Null until something is saved, which is fine: the queue row carries the role
// and company anyway, so an unlinked request still makes sense on its own.
let savedId = null

async function save(ev) {
  ev.preventDefault()
  const role = $('f-role').value.trim()
  const company = $('f-company').value.trim()
  if (!role || !company) return

  $('save').disabled = true
  $('save').textContent = 'Saving…'
  $('save-error').hidden = true

  try {
    const saved = await insertApplication({
      role,
      company,
      link: $('f-link').value.trim(),
      salary: $('f-salary').value.trim(),
      date_applied: $('f-date').value || todayISO(),
      deadline: $('f-deadline').value || null,
      cv_version: '',
      contact: $('f-contact').value.trim(),
      notes: $('f-notes').value.trim(),
      status: $('f-status').value,
      ai_summary: extracted.summary || '',
      ai_sponsor_mention: extracted.sponsorship_mention || '',
      sponsor,
      extras: readExtras(),
      // A job logged the moment you apply is today's effort, so it counts
      // toward the daily quota and the streak. 'imported' is reserved for
      // history reconstructed after the fact.
      source: 'logged',
    })
    // Kept so a queued CV request links back to the application it is for.
    savedId = saved?.id ?? null
    $('push-claude').disabled = false
    $('push-claude').textContent = 'Push to Claude'
    $('push-error').hidden = true
    $('done-text').textContent = `${role} at ${company} is in your tracker.`
    show('view-done')
  } catch (e) {
    $('save-error').textContent = e.message || 'Could not save.'
    $('save-error').hidden = false
  } finally {
    $('save').disabled = false
    $('save').textContent = 'Add to DialledIn'
  }
}

// ---------- wiring ----------
// Sign-in has three states. 'code' asks for an email address, 'entry' asks
// for the code that was emailed to it, 'password' is the fallback for when
// the code does not arrive — which it will not unless Supabase's Magic Link
// template includes {{ .Token }}, so the fallback is not decoration.
let authMode = 'code'

function renderAuth() {
  const entry = authMode === 'entry'
  const pass = authMode === 'password'

  $('auth-lede').textContent = entry
    ? 'Check your email and type the code.'
    : pass ? 'Sign in with your password.' : 'Sign in to your tracker.'

  $('auth-email').parentElement.hidden = entry
  $('auth-code-field').hidden = !entry
  $('auth-password-field').hidden = !pass
  $('auth-password').required = pass
  $('auth-code').required = entry

  $('auth-submit').textContent = entry ? 'Sign in' : pass ? 'Sign in' : 'Email me a code'
  $('auth-toggle').hidden = entry
  $('auth-toggle').textContent = pass ? 'Email me a code instead' : 'Use my password instead'
  $('auth-restart').hidden = !entry
  $('auth-error').hidden = true
  $('auth-note').hidden = !entry
  if (entry) $('auth-note').textContent = 'The code is single use and expires shortly.'
  ;(entry ? $('auth-code') : $('auth-email')).focus()
}

function authFail(message) {
  $('auth-error').textContent = message
  $('auth-error').hidden = false
}

$('auth-form').addEventListener('submit', async (ev) => {
  ev.preventDefault()
  const btn = $('auth-submit')
  const label = btn.textContent
  btn.disabled = true
  btn.textContent = 'Working…'
  $('auth-error').hidden = true
  const email = $('auth-email').value.trim()
  try {
    if (authMode === 'code') {
      await sendCode(email)
      authMode = 'entry'
      renderAuth()
      return
    }
    if (authMode === 'entry') await signInWithCode(email, $('auth-code').value)
    else await signIn(email, $('auth-password').value)
    $('auth-password').value = ''
    $('auth-code').value = ''
    $('signout').hidden = false
    run()
  } catch (e) {
    authFail(e.message)
  } finally {
    btn.disabled = false
    if (btn.textContent === 'Working…') btn.textContent = label
  }
})

$('auth-toggle').addEventListener('click', () => {
  authMode = authMode === 'password' ? 'code' : 'password'
  renderAuth()
})

$('auth-restart').addEventListener('click', () => {
  $('auth-code').value = ''
  authMode = 'code'
  renderAuth()
})

$('signout').addEventListener('click', async () => {
  await signOut()
  $('signout').hidden = true
  authMode = 'code'
  renderAuth()
  show('view-auth')
})

$('job-form').addEventListener('submit', save)
$('retry').addEventListener('click', run)

// Escape hatch: the page was unreadable, but you still want the entry.
$('manual').addEventListener('click', async () => {
  extracted = {}
  if (!page) {
    // readPage threw before it got anywhere, so fall back to what the tab
    // itself can tell us without being read.
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    page = { url: tab?.url || '', title: tab?.title || '', posting: null, text: '' }
  }
  fillForm({}, page)
  show('view-form')
})

$('add-extra').addEventListener('click', () => {
  $('extras').append(extraRow())
  countExtras()
})

$('again').addEventListener('click', run)
$('open-app').href = APP_URL
wireCopy('copy-jd')
wireCopy('copy-jd-done')
wirePush('push-claude')

// Re-check the sponsor register and for duplicates if the company is corrected.
let debounce
$('f-company').addEventListener('input', () => {
  clearTimeout(debounce)
  debounce = setTimeout(() => enrich($('f-company').value.trim(), $('f-role').value.trim(), $('f-link').value.trim()), 500)
})

// ---------- boot ----------
getSession().then(session => {
  if (!session) { renderAuth(); show('view-auth'); return }
  $('signout').hidden = false
  run()
})
