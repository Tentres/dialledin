import React from 'react'
import { supabase } from './supabase'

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

export default class App extends React.Component {
  state = {
    view: 'dash', apps: [], settings: { quota: null, nudges: '10:00, 13:30, 17:00' },
    filter: 'All', calYear: new Date().getFullYear(), calMonth: new Date().getMonth(),
    showAdd: false, showSettings: false, editingId: null,
    form: {}, analysing: false, analyseStatus: '',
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
  countOn(iso) { return this.state.apps.filter(a => a.dateApplied === iso).length }
  fmtDate(iso) { if (!iso) return '—'; const [y, m, d] = iso.split('-'); return d + ' ' + MONTHS_SHORT[+m - 1] + ' ' + String(y).slice(2) }

  // ---------- Supabase cloud sync ----------
  fromRow(r) {
    return {
      id: r.id, role: r.role, company: r.company, link: r.link || '', salary: r.salary || '',
      dateApplied: r.date_applied, deadline: r.deadline || '', cvVersion: r.cv_version || '', contact: r.contact || '',
      notes: r.notes || '', status: r.status, aiSummary: r.ai_summary || '', aiSponsorMention: r.ai_sponsor_mention || '', sponsor: r.sponsor,
      extras: Array.isArray(r.extras) ? r.extras : [],
    }
  }

  toRow(a) {
    return {
      role: a.role, company: a.company, link: a.link, salary: a.salary, date_applied: a.dateApplied,
      deadline: a.deadline || null, cv_version: a.cvVersion, contact: a.contact, notes: a.notes, status: a.status,
      ai_summary: a.aiSummary || '', ai_sponsor_mention: a.aiSponsorMention || '', sponsor: a.sponsor,
      extras: cleanExtras(a.extras),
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
      const style = {
        minHeight: '72px', padding: '8px 10px', borderRadius: 'var(--radius-md)',
        background: wknd ? 'transparent' : 'var(--color-surface)',
        border: met ? '1px solid var(--color-accent)' : (iso === todayIso ? '1px solid var(--color-neutral-600)' : '1px solid transparent'),
        opacity: (wknd || future) ? 0.55 : 1,
        boxShadow: met ? '0 0 14px color-mix(in srgb, var(--color-accent) 25%, transparent)' : 'none',
      }
      cells.push({ day: String(d), countLabel: n ? String(n) : (wknd || future ? '' : '0'), note: wknd ? 'weekend' : (future ? '' : n + '/' + quota), style })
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
    if (text.length < 40) { this.setState({ analyseStatus: 'Paste the posting and any notes of your own first.' }); return }
    this.setState({ analysing: true, analyseStatus: 'Reading it…' })
    try {
      const { data: j, error } = await supabase.functions.invoke('analyse-jd', { body: { text } })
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

  // ---------- handlers ----------
  onNav = (view) => (e) => { e.preventDefault(); this.setState({ view }) }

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

  onDelete = (id) => () => {
    if (confirm('Delete this application?')) {
      this.persist({ apps: this.state.apps.filter(a => a.id !== id) })
      supabase.from('applications').delete().eq('id', id).then(() => {})
    }
  }

  onEdit = (id) => () => {
    const a = this.state.apps.find(x => x.id === id); if (!a) return
    this.setState({
      showAdd: true, editingId: id, form: { ...a }, sponsorChecked: !!a.sponsor, sponsorCandidates: [],
      sponsorPicked: a.sponsor && a.sponsor.licensed ? { name: a.sponsor.name, town: a.sponsor.town, routes: a.sponsor.routes } : null,
      analyseStatus: '',
    })
  }

  signOut = async () => {
    // drop the offline copy too — a signed-out browser shouldn't keep the data
    localStorage.removeItem('jat_v1')
    localStorage.removeItem('jat_fired')
    await supabase.auth.signOut()
  }

  openAdd = () => this.setState({ showAdd: true, editingId: null, form: { dateApplied: this.todayISO(), extras: [] }, sponsorChecked: false, sponsorCandidates: [], sponsorPicked: null, analyseStatus: '' })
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
    const today = S.apps.filter(a => a.dateApplied === todayIso)
    const done = today.length

    return (
      <div style={{ minHeight: '100vh', background: 'var(--color-bg)', color: 'var(--color-text)', fontFamily: 'var(--font-body)' }}>
        <div className="nav" style={{ maxWidth: 1160, margin: '0 auto', padding: '18px 24px 10px' }}>
          <div className="nav-brand" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <i className="ph ph-target" style={{ color: 'var(--color-accent)', fontSize: 20 }} />Pursuit
          </div>
          <a href="#" aria-current={S.view === 'dash' ? 'page' : undefined} onClick={this.onNav('dash')}>Dashboard</a>
          <a href="#" aria-current={S.view === 'table' ? 'page' : undefined} onClick={this.onNav('table')}>Applications</a>
          <a href="#" aria-current={S.view === 'cal' ? 'page' : undefined} onClick={this.onNav('cal')}>Calendar</a>
          <span className={S.cloud === 'ok' ? 'tag tag-accent' : 'tag tag-neutral'}>
            {S.cloud === 'ok' ? 'Cloud synced' : (S.cloud === 'offline' ? 'Offline — local only' : 'Connecting…')}
          </span>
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
    const sorted = [...S.apps].sort((x, y) => (y.dateApplied || '').localeCompare(x.dateApplied || '') || (y.id - x.id))
    const filtered = (S.filter === 'All' ? sorted : sorted.filter(a => a.status === S.filter)).map(this.decorate)

    return (
      <>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 14 }}>
          <h4 style={{ margin: 0 }}>All applications <span style={{ color: 'var(--color-neutral-500)', fontSize: 14 }}>({filtered.length})</span></h4>
          <div className="seg" style={{ marginLeft: 'auto' }}>
            {['All', ...STATUSES].map(v => (
              <label className="seg-opt" key={v}>
                <input type="radio" name="fstatus" value={v} checked={S.filter === v} onChange={(e) => this.setState({ filter: e.target.value })} />{v}
              </label>
            ))}
          </div>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Role</th><th>Company</th><th>Applied</th><th>Salary</th><th>CV used</th><th>Sponsor</th><th>Follow-up</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {filtered.map(a => (
                <tr key={a.id}>
                  <td style={{ fontWeight: 500 }}>
                    {a.role}
                    {a.link && <> <a href={a.link} target="_blank" rel="noopener noreferrer" title="Open posting"><i className="ph ph-arrow-square-out" style={{ fontSize: 13 }} /></a></>}
                  </td>
                  <td>{a.company}</td>
                  <td style={{ color: 'var(--color-neutral-400)', whiteSpace: 'nowrap' }}>{a.dateLabel}</td>
                  <td style={{ color: 'var(--color-neutral-400)' }}>{a.salaryLabel}</td>
                  <td style={{ color: 'var(--color-neutral-400)' }}>{a.cvLabel}</td>
                  <td><span className={a.sponsorClass} title={a.sponsorTitle}>{a.sponsorLabel}</span></td>
                  <td style={{ color: 'var(--color-neutral-400)', whiteSpace: 'nowrap' }}>{a.deadlineLabel}</td>
                  <td>
                    <select className="input" style={{ minHeight: 30, padding: '3px 6px', fontSize: 12, width: 108 }} value={a.status} onChange={this.onStatusChange(a.id)}>
                      {STATUSES.map(s => <option key={s}>{s}</option>)}
                    </select>
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <button className="btn btn-ghost btn-icon" style={{ width: 28, height: 28 }} title="Edit" onClick={this.onEdit(a.id)}><i className="ph ph-pencil-simple" style={{ fontSize: 14 }} /></button>
                    <button className="btn btn-ghost btn-icon" style={{ width: 28, height: 28 }} title="Delete" onClick={this.onDelete(a.id)}><i className="ph ph-trash" style={{ fontSize: 14 }} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filtered.length === 0 && (
          <p className="text-muted" style={{ fontSize: 14, marginTop: 16 }}>No applications yet. Hit "Log application" to add your first.</p>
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
            <div key={i} style={c.style}>
              <div style={{ fontSize: 12, color: 'var(--color-neutral-500)' }}>{c.day}</div>
              <div style={{ fontSize: 16, fontFamily: 'var(--font-heading)', marginTop: 2 }}>{c.countLabel}</div>
              <div style={{ fontSize: 10, color: 'var(--color-neutral-600)' }}>{c.note}</div>
            </div>
          ))}
        </div>
        <p className="text-muted" style={{ fontSize: 12, marginTop: 12 }}>Accent-outlined days met the quota ({quota} on weekdays). Weekends don't count.</p>
      </>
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
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <button className="btn btn-primary" onClick={() => this.analyse()} disabled={S.analysing}>
                  {S.analysing
                    ? <i className="ph ph-circle-notch" style={{ fontSize: 15, animation: 'jat-spin 0.8s linear infinite' }} />
                    : <i className="ph ph-sparkle" style={{ fontSize: 15 }} />}
                  Analyse description
                </button>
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
