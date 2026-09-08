import React from 'react'
import { supabase } from './supabase'
import DeleteButton from './DeleteButton.jsx'
import GooeyNav from './GooeyNav.jsx'
import { getTheme, setTheme } from './theme.js'

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const STATUS_CLASSES = { Applied: 'tag tag-neutral', Interview: 'tag tag-accent', Offer: 'tag tag-outline', Rejected: 'tag tag-neutral' }
const STATUSES = ['Applied', 'Interview', 'Offer', 'Rejected']

// Drop half-typed rows on the way to the database — a label with no value (or
// the reverse) is a row the user started and abandoned, not data.
function cleanExtras(extras) {
  return (Array.isArray(extras) ? extras : [])
    .map(e => ({ label: String(e?.label ?? '').trim(), value: String(e?.value ?? '').trim() }))
    .filter(e => e.label && e.value)
}

// The AI fills gaps; it never overwrites something already typed.
function fill(existing, incoming) {
  return String(existing ?? '').trim() ? existing : (incoming ?? '')
}

// Claude reads PDFs and images directly, so these need no conversion — the
// bytes go up as-is and the model does its own page rendering.
const DIRECT_MEDIA = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif']
const DOCX_MEDIA = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(new Error('Could not read that file'))
    reader.readAsDataURL(file)
  })
}

// Word isn't a format the model accepts, so it's flattened to text here.
// mammoth is loaded on demand — it is ~200 kB and most uploads are PDFs.
async function docxToText(file) {
  const mammoth = await import('mammoth/mammoth.browser.js')
  const { value } = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() })
  return value
}

export default class App extends React.Component {
  state = {
    view: 'dash', apps: [], settings: { quota: null, nudges: '10:00, 13:30, 17:00' },
    filter: 'All', search: '', theme: getTheme(),
    calYear: new Date().getFullYear(), calMonth: new Date().getMonth(), calSelected: null,
    showAdd: false, showSettings: false, editingId: null,
    form: {}, analysing: false, analyseStatus: '', attachment: null,
    statusScan: null, statusPicks: {}, newPicks: {}, applyingStatus: false,
    sponsorTotal: 0, cloud: 'connecting', csvStatus: '', csvBusy: false,
    sponsorCandidates: [], sponsorChecked: false, sponsorPicked: null,
    notifPerm: (typeof Notification !== 'undefined') ? Notification.permission : 'unsupported',
  }

  componentDidMount() {
    try {
      const saved = JSON.parse(localStorage.getItem('jat_v1') || 'null')
      if (saved) this.setState({ apps: saved.apps || [], settings: { ...this.state.settings, ...saved.settings } })
    } catch { /* corrupt cache — ignore */ }
    this.loadCloud()
    this.timer = setInterval(() => this.checkNudges(), 30000)
    this.checkNudges()
  }

  componentWillUnmount() { clearInterval(this.timer) }

  persist(next, cb) {
    this.setState(next, () => {
      localStorage.setItem('jat_v1', JSON.stringify({ apps: this.state.apps, settings: this.state.settings }))
      if (cb) cb()
    })
  }

  // ---------- helpers ----------
  quota() { return Math.max(1, parseInt(this.state.settings.quota ?? 6, 10) || 6) }
  todayISO() { return this.isoOf(new Date()) }
  isoOf(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') }
  // Quota and streak measure work done through the tracker on the day. An
  // application reconstructed from an old email is history, not today's effort,
  // so importing a backlog must never inflate the ring or manufacture a streak.
  countOn(iso) {
    return this.state.apps.filter(a => a.dateApplied === iso && a.source !== 'imported').length
  }
  fmtDate(iso) { if (!iso) return '—'; const [y, m, d] = iso.split('-'); return d + ' ' + MONTHS_SHORT[+m - 1] + ' ' + String(y).slice(2) }

  // ---------- Supabase cloud sync ----------
  fromRow(r) {
    return {
      id: r.id, role: r.role, company: r.company, link: r.link || '', salary: r.salary || '',
      dateApplied: r.date_applied, deadline: r.deadline || '', cvVersion: r.cv_version || '', contact: r.contact || '',
      notes: r.notes || '', status: r.status, aiSummary: r.ai_summary || '', aiSponsorMention: r.ai_sponsor_mention || '', sponsor: r.sponsor,
      extras: Array.isArray(r.extras) ? r.extras : [],
      source: r.source || 'logged',
    }
  }

  toRow(a) {
    return {
      role: a.role, company: a.company, link: a.link, salary: a.salary, date_applied: a.dateApplied,
      deadline: a.deadline || null, cv_version: a.cvVersion, contact: a.contact, notes: a.notes, status: a.status,
      ai_summary: a.aiSummary || '', ai_sponsor_mention: a.aiSponsorMention || '', sponsor: a.sponsor,
      extras: cleanExtras(a.extras),
      source: a.source === 'imported' ? 'imported' : 'logged',
    }
  }

  async loadCloud() {
    try {
      const [appsQ, setQ, cntQ] = await Promise.all([
        supabase.from('applications').select('*').order('date_applied', { ascending: false }),
        supabase.from('settings').select('quota,nudges').eq('id', 1),
        supabase.from('sponsors').select('id', { count: 'exact', head: true }),
      ])
      if (appsQ.error || setQ.error || cntQ.error) throw appsQ.error || setQ.error || cntQ.error
      const apps = appsQ.data.map(r => this.fromRow(r))
      const st = setQ.data[0] || {}
      this.persist({
        apps,
        settings: { quota: st.quota ?? 6, nudges: st.nudges || this.state.settings.nudges },
        sponsorTotal: cntQ.count || 0,
        cloud: 'ok',
      })
    } catch { this.setState({ cloud: 'offline' }) }
  }

  parseCSV(text) {
    // handles quoted fields; returns array of field arrays
    const rows = []; let row = [], cur = '', inQ = false
    for (let i = 0; i < text.length; i++) {
      const c = text[i]
      if (inQ) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++ } else inQ = false }
        else cur += c
      } else if (c === '"') inQ = true
      else if (c === ',') { row.push(cur); cur = '' }
      else if (c === '\n' || c === '\r') {
        if (cur !== '' || row.length) { row.push(cur); rows.push(row); row = []; cur = '' }
        if (c === '\r' && text[i + 1] === '\n') i++
      } else cur += c
    }
    if (cur !== '' || row.length) { row.push(cur); rows.push(row) }
    return rows
  }

  normName(s) {
    return (s || '').toLowerCase().replace(/&/g, 'and')
      .replace(/\b(ltd|limited|plc|llp|llc|uk|group|holdings|the|inc|co)\b/g, '')
      .replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()
  }

  // ---------- sponsor matching (server-side via Supabase RPC) ----------
  runSponsorCheck(company) {
    clearTimeout(this._spT)
    const q = this.normName(company)
    if (!this.state.sponsorTotal || !q) { this.setState({ sponsorChecked: false, sponsorCandidates: [], sponsorPicked: null }); return }
    this._spT = setTimeout(async () => {
      try {
        const { data, error } = await supabase.rpc('search_sponsors', { q })
        if (error) throw error
        const matches = data.map(m => ({ name: m.name, town: m.town, routes: m.routes }))
        const exact = matches.length && this.normName(matches[0].name) === q ? matches[0] : null
        this.setState({ sponsorChecked: true, sponsorCandidates: matches, sponsorPicked: exact ? { auto: true, ...exact } : null })
      } catch { /* transient — leave previous state */ }
    }, 400)
  }

  // ---------- nudges ----------
  checkNudges() {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    const now = new Date()
    const dow = now.getDay()
    if (dow === 0 || dow === 6) return // weekdays only
    const done = this.countOn(this.todayISO())
    if (done >= this.quota()) return
    const fired = JSON.parse(localStorage.getItem('jat_fired') || '{}')
    const today = this.todayISO()
    if (fired.date !== today) { fired.date = today; fired.times = [] }
    const nowMin = now.getHours() * 60 + now.getMinutes()
    for (const t of this.nudgeList()) {
      const [h, m] = t.split(':').map(Number)
      const tMin = h * 60 + (m || 0)
      if (nowMin >= tMin && nowMin < tMin + 90 && !fired.times.includes(t)) {
        fired.times.push(t)
        new Notification('Pursuit — quota check', { body: done + ' of ' + this.quota() + ' applications done today. ' + (this.quota() - done) + ' to go.', tag: 'jat-nudge' })
        break
      }
    }
    localStorage.setItem('jat_fired', JSON.stringify(fired))
  }

  nudgeList() { return String(this.state.settings.nudges || '').split(',').map(s => s.trim()).filter(s => /^\d{1,2}:\d{2}$/.test(s)) }

  // ---------- calendar ----------
  buildCalendar() {
    const { calYear: y, calMonth: m } = this.state
    const quota = this.quota()
    const first = new Date(y, m, 1)
    const startOffset = (first.getDay() + 6) % 7 // Monday-first
    const daysIn = new Date(y, m + 1, 0).getDate()
    const todayIso = this.todayISO()
    const cells = []
    for (let i = 0; i < startOffset; i++) cells.push({ day: '', countLabel: '', note: '', style: { minHeight: '72px' } })
    for (let d = 1; d <= daysIn; d++) {
      const date = new Date(y, m, d)
      const iso = this.isoOf(date)
      const wknd = date.getDay() === 0 || date.getDay() === 6
      const n = this.countOn(iso)
      const met = !wknd && n >= quota
      const future = iso > todayIso
      // The big number stays the quota count so the ring, streak and calendar
      // all say the same thing. Imported rows are still browsable on the day —
      // flagged separately rather than folded into a number they don't affect.
      const total = this.state.apps.filter(a => a.dateApplied === iso).length
      const style = {
        minHeight: '72px', padding: '8px 10px', borderRadius: 'var(--radius-md)',
        background: wknd ? 'transparent' : 'var(--color-surface)',
        border: met ? '1px solid var(--color-accent)' : (iso === todayIso ? '1px solid var(--color-neutral-600)' : '1px solid transparent'),
        opacity: (wknd || future) ? 0.55 : 1,
        boxShadow: met ? '0 0 14px color-mix(in srgb, var(--color-accent) 25%, transparent)' : 'none',
      }
      cells.push({
        iso, day: String(d), total,
        hasImported: total > n,
        countLabel: n ? String(n) : (wknd || future ? '' : '0'),
        note: wknd ? 'weekend' : (future ? '' : n + '/' + quota),
        style,
      })
    }
    return cells
  }

  streak() {
    const quota = this.quota()
    let s = 0; const d = new Date()
    const todayDow = d.getDay()
    // today counts only if already met; otherwise start from the previous weekday
    if (!(todayDow === 0 || todayDow === 6) && this.countOn(this.isoOf(d)) >= quota) s++
    d.setDate(d.getDate() - 1)
    for (let i = 0; i < 730; i++) {
      const dow = d.getDay()
      if (dow !== 0 && dow !== 6) {
        if (this.countOn(this.isoOf(d)) >= quota) s++
        else break
      }
      d.setDate(d.getDate() - 1)
    }
    return s
  }

  // ---------- AI analysis (Anthropic via Supabase Edge Function) ----------
  async analyse() {
    const text = (this.state.form.pasted || '').trim()
    const attachment = this.state.attachment
    if (!attachment && text.length < 40) {
      this.setState({ analyseStatus: 'Paste the posting, or attach a file, first.' })
      return
    }
    this.setState({ analysing: true, analyseStatus: attachment ? `Reading ${attachment.name}…` : 'Reading it…' })
    try {
      const body = attachment
        ? { text, file: { data: attachment.data, mediaType: attachment.mediaType } }
        : { text }
      const { data: j, error } = await supabase.functions.invoke('analyse-jd', { body })
      if (error) throw error
      if (!j || j.error) throw new Error(j?.error || 'Empty response')

      const prev = this.state.form
      // Contact is one column, so a name and an address are joined for storage.
      const contact = [j.contact_name, j.contact_email].filter(Boolean).join(' — ')
      // AI extras append to anything already there; a label the user has
      // already written wins, so re-analysing never clobbers their edits.
      const seen = new Set(cleanExtras(prev.extras).map(e => e.label.toLowerCase()))
      const merged = [
        ...cleanExtras(prev.extras),
        ...cleanExtras(j.extras).filter(e => !seen.has(e.label.toLowerCase())),
      ]

      const f = {
        ...prev,
        role: fill(prev.role, j.role),
        company: fill(prev.company, j.company),
        link: fill(prev.link, j.link),
        salary: fill(prev.salary, j.salary),
        deadline: fill(prev.deadline, j.deadline),
        cvVersion: fill(prev.cvVersion, j.cv_version),
        contact: fill(prev.contact, contact),
        notes: fill(prev.notes, j.notes),
        extras: merged,
        aiSummary: j.summary || '',
        aiSponsorMention: j.sponsorship_mention || '',
      }
      const added = merged.length - cleanExtras(prev.extras).length
      this.setState({
        form: f,
        analysing: false,
        analyseStatus: added > 0
          ? `Done — check the fields. Added ${added} extra field${added === 1 ? '' : 's'}.`
          : 'Done — check the fields.',
      })
      this.runSponsorCheck(f.company)
    } catch (err) {
      this.setState({
        analysing: false,
        analyseStatus: `Analysis failed (${err?.message || 'unknown error'}) — fill the fields manually or retry.`,
      })
    }
  }

  // --- attachments ---
  onPickFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    if (file.size > MAX_ATTACHMENT_BYTES) {
      this.setState({ analyseStatus: 'That file is larger than 8 MB.' })
      return
    }

    try {
      if (DIRECT_MEDIA.includes(file.type)) {
        this.setState({
          attachment: { name: file.name, mediaType: file.type, data: await readAsBase64(file) },
          analyseStatus: '',
        })
        return
      }
      if (file.type === DOCX_MEDIA || file.name.toLowerCase().endsWith('.docx')) {
        this.setState({ analyseStatus: 'Reading the Word document…' })
        const extracted = (await docxToText(file)).trim()
        if (!extracted) {
          this.setState({ analyseStatus: 'That document appears to be empty.' })
          return
        }
        // Flattened to text, so it joins whatever is already in the box.
        const pasted = [this.state.form.pasted, extracted].filter(Boolean).join('\n\n')
        this.setState({
          form: { ...this.state.form, pasted },
          analyseStatus: `Pulled ${extracted.length.toLocaleString()} characters out of ${file.name}.`,
        })
        return
      }
      this.setState({ analyseStatus: `Can't read ${file.type || 'that file type'}. Use PDF, an image, or .docx.` })
    } catch (err) {
      this.setState({ analyseStatus: `Could not read that file (${err?.message || 'unknown error'}).` })
    }
  }

  clearAttachment = () => this.setState({ attachment: null })

  // --- status updates read out of email screenshots ---
  onStatusFile = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return

    if (file.size > MAX_ATTACHMENT_BYTES) {
      this.setState({ statusScan: { error: 'That file is larger than 8 MB.' } })
      return
    }
    if (!DIRECT_MEDIA.includes(file.type)) {
      this.setState({ statusScan: { error: 'Upload a PDF or an image of the emails.' } })
      return
    }

    this.setState({ statusScan: { loading: true, name: file.name }, statusPicks: {} })
    try {
      const data = await readAsBase64(file)
      const { data: r, error } = await supabase.functions.invoke('parse-status', {
        body: { file: { data, mediaType: file.type } },
      })
      if (error) throw error
      if (!r || r.error) throw new Error(r?.error || 'Empty response')

      // Anything the model is confident about starts ticked; low-confidence
      // matches start unticked so approving the batch can't sneak one through.
      const picks = {}
      ;(r.updates || []).forEach((u, i) => { picks[i] = u.confidence !== 'low' })
      const newPicks = {}
      ;(r.new_applications || []).forEach((n, i) => { newPicks[i] = n.confidence !== 'low' })
      this.setState({ statusScan: { ...r, name: file.name }, statusPicks: picks, newPicks })
    } catch (err) {
      this.setState({ statusScan: { error: err?.message || 'Could not read that file' } })
    }
  }

  toggleStatusPick = (i) => () =>
    this.setState(s => ({ statusPicks: { ...s.statusPicks, [i]: !s.statusPicks[i] } }))

  toggleNewPick = (i) => () =>
    this.setState(s => ({ newPicks: { ...s.newPicks, [i]: !s.newPicks[i] } }))

  closeStatusScan = () => this.setState({ statusScan: null, statusPicks: {}, newPicks: {} })

  applyStatusUpdates = async () => {
    const { statusScan, statusPicks, newPicks } = this.state
    const chosenUpdates = (statusScan?.updates || []).filter((_, i) => statusPicks[i])
    const chosenNew = (statusScan?.new_applications || []).filter((_, i) => newPicks[i])
    if (!chosenUpdates.length && !chosenNew.length) { this.closeStatusScan(); return }

    this.setState({ applyingStatus: true })
    let apps = this.state.apps

    // Sequential rather than parallel: a handful of rows at most, and a partial
    // failure is far easier to reason about than a racing batch.
    for (const u of chosenUpdates) {
      const app = apps.find(a => a.id === u.application_id)
      if (!app) continue
      const seen = new Set(cleanExtras(app.extras).map(e => e.label.toLowerCase()))
      const extras = [
        ...cleanExtras(app.extras),
        ...cleanExtras(u.extras).filter(e => !seen.has(e.label.toLowerCase())),
      ]
      apps = apps.map(a => a.id === u.application_id ? { ...a, status: u.new_status, extras } : a)
      await supabase.from('applications')
        .update({ status: u.new_status, extras })
        .eq('id', u.application_id)
    }

    for (const n of chosenNew) {
      const rec = {
        role: (n.role || '').trim(), company: (n.company || '').trim(),
        link: n.link || '', salary: n.salary || '',
        // Falls back to the scan date only if the email carried no date at all.
        // Marked imported either way, so a wrong guess can't affect the quota.
        dateApplied: n.applied_date || this.todayISO(),
        deadline: '', cvVersion: '',
        contact: [n.contact_name, n.contact_email].filter(Boolean).join(' — '),
        notes: n.evidence ? `From email: “${n.evidence}”` : '',
        status: n.status || 'Applied',
        aiSummary: '', aiSponsorMention: '', sponsor: null,
        extras: cleanExtras(n.extras), source: 'imported',
      }
      const { data } = await supabase.from('applications').insert(this.toRow(rec)).select()
      apps = [...apps, data?.[0] ? this.fromRow(data[0]) : { ...rec, id: Date.now() + Math.random() }]
    }

    this.persist({ apps, applyingStatus: false, statusScan: null, statusPicks: {}, newPicks: {} })
  }

  // --- extras editing ---
  setExtra = (i, key) => (e) => {
    const extras = [...(this.state.form.extras || [])]
    extras[i] = { ...extras[i], [key]: e.target.value }
    this.setState({ form: { ...this.state.form, extras } })
  }

  addExtra = () => this.setState({
    form: { ...this.state.form, extras: [...(this.state.form.extras || []), { label: '', value: '' }] },
  })

  removeExtra = (i) => () => this.setState({
    form: { ...this.state.form, extras: (this.state.form.extras || []).filter((_, n) => n !== i) },
  })

  // Opened by the toolbar's "Update from email" button, which can no longer
  // wrap the input the way the old <label> did.
  statusFile = React.createRef()

  // ---------- handlers ----------
  toggleTheme = () =>
    this.setState(s => ({ theme: setTheme(s.theme === 'light' ? 'dark' : 'light') }))

  // Matches role and company only. Deliberately not notes or the AI summary:
  // those are long and would return hits the user can't see in the row.
  matchesSearch = (a, q) =>
    !q || `${a.role || ''} ${a.company || ''}`.toLowerCase().includes(q)

  selectDay = (iso) => () =>
    this.setState(s => ({ calSelected: s.calSelected === iso ? null : iso }))

  enableNotifs = async () => {
    if (typeof Notification === 'undefined') return
    const p = await Notification.requestPermission()
    this.setState({ notifPerm: p })
    if (p === 'granted') new Notification('Pursuit', { body: 'Reminders on. I’ll nudge you on weekdays until the day’s ' + this.quota() + ' are logged.' })
  }

  onCsvFile = async (e) => {
    const file = e.target.files[0]; if (!file) return
    const input = e.target
    this.setState({ csvBusy: true, csvStatus: 'Parsing…' })
    try {
      const parsed = this.parseCSV(await file.text())
      const head = parsed[0].map(h => h.toLowerCase())
      const iName = head.findIndex(h => h.includes('organisation'))
      const iTown = head.findIndex(h => h.includes('town'))
      const iRating = head.findIndex(h => h.includes('rating'))
      const iRoute = head.findIndex(h => h.includes('route'))
      if (iName < 0) throw new Error('Not the sponsor register CSV')
      const rows = parsed.slice(1).filter(r => r[iName]).map(r => ({
        name: r[iName], name_norm: this.normName(r[iName]),
        town: iTown >= 0 ? r[iTown] || '' : '', rating: iRating >= 0 ? r[iRating] || '' : '', route: iRoute >= 0 ? r[iRoute] || '' : '',
      }))
      const del = await supabase.from('sponsors').delete().gte('id', 0)
      if (del.error) throw del.error
      const B = 3000
      for (let i = 0; i < rows.length; i += B) {
        this.setState({ csvStatus: 'Uploading ' + Math.min(i + B, rows.length).toLocaleString() + ' / ' + rows.length.toLocaleString() + '…' })
        const ins = await supabase.from('sponsors').insert(rows.slice(i, i + B))
        if (ins.error) throw ins.error
      }
      this.setState({ sponsorTotal: rows.length, csvBusy: false, csvStatus: 'Done — checks now work from any device.' })
    } catch (err) {
      this.setState({ csvBusy: false, csvStatus: 'Upload failed (' + err.message + ') — is it the GOV.UK register CSV?' })
    }
    input.value = ''
  }

  onStatusChange = (id) => (e) => {
    const v = e.target.value
    this.persist({ apps: this.state.apps.map(a => a.id === id ? { ...a, status: v } : a) })
    supabase.from('applications').update({ status: v }).eq('id', id).then(() => {})
  }

  // Confirmation is the DeleteButton's job now, so this runs only once the
  // tick has been pressed — no native confirm() box in the way.
  onDelete = (id) => () => {
    this.persist({ apps: this.state.apps.filter(a => a.id !== id) })
    supabase.from('applications').delete().eq('id', id).then(() => {})
  }

  onEdit = (id) => () => {
    const a = this.state.apps.find(x => x.id === id); if (!a) return
    this.setState({
      showAdd: true, editingId: id, form: { ...a }, sponsorChecked: !!a.sponsor, sponsorCandidates: [],
      sponsorPicked: a.sponsor && a.sponsor.licensed ? { name: a.sponsor.name, town: a.sponsor.town, routes: a.sponsor.routes } : null,
      analyseStatus: '', attachment: null,
    })
  }

  signOut = async () => {
    // drop the offline copy too — a signed-out browser shouldn't keep the data
    localStorage.removeItem('jat_v1')
    localStorage.removeItem('jat_fired')
    await supabase.auth.signOut()
  }

  openAdd = () => this.setState({ showAdd: true, editingId: null, form: { dateApplied: this.todayISO(), extras: [] }, sponsorChecked: false, sponsorCandidates: [], sponsorPicked: null, analyseStatus: '', attachment: null })
  closeAdd = () => this.setState({ showAdd: false })

  onFormInput = (field) => (e) => {
    const v = e.target.value
    this.setState({ form: { ...this.state.form, [field]: v } })
    if (field === 'company') this.runSponsorCheck(v)
  }

  onSave = () => {
    const S = this.state, f = S.form, editing = S.editingId != null, todayIso = this.todayISO()
    const sponsor = S.sponsorChecked
      ? (S.sponsorPicked ? { licensed: true, name: S.sponsorPicked.name, town: S.sponsorPicked.town, routes: S.sponsorPicked.routes } : { licensed: false })
      : (editing ? (S.apps.find(a => a.id === S.editingId) || {}).sponsor || null : null)
    const rec = {
      id: editing ? S.editingId : Date.now(),
      role: (f.role || '').trim(), company: (f.company || '').trim(), link: (f.link || '').trim(),
      salary: (f.salary || '').trim(), dateApplied: f.dateApplied || todayIso, deadline: f.deadline || '',
      cvVersion: (f.cvVersion || '').trim(), contact: (f.contact || '').trim(), notes: (f.notes || '').trim(),
      status: editing ? (S.apps.find(a => a.id === S.editingId) || {}).status || 'Applied' : 'Applied',
      aiSummary: f.aiSummary || '', aiSponsorMention: f.aiSponsorMention || '', sponsor,
      extras: cleanExtras(f.extras),
    }
    const apps = editing ? S.apps.map(a => a.id === S.editingId ? rec : a) : [...S.apps, rec]
    this.persist({ apps, showAdd: false })
    if (editing) {
      supabase.from('applications').update(this.toRow(rec)).eq('id', rec.id).then(() => {})
    } else {
      supabase.from('applications').insert(this.toRow(rec)).select().then(({ data }) => {
        if (data && data[0]) this.persist({ apps: this.state.apps.map(a => a.id === rec.id ? this.fromRow(data[0]) : a) })
      })
    }
  }

  onSettingsInput = (field) => (e) => {
    const v = e.target.value
    this.persist({ settings: { ...this.state.settings, [field === 'quota' ? 'quota' : 'nudges']: v } })
    supabase.from('settings').update(field === 'quota' ? { quota: parseInt(v, 10) || 6 } : { nudges: v }).eq('id', 1).then(() => {})
  }

  onExport = () => {
    const blob = new Blob([JSON.stringify({ apps: this.state.apps, settings: this.state.settings }, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = 'job-tracker-backup-' + this.todayISO() + '.json'; a.click()
    URL.revokeObjectURL(a.href)
  }

  onImport = async (e) => {
    const file = e.target.files[0]; if (!file) return
    const input = e.target
    try {
      const data = JSON.parse(await file.text())
      if (Array.isArray(data.apps)) {
        this.persist({ apps: data.apps, settings: { ...this.state.settings, ...data.settings } })
        supabase.from('applications').insert(data.apps.map(a => this.toRow(a))).then(() => this.loadCloud())
      }
    } catch { alert('Not a valid backup file.') }
    input.value = ''
  }

  // ---------- render ----------
  decorate = (a) => {
    const sp = a.sponsor
    return {
      ...a,
      salaryLabel: a.salary || '—', cvLabel: a.cvVersion || '—',
      dateLabel: this.fmtDate(a.dateApplied), deadlineLabel: this.fmtDate(a.deadline),
      sponsorClass: sp ? (sp.licensed ? 'tag tag-accent' : 'tag tag-neutral') : 'tag tag-outline',
      sponsorLabel: sp ? (sp.licensed ? 'Licensed' : 'Not found') : 'Unchecked',
      sponsorTitle: sp && sp.licensed ? (sp.name + ' — ' + sp.routes) : '',
      statusClass: STATUS_CLASSES[a.status] || 'tag tag-neutral',
    }
  }

  render() {
    const S = this.state, quota = this.quota()
    const todayIso = this.todayISO()
    // Same exclusion as countOn: a record reconstructed from an email whose
    // date fell back to today is history arriving late, not today's work, so
    // it belongs in neither the ring nor the Today list.
    const today = S.apps.filter(a => a.dateApplied === todayIso && a.source !== 'imported')
    const done = today.length

    return (
      <div style={{ minHeight: '100vh', background: 'var(--color-bg)', color: 'var(--color-text)', fontFamily: 'var(--font-body)' }}>
        <div className="nav" style={{ maxWidth: 1160, margin: '0 auto', padding: '18px 24px 10px' }}>
          <div className="nav-brand" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <i className="ph ph-target" style={{ color: 'var(--color-accent)', fontSize: 20 }} />Pursuit
          </div>
          <GooeyNav
            aria-label="Views"
            size="md"
            value={S.view}
            onChange={(view) => this.setState({ view })}
            items={[
              { label: 'Dashboard', value: 'dash' },
              { label: 'Applications', value: 'table' },
              { label: 'Calendar', value: 'cal' },
              {
                /* Rides in the bar as a readout rather than a destination: the
                   colour carries the state the tag used to carry. */
                key: 'cloud',
                kind: 'static',
                label: S.cloud === 'ok' ? 'Cloud synced' : (S.cloud === 'offline' ? 'Offline — local only' : 'Connecting…'),
                icon: <i aria-hidden="true"
                  className={S.cloud === 'ok' ? 'ph ph-cloud-check' : (S.cloud === 'offline' ? 'ph ph-cloud-slash' : 'ph ph-cloud-arrow-up')}
                  style={{ fontSize: 15, color: S.cloud === 'ok' ? 'var(--color-accent)' : 'var(--color-neutral-500)' }} />,
              },
            ]}
          />
          <button className="btn btn-secondary btn-icon"
            title={S.theme === 'light' ? 'Switch to dark' : 'Switch to light'}
            aria-label={S.theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
            onClick={this.toggleTheme}>
            <i className={S.theme === 'light' ? 'ph ph-moon' : 'ph ph-sun'} style={{ fontSize: 16 }} />
          </button>
          <button className="btn btn-secondary btn-icon" title="Settings" onClick={() => this.setState({ showSettings: true })}>
            <i className="ph ph-gear" style={{ fontSize: 16 }} />
          </button>
          <button className="btn btn-secondary btn-icon" title="Sign out" onClick={this.signOut}>
            <i className="ph ph-sign-out" style={{ fontSize: 16 }} />
          </button>
          <button className="btn btn-primary" onClick={this.openAdd}>
            <i className="ph ph-plus" style={{ fontSize: 15 }} />Log application
          </button>
        </div>

        <main style={{ maxWidth: 1160, margin: '0 auto', padding: '16px 24px 64px' }}>
          {S.view === 'dash' && this.renderDash(today, done, quota)}
          {S.view === 'table' && this.renderTable()}
          {S.view === 'cal' && this.renderCalendar(quota)}
        </main>

        {S.showAdd && this.renderAddDialog()}
        {S.showSettings && this.renderSettingsDialog(quota)}
        {S.statusScan && this.renderStatusDialog()}
      </div>
    )
  }

  renderDash(today, done, quota) {
    const S = this.state
    const C = 2 * Math.PI * 60
    const isWknd = [0, 6].includes(new Date().getDay())
    const streak = this.streak()
    const interviews = S.apps.filter(a => ['Interview', 'Offer'].includes(a.status)).length
    const statRate = S.apps.length ? Math.round(100 * interviews / S.apps.length) : 0
    const statSponsored = S.apps.filter(a => a.sponsor && a.sponsor.licensed).length
    const todayApps = today.map(this.decorate)

    return (
      <>
        <div className="dash-grid" style={{ display: 'grid', gridTemplateColumns: '300px 1fr', gap: 16, alignItems: 'stretch' }}>
          <div className="card elev-sm" style={{ alignItems: 'center', textAlign: 'center', padding: 24, gap: 8 }}>
            <div className="card-kicker">Today's quota</div>
            <div style={{ position: 'relative', width: 140, height: 140, margin: '6px 0' }}>
              <svg width="140" height="140" viewBox="0 0 140 140" style={{ position: 'absolute', inset: 0 }}>
                <circle cx="70" cy="70" r="60" fill="none" stroke="var(--color-neutral-900)" strokeWidth="8" />
                <circle cx="70" cy="70" r="60" fill="none" stroke="var(--color-accent)" strokeWidth="8" strokeLinecap="round"
                  strokeDasharray={Math.min(1, done / quota) * C + ' ' + C} transform="rotate(-90 70 70)"
                  style={{ transition: 'stroke-dasharray 0.6s ease' }} />
              </svg>
              <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
                <div style={{ fontSize: 30, fontFamily: 'var(--font-heading)', lineHeight: 1 }}>
                  {done}<span style={{ fontSize: 15, color: 'var(--color-neutral-500)' }}>/{quota}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--color-neutral-500)', marginTop: 4 }}>
                  {isWknd ? 'weekend — off the hook' : (done >= quota ? 'quota met' : 'today')}
                </div>
              </div>
            </div>
            <div style={{ fontSize: 13, color: 'var(--color-neutral-400)' }}>
              {isWknd ? 'Weekends don’t count. Rest, or get ahead.' : (done >= quota ? 'Done for today. Streak safe.' : (quota - done) + ' more to keep the streak alive.')}
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="stat-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 16 }}>
              <div className="card elev-sm">
                <div className="card-kicker">Streak</div>
                <div style={{ fontSize: 28, fontFamily: 'var(--font-heading)' }}>
                  {streak}<span style={{ fontSize: 13, color: 'var(--color-neutral-500)' }}> weekday{streak === 1 ? '' : 's'}</span>
                </div>
                <div className="card-meta">quota met in a row</div>
              </div>
              <div className="card elev-sm">
                <div className="card-kicker">Total applied</div>
                <div style={{ fontSize: 28, fontFamily: 'var(--font-heading)' }}>{S.apps.length}</div>
                <div className="card-meta">all time</div>
              </div>
              <div className="card elev-sm">
                <div className="card-kicker">Interviews</div>
                <div style={{ fontSize: 28, fontFamily: 'var(--font-heading)' }}>{interviews}</div>
                <div className="card-meta">{statRate}% response rate</div>
              </div>
              <div className="card elev-sm">
                <div className="card-kicker">Sponsors</div>
                <div style={{ fontSize: 28, fontFamily: 'var(--font-heading)' }}>{statSponsored}</div>
                <div className="card-meta">licensed of {S.apps.length} applied</div>
              </div>
            </div>
            <div className="info-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, flex: 1 }}>
              <div className="card elev-sm">
                <div className="card-kicker"><i className="ph ph-bell" style={{ marginRight: 5 }} />Daily reminders</div>
                <div className="card-body">
                  Nudges at {this.nudgeList().join(', ') || '—'} on weekdays until the quota is done. Works while this
                  tab is open — install the page on your phone for mobile nudges.
                </div>
                {S.notifPerm === 'granted'
                  ? <div><span className="tag tag-accent">Notifications on</span></div>
                  : <div><button className="btn btn-primary" onClick={this.enableNotifs}>Enable notifications</button></div>}
              </div>
              <div className="card elev-sm">
                <div className="card-kicker"><i className="ph ph-shield-check" style={{ marginRight: 5 }} />GOV.UK sponsor register</div>
                {S.sponsorTotal > 0
                  ? <div className="card-body">{S.sponsorTotal.toLocaleString()} register rows in your cloud database. Every company you type is checked from any device. Re-upload monthly to stay current.</div>
                  : <div className="card-body">Download the <a href="https://www.gov.uk/government/publications/register-of-licensed-sponsors-workers" target="_blank" rel="noopener noreferrer">register of licensed sponsors (Workers)</a> CSV from GOV.UK, then upload it here to enable automatic visa-sponsorship checks.</div>}
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
                    <i className="ph ph-upload-simple" style={{ fontSize: 15 }} />
                    {S.csvBusy ? 'Uploading…' : (S.sponsorTotal ? 'Re-upload CSV' : 'Upload CSV')}
                    <input type="file" accept=".csv" onChange={this.onCsvFile} style={{ display: 'none' }} />
                  </label>
                  <span style={{ fontSize: 12, color: 'var(--color-neutral-500)' }}>{S.csvStatus}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <h4 style={{ margin: '28px 0 4px' }}>Today</h4>
        {todayApps.length > 0 ? (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Role</th><th>Company</th><th>Salary</th><th>Sponsor</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {todayApps.map(a => (
                  <tr key={a.id}>
                    <td style={{ fontWeight: 500 }}>{a.role}</td>
                    <td>{a.company}</td>
                    <td style={{ color: 'var(--color-neutral-400)' }}>{a.salaryLabel}</td>
                    <td><span className={a.sponsorClass}>{a.sponsorLabel}</span></td>
                    <td><span className={a.statusClass}>{a.status}</span></td>
                    <td style={{ textAlign: 'right' }}><button className="btn btn-ghost" onClick={this.onEdit(a.id)}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-muted" style={{ fontSize: 14 }}>Nothing logged yet today. {quota} to go — start with one.</p>
        )}
      </>
    )
  }

  renderTable() {
    const S = this.state
    const q = S.search.trim().toLowerCase()
    const sorted = [...S.apps].sort((x, y) => (y.dateApplied || '').localeCompare(x.dateApplied || '') || (y.id - x.id))
    const filtered = sorted
      .filter(a => S.filter === 'All' || a.status === S.filter)
      .filter(a => this.matchesSearch(a, q))
      .map(this.decorate)
    const importedCount = filtered.filter(a => a.source === 'imported').length

    return (
      <>
        <div className="table-toolbar" style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
          <h4 style={{ margin: 0, flex: 'none' }}>
            All applications{' '}
            <span style={{ color: 'var(--color-neutral-500)', fontSize: 14 }}>
              ({filtered.length}{importedCount > 0 && `, ${importedCount} from email`})
            </span>
          </h4>

          <div style={{ position: 'relative', flex: '1 1 200px', maxWidth: 320 }}>
            <i className="ph ph-magnifying-glass" aria-hidden="true"
              style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)',
                fontSize: 14, color: 'var(--color-neutral-500)', pointerEvents: 'none' }} />
            <input className="input" type="search" aria-label="Search by role or company"
              placeholder="Search role or company…" value={S.search}
              onChange={(e) => this.setState({ search: e.target.value })}
              style={{ paddingLeft: 30, paddingRight: S.search ? 30 : 10 }} />
            {S.search && (
              <button className="btn btn-ghost btn-icon" title="Clear search"
                onClick={() => this.setState({ search: '' })}
                style={{ position: 'absolute', right: 2, top: '50%', transform: 'translateY(-50%)', width: 26, height: 26 }}>
                <i className="ph ph-x" style={{ fontSize: 12 }} />
              </button>
            )}
          </div>

          {/* The upload used to be a <label> wrapping this input; inside the
              nav it is a button, so the input lives out here and is opened by
              ref instead. */}
          <input ref={this.statusFile} type="file" style={{ display: 'none' }} onChange={this.onStatusFile}
            accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,application/pdf,image/*" />
          <GooeyNav
            className="toolbar-nav"
            aria-label="Filter by status"
            value={S.filter}
            onChange={(filter) => this.setState({ filter })}
            items={[
              {
                key: 'upload',
                kind: 'action',
                label: 'Update from email',
                title: 'Upload a PDF or screenshots of your email to update statuses',
                icon: <i className="ph ph-envelope-simple" aria-hidden="true" style={{ fontSize: 15 }} />,
                onSelect: () => this.statusFile.current?.click(),
              },
              ...['All', ...STATUSES].map(v => ({ label: v, value: v })),
            ]}
          />
        </div>
        <div className="table-wrap">
          <table className="table table-apps">
            {/* Fixed proportions rather than content-driven widths. Role gets
                the most because it holds the longest text, and the last column
                is sized to hold the delete confirmation, so opening it can
                never resize a column or reach the status box. */}
            <colgroup>
              <col style={{ width: '21%' }} />{/* Role */}
              <col style={{ width: '14%' }} />{/* Company */}
              <col style={{ width: '8%' }} />{/* Applied */}
              <col style={{ width: '16%' }} />{/* Salary */}
              <col style={{ width: '9%' }} />{/* Sponsor */}
              <col style={{ width: '9%' }} />{/* Follow-up */}
              <col style={{ width: '11%' }} />{/* Status */}
              <col style={{ width: '12%' }} />{/* Edit + delete, open panel included */}
            </colgroup>
            <thead><tr><th>Role</th><th>Company</th><th>Applied</th><th>Salary</th><th>Sponsor</th><th>Follow-up</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {filtered.map(a => (
                <tr key={a.id}>
                  <td style={{ fontWeight: 500 }}>
                    {a.source === 'imported' && (
                      <i className="ph ph-envelope-simple"
                        title="Reconstructed from an email — not logged through the tracker, and not counted toward a daily quota"
                        style={{ fontSize: 13, color: 'var(--color-neutral-500)', marginRight: 5 }} />
                    )}
                    {a.role}
                    {a.link && <> <a href={a.link} target="_blank" rel="noopener noreferrer" title="Open posting"><i className="ph ph-arrow-square-out" style={{ fontSize: 13 }} /></a></>}
                  </td>
                  <td>{a.company}</td>
                  <td style={{ color: 'var(--color-neutral-400)', whiteSpace: 'nowrap' }}>{a.dateLabel}</td>
                  <td style={{ color: 'var(--color-neutral-400)' }}>{a.salaryLabel}</td>
                  <td><span className={a.sponsorClass} title={a.sponsorTitle}>{a.sponsorLabel}</span></td>
                  <td style={{ color: 'var(--color-neutral-400)', whiteSpace: 'nowrap' }}>{a.deadlineLabel}</td>
                  <td>
                    <select className="input" style={{ minHeight: 30, padding: '3px 6px', fontSize: 12, width: 108 }} value={a.status} onChange={this.onStatusChange(a.id)}>
                      {STATUSES.map(s => <option key={s}>{s}</option>)}
                    </select>
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button className="btn btn-ghost btn-icon" style={{ width: 28, height: 28 }} title="Edit" onClick={this.onEdit(a.id)}><i className="ph ph-pencil-simple" style={{ fontSize: 14 }} /></button>
                    <DeleteButton onConfirm={this.onDelete(a.id)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filtered.length === 0 && (
          <p className="text-muted" style={{ fontSize: 14, marginTop: 16 }}>
            {q || S.filter !== 'All'
              ? `Nothing matches${q ? ` “${S.search.trim()}”` : ''}${S.filter !== 'All' ? ` under ${S.filter}` : ''}.`
              : 'No applications yet. Hit "Log application" to add your first.'}
          </p>
        )}
      </>
    )
  }

  renderCalendar(quota) {
    const S = this.state
    return (
      <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <h4 style={{ margin: 0 }}>{MONTH_NAMES[S.calMonth]} {S.calYear}</h4>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <button className="btn btn-secondary btn-icon" onClick={() => this.setState(s => ({ calMonth: s.calMonth === 0 ? 11 : s.calMonth - 1, calYear: s.calMonth === 0 ? s.calYear - 1 : s.calYear }))}><i className="ph ph-caret-left" /></button>
            <button className="btn btn-secondary btn-icon" onClick={() => this.setState(s => ({ calMonth: s.calMonth === 11 ? 0 : s.calMonth + 1, calYear: s.calMonth === 11 ? s.calYear + 1 : s.calYear }))}><i className="ph ph-caret-right" /></button>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 6 }}>
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(h => (
            <div key={h} style={{ fontSize: 11, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--color-neutral-600)', padding: '4px 8px' }}>{h}</div>
          ))}
          {this.buildCalendar().map((c, i) => (
            c.iso ? (
              <button key={i} className="cal-day" style={c.style}
                aria-pressed={S.calSelected === c.iso}
                title={c.total ? `${c.total} application${c.total === 1 ? '' : 's'} — click to view` : 'No applications this day'}
                onClick={this.selectDay(c.iso)}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ fontSize: 12, color: 'var(--color-neutral-500)' }}>{c.day}</span>
                  {c.hasImported && (
                    <i className="ph ph-envelope-simple" title="Includes applications added from email"
                      style={{ fontSize: 10, color: 'var(--color-neutral-500)' }} />
                  )}
                </div>
                <div style={{ fontSize: 16, fontFamily: 'var(--font-heading)', marginTop: 2 }}>{c.countLabel}</div>
                <div style={{ fontSize: 10, color: 'var(--color-neutral-600)' }}>{c.note}</div>
              </button>
            ) : (
              <div key={i} style={c.style} />
            )
          ))}
        </div>
        <p className="text-muted" style={{ fontSize: 12, marginTop: 12 }}>
          Accent-outlined days met the quota ({quota} on weekdays). Weekends don't count.
          Click any day to see what you applied for.
        </p>
        {S.calSelected && this.renderDayPanel(S.calSelected)}
      </>
    )
  }

  renderDayPanel(iso) {
    const rows = this.state.apps
      .filter(a => a.dateApplied === iso)
      .sort((x, y) => (y.id - x.id))
      .map(this.decorate)

    return (
      <div className="card elev-sm" style={{ marginTop: 16, gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <h4 style={{ margin: 0 }}>
            {this.fmtDate(iso)}{' '}
            <span style={{ color: 'var(--color-neutral-500)', fontSize: 14 }}>
              ({rows.length} application{rows.length === 1 ? '' : 's'})
            </span>
          </h4>
          <button className="btn btn-ghost btn-icon" title="Close" style={{ marginLeft: 'auto', width: 28, height: 28 }}
            onClick={() => this.setState({ calSelected: null })}>
            <i className="ph ph-x" style={{ fontSize: 14 }} />
          </button>
        </div>

        {rows.length === 0 ? (
          <p className="text-muted" style={{ fontSize: 14, margin: 0 }}>Nothing applied for on this day.</p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Role</th><th>Company</th><th>Salary</th><th>Sponsor</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {rows.map(a => (
                  <tr key={a.id}>
                    <td style={{ fontWeight: 500 }}>
                      {a.source === 'imported' && (
                        <i className="ph ph-envelope-simple" title="Added from an email — not counted toward this day's quota"
                          style={{ fontSize: 13, color: 'var(--color-neutral-500)', marginRight: 5 }} />
                      )}
                      {a.role}
                    </td>
                    <td>{a.company}</td>
                    <td style={{ color: 'var(--color-neutral-400)' }}>{a.salaryLabel}</td>
                    <td><span className={a.sponsorClass} title={a.sponsorTitle}>{a.sponsorLabel}</span></td>
                    <td><span className={a.statusClass}>{a.status}</span></td>
                    <td style={{ textAlign: 'right' }}>
                      <button className="btn btn-ghost" onClick={this.onEdit(a.id)}>Edit</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    )
  }

  renderAddDialog() {
    const S = this.state, f = S.form, editing = S.editingId != null
    const hasSponsorResult = S.sponsorChecked && !!(f.company || '').trim()
    const extras = Array.isArray(f.extras) ? f.extras : []

    return (
      <div className="dialog-backdrop" style={{ zIndex: 50, overflow: 'auto' }}>
        <div className="dialog" style={{ width: 'min(680px,100%)', maxHeight: '92vh', overflow: 'auto' }}>
          <div className="dialog-title">{editing ? 'Edit application' : 'Log an application'}</div>
          {!editing && (
            <>
              <div className="field">
                <label>Paste the job description — and anything else you want recorded</label>
                <textarea className="input" rows="5"
                  placeholder={'Paste the full posting, and add your own notes anywhere in it — "recruiter is Jane, jane@company.com", "sent the data-analyst CV", "found via Sarah". The AI works out what belongs where.'}
                  value={f.pasted || ''} onChange={this.onFormInput('pasted')} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button className="btn btn-primary" onClick={() => this.analyse()} disabled={S.analysing}>
                  {S.analysing
                    ? <i className="ph ph-circle-notch" style={{ fontSize: 15, animation: 'jat-spin 0.8s linear infinite' }} />
                    : <i className="ph ph-sparkle" style={{ fontSize: 15 }} />}
                  {S.attachment ? 'Analyse file' : 'Analyse description'}
                </button>
                <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
                  <i className="ph ph-paperclip" style={{ fontSize: 15 }} />Attach file
                  <input type="file" style={{ display: 'none' }} onChange={this.onPickFile}
                    accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.docx,application/pdf,image/*" />
                </label>
                {S.attachment && (
                  <span className="tag tag-accent" style={{ gap: 6 }}>
                    {S.attachment.name}
                    <button className="btn btn-ghost" title="Remove attachment" onClick={this.clearAttachment}
                      style={{ padding: 0, color: 'inherit', minHeight: 0 }}>
                      <i className="ph ph-x" style={{ fontSize: 12 }} />
                    </button>
                  </span>
                )}
                <span style={{ fontSize: 12, color: 'var(--color-neutral-500)' }}>{S.analyseStatus}</span>
              </div>
              <hr className="hr" style={{ margin: '6px 0' }} />
            </>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div className="field"><label>Role</label><input className="input" value={f.role || ''} onChange={this.onFormInput('role')} /></div>
            <div className="field"><label>Company</label><input className="input" value={f.company || ''} onChange={this.onFormInput('company')} /></div>
            <div className="field"><label>Job link</label><input className="input" placeholder="https://…" value={f.link || ''} onChange={this.onFormInput('link')} /></div>
            <div className="field"><label>Salary</label><input className="input" placeholder="e.g. £38,000–45,000" value={f.salary || ''} onChange={this.onFormInput('salary')} /></div>
            <div className="field"><label>Date applied</label><input className="input" type="date" value={f.dateApplied || this.todayISO()} onChange={this.onFormInput('dateApplied')} /></div>
            <div className="field"><label>Follow-up / deadline</label><input className="input" type="date" value={f.deadline || ''} onChange={this.onFormInput('deadline')} /></div>
            <div className="field"><label>CV version used</label><input className="input" placeholder="e.g. Data-analyst v3" value={f.cvVersion || ''} onChange={this.onFormInput('cvVersion')} /></div>
            <div className="field"><label>Contact person</label><input className="input" placeholder="Name / email" value={f.contact || ''} onChange={this.onFormInput('contact')} /></div>
          </div>
          <div className="field"><label>Notes</label><textarea className="input" rows="2" value={f.notes || ''} onChange={this.onFormInput('notes')} /></div>

          <div className="field">
            <label>
              Additional fields
              {extras.length > 0 && <span style={{ color: 'var(--color-neutral-500)' }}> ({extras.length})</span>}
            </label>
            {extras.length === 0 && (
              <div style={{ fontSize: 12, color: 'var(--color-neutral-500)', marginBottom: 6 }}>
                Anything the AI finds that doesn't fit the fields above lands here. You can add your own too.
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {extras.map((x, i) => (
                <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input className="input" style={{ flex: '0 0 34%' }} placeholder="Label"
                    value={x.label || ''} onChange={this.setExtra(i, 'label')} />
                  <input className="input" style={{ flex: 1 }} placeholder="Value"
                    value={x.value || ''} onChange={this.setExtra(i, 'value')} />
                  <button className="btn btn-ghost btn-icon" style={{ width: 28, height: 28, flex: 'none' }}
                    title="Remove field" onClick={this.removeExtra(i)}>
                    <i className="ph ph-trash" style={{ fontSize: 14 }} />
                  </button>
                </div>
              ))}
            </div>
            <button className="btn btn-ghost" style={{ alignSelf: 'flex-start', marginTop: extras.length ? 6 : 0 }}
              onClick={this.addExtra}>
              <i className="ph ph-plus" style={{ fontSize: 13 }} />Add field
            </button>
          </div>

          {!!f.aiSummary && (
            <div className="card" style={{ background: 'var(--color-neutral-900)', gap: 4 }}>
              <div className="card-kicker">AI read of the posting</div>
              {!!f.aiSponsorMention && (
                <div style={{ fontSize: 13 }}><span className="tag tag-accent" style={{ marginRight: 6 }}>Visa mention</span>{f.aiSponsorMention}</div>
              )}
              <div style={{ fontSize: 13, color: 'var(--color-neutral-300)' }}>{f.aiSummary}</div>
            </div>
          )}
          {hasSponsorResult && (
            <div className="card" style={{ background: 'var(--color-neutral-900)', gap: 6 }}>
              <div className="card-kicker"><i className="ph ph-shield-check" style={{ marginRight: 5 }} />Sponsor register check</div>
              {S.sponsorCandidates.length > 0 && !S.sponsorPicked && (
                <>
                  <div style={{ fontSize: 13, color: 'var(--color-neutral-300)' }}>Close matches — pick the right one, or none:</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {S.sponsorCandidates.map((m, i) => (
                      <button key={i} className="btn btn-secondary" style={{ justifyContent: 'flex-start', textAlign: 'left' }} onClick={() => this.setState({ sponsorPicked: S.sponsorCandidates[i] })}>
                        <span>{m.name}</span>
                        <span style={{ fontSize: 11, color: 'var(--color-neutral-500)', marginLeft: 'auto' }}>{m.town} · {m.routes}</span>
                      </button>
                    ))}
                    <button className="btn btn-ghost" style={{ alignSelf: 'flex-start' }} onClick={() => this.setState({ sponsorPicked: null, sponsorCandidates: [], sponsorChecked: true })}>None of these — not licensed</button>
                  </div>
                </>
              )}
              {S.sponsorCandidates.length === 0 && !S.sponsorPicked && (
                <div style={{ fontSize: 13 }}><span className="tag tag-neutral" style={{ marginRight: 6 }}>Not found</span>No close match in the register — this company likely can't sponsor.</div>
              )}
              {S.sponsorPicked && (
                <div style={{ fontSize: 13 }}><span className="tag tag-accent" style={{ marginRight: 6 }}>Licensed</span>{S.sponsorPicked.name + ' — ' + S.sponsorPicked.routes + (S.sponsorPicked.auto ? ' (exact match)' : '')}</div>
              )}
            </div>
          )}
          <div className="dialog-actions">
            <button className="btn btn-secondary" onClick={this.closeAdd}>Cancel</button>
            <button className="btn btn-primary" onClick={this.onSave} disabled={!((f.role || '').trim() && (f.company || '').trim())}>
              {editing ? 'Save changes' : 'Add application'}
            </button>
          </div>
        </div>
      </div>
    )
  }

  renderStatusDialog() {
    const S = this.state, scan = S.statusScan
    const updates = scan.updates || []
    const newApps = scan.new_applications || []
    const unmatched = scan.unmatched || []
    const chosenUpdates = updates.filter((_, i) => S.statusPicks[i]).length
    const chosenNew = newApps.filter((_, i) => S.newPicks[i]).length
    const chosen = chosenUpdates + chosenNew
    const quiet = !scan.loading && !scan.error && !updates.length && !newApps.length && !unmatched.length

    return (
      <div className="dialog-backdrop" style={{ zIndex: 50, overflow: 'auto' }}>
        <div className="dialog" style={{ width: 'min(640px,100%)', maxHeight: '92vh', overflow: 'auto' }}>
          <div className="dialog-title">Update from email</div>

          {scan.loading && (
            <div className="dialog-body" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <i className="ph ph-circle-notch" style={{ fontSize: 15, animation: 'jat-spin 0.8s linear infinite' }} />
              Reading {scan.name}…
            </div>
          )}

          {scan.error && <div style={{ fontSize: 13, color: 'var(--color-accent-300)' }}>{scan.error}</div>}

          {quiet && (
            <div className="dialog-body">
              {scan.note || `Nothing in ${scan.name} changes any of your application statuses.`}
            </div>
          )}

          {updates.length > 0 && (
            <>
              <div style={{ fontSize: 13, color: 'var(--color-neutral-300)' }}>
                Tick what to apply. Nothing is saved until you confirm.
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {updates.map((u, i) => (
                  <label key={i} className="card"
                    style={{ background: 'var(--color-neutral-900)', flexDirection: 'row', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
                    <input type="checkbox" checked={!!S.statusPicks[i]} onChange={this.toggleStatusPick(i)}
                      style={{ marginTop: 4, accentColor: 'var(--color-accent)', flex: 'none' }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 500, fontSize: 14 }}>{u.company} · {u.role}</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, margin: '5px 0', flexWrap: 'wrap' }}>
                        <span className={STATUS_CLASSES[u.current_status] || 'tag tag-neutral'}>{u.current_status}</span>
                        <i className="ph ph-arrow-right" style={{ fontSize: 12, color: 'var(--color-neutral-500)' }} />
                        <span className={STATUS_CLASSES[u.new_status] || 'tag tag-neutral'}>{u.new_status}</span>
                        {u.confidence === 'low' && <span className="tag tag-outline">unsure — check this</span>}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--color-neutral-400)', fontStyle: 'italic' }}>“{u.evidence}”</div>
                      {cleanExtras(u.extras).length > 0 && (
                        <div style={{ marginTop: 6, fontSize: 12, color: 'var(--color-neutral-500)' }}>
                          {cleanExtras(u.extras).map((x, n) => <div key={n}>+ {x.label}: {x.value}</div>)}
                        </div>
                      )}
                    </div>
                  </label>
                ))}
              </div>
            </>
          )}

          {newApps.length > 0 && (
            <>
              <hr className="hr" style={{ margin: '4px 0' }} />
              <div>
                <div style={{ fontSize: 13, color: 'var(--color-neutral-300)' }}>
                  Not in your tracker — applied for before you built it. Add them?
                </div>
                <div style={{ fontSize: 12, color: 'var(--color-neutral-500)', marginTop: 3 }}>
                  These are recorded as history, so they won't count toward today's quota or your streak.
                </div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {newApps.map((n, i) => (
                  <label key={i} className="card"
                    style={{ background: 'var(--color-neutral-900)', flexDirection: 'row', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
                    <input type="checkbox" checked={!!S.newPicks[i]} onChange={this.toggleNewPick(i)}
                      style={{ marginTop: 4, accentColor: 'var(--color-accent)', flex: 'none' }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 500, fontSize: 14 }}>{n.company}{n.role ? ` · ${n.role}` : ''}</span>
                        <span className={STATUS_CLASSES[n.status] || 'tag tag-neutral'}>{n.status}</span>
                        {n.confidence === 'low' && <span className="tag tag-outline">unsure — check this</span>}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--color-neutral-500)', margin: '4px 0' }}>
                        {[n.applied_date ? `applied ${this.fmtDate(n.applied_date)}` : 'no date in the email',
                          n.location, n.salary].filter(Boolean).join(' · ')}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--color-neutral-400)', fontStyle: 'italic' }}>“{n.evidence}”</div>
                    </div>
                  </label>
                ))}
              </div>
            </>
          )}

          {unmatched.length > 0 && (
            <div className="card" style={{ background: 'var(--color-neutral-900)', gap: 4 }}>
              <div className="card-kicker">Couldn't use these</div>
              {unmatched.map((u, i) => (
                <div key={i} style={{ fontSize: 12, color: 'var(--color-neutral-400)' }}>{u.summary} — {u.reason}</div>
              ))}
            </div>
          )}

          <div className="dialog-actions">
            <button className="btn btn-secondary" onClick={this.closeStatusScan}>
              {updates.length || newApps.length ? 'Cancel' : 'Close'}
            </button>
            {(updates.length > 0 || newApps.length > 0) && (
              <button className="btn btn-primary" onClick={this.applyStatusUpdates} disabled={!chosen || S.applyingStatus}>
                {S.applyingStatus ? 'Applying…' : `Apply ${chosen} change${chosen === 1 ? '' : 's'}`}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  renderSettingsDialog(quota) {
    const S = this.state
    return (
      <div className="dialog-backdrop" style={{ zIndex: 50 }}>
        <div className="dialog">
          <div className="dialog-title">Settings</div>
          <div className="field"><label>Daily quota (weekdays)</label><input className="input" type="number" min="1" max="20" value={S.settings.quota ?? quota} onChange={this.onSettingsInput('quota')} /></div>
          <div className="field"><label>Nudge times (comma-separated, 24h)</label><input className="input" value={S.settings.nudges} onChange={this.onSettingsInput('nudges')} /></div>
          <hr className="hr" style={{ margin: '4px 0' }} />
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-secondary" onClick={this.onExport}><i className="ph ph-download-simple" style={{ fontSize: 15 }} />Export backup</button>
            <label className="btn btn-secondary" style={{ cursor: 'pointer' }}>
              <i className="ph ph-upload-simple" style={{ fontSize: 15 }} />Import backup
              <input type="file" accept=".json" onChange={this.onImport} style={{ display: 'none' }} />
            </label>
          </div>
          <div style={{ fontSize: 12, color: 'var(--color-neutral-500)' }}>Data syncs to your Supabase database and works across devices; this browser keeps an offline copy. Export a backup now and then.</div>
          <div className="dialog-actions"><button className="btn btn-primary" onClick={() => this.setState({ showSettings: false })}>Done</button></div>
        </div>
      </div>
    )
  }
}
