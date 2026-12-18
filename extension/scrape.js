// The function below is injected into the page by chrome.scripting, which
// serialises it and runs it there. It therefore cannot see anything in this
// module — no imports, no helpers defined outside it. Every helper it needs
// lives inside it. That is why it is one long function rather than several
// small ones.
//
// It runs in every frame of the tab, because a great many employers embed
// Greenhouse, Lever or Workable in an iframe on their own careers page; the
// popup then keeps whichever frame actually held the advert.

export function scrapeJob() {
  const CAP = 18000

  // --- structured data, the good path -------------------------------------
  // Most serious job boards publish schema.org JobPosting. Where it exists it
  // beats scraping, so it is tried first and passed to the model as fact.
  function jsonLd() {
    const out = []
    const walk = (node) => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) { node.forEach(walk); return }
      const type = node['@type']
      const types = Array.isArray(type) ? type : [type]
      if (types.includes('JobPosting')) out.push(node)
      if (node['@graph']) walk(node['@graph'])
    }
    for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
      try { walk(JSON.parse(el.textContent)) } catch { /* a malformed block is not worth failing over */ }
    }
    // The count matters as well as the first one: more than one JobPosting on
    // a page means it is a results list, not an advert, and whatever comes
    // back will be about some job rather than the one that was applied for.
    return { first: out[0] || null, count: out.length }
  }

  // A JSON-LD description is a blob of HTML. textContent alone welds every
  // block together — "COMPLIANCE COORDINATORRendall & Rittner" — so the block
  // boundaries are turned into real newlines before the tags are dropped.
  function plain(html) {
    if (!html) return ''
    const d = document.createElement('div')
    d.innerHTML = String(html)
      .replace(/<\s*(br|hr)\s*\/?>/gi, '\n')
      .replace(/<\/\s*(p|div|li|ul|ol|h[1-6]|tr|section|article|blockquote)\s*>/gi, '</$1>\n')
    return (d.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  }

  function money(v) {
    if (!v) return ''
    const s = v.value || v
    const cur = v.currency || s.currency || ''
    const unit = s.unitText ? ' per ' + String(s.unitText).toLowerCase() : ''
    if (s.minValue && s.maxValue) return `${cur} ${s.minValue}–${s.maxValue}${unit}`.trim()
    if (s.value) return `${cur} ${s.value}${unit}`.trim()
    return ''
  }

  function place(j) {
    const loc = Array.isArray(j.jobLocation) ? j.jobLocation[0] : j.jobLocation
    const a = loc && loc.address
    const parts = a ? [a.addressLocality, a.addressRegion, a.addressCountry].filter(Boolean) : []
    const remote = j.jobLocationType === 'TELECOMMUTE' ? 'Remote' : ''
    return [parts.join(', '), remote].filter(Boolean).join(' — ')
  }

  // --- visible text, the fallback -----------------------------------------
  // Picks the densest plausible container so the model reads the advert and
  // not the site's navigation, cookie banner and footer.
  //
  // Read straight off the live element, never off a clone. innerText is
  // layout-aware: it inserts the line breaks you can see and leaves out what
  // is hidden. A detached clone has no layout, so its innerText silently
  // degrades to textContent — every heading welded to the next sentence, and
  // every collapsed menu and <option> dragged in. (Measured on a Greenhouse
  // advert: the clone produced 16,425 run-on characters against the live
  // element's 13,324 properly broken ones.)
  function pageText() {
    const score = (el) => {
      if (!el) return 0
      const t = el.innerText || ''
      return t.length
    }

    // Named containers first: these are what the big boards actually use.
    const named = [
      '[class*="jobs-description"]', '[class*="job-description"]', '[class*="jobDescription"]',
      '[data-automation-id="jobPostingDescription"]', '#job-details', '#jobDescriptionText',
      '[class*="posting"]', '[class*="opening"]', 'article', 'main', '[role="main"]',
    ]
    let best = null
    for (const sel of named) {
      for (const el of document.querySelectorAll(sel)) {
        if (score(el) > score(best)) best = el
      }
      // A named hit with real substance is almost certainly the advert; stop
      // before the generic selectors drag in the whole page.
      if (score(best) > 600) break
    }
    const fellBackToBody = score(best) < 400
    if (fellBackToBody) best = document.body

    let text = best.innerText || best.textContent || ''

    // Only when we are reading the whole page is there site furniture to get
    // rid of. Each block is subtracted by exact string match, so a miss
    // changes nothing — far safer than editing a copy of the DOM.
    if (fellBackToBody) {
      const junk = 'nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"]'
      for (const el of document.querySelectorAll(junk)) {
        const chunk = (el.innerText || '').trim()
        if (chunk.length > 20 && text.includes(chunk)) text = text.replace(chunk, '')
      }
    }

    return text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  }

  function meta(name) {
    const el = document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)
    return (el && el.content) || ''
  }

  // Tracking parameters are noise in a stored link and make two logs of the
  // same advert look like different jobs.
  function cleanUrl() {
    let raw = location.href
    const canonical = document.querySelector('link[rel="canonical"]')
    if (canonical && canonical.href) {
      try {
        const c = new URL(canonical.href)
        // Trust a canonical only for the same host, and never let it
        // downgrade the scheme. Greenhouse, for one, publishes an http://
        // canonical on an https:// page; storing that would be a step back.
        if (c.host === location.host) {
          c.protocol = location.protocol
          raw = c.toString()
        }
      } catch { /* a malformed canonical is simply ignored */ }
    }
    try {
      const u = new URL(raw)
      for (const k of [...u.searchParams.keys()]) {
        if (/^(utm_|gclid|fbclid|mc_|ref_?$|trk$|trackingId$|refId$|src$|source$)/i.test(k)) u.searchParams.delete(k)
      }
      return u.toString()
    } catch { return raw }
  }

  const { first: j, count: postingCount } = jsonLd()
  const posting = j ? {
    role: j.title || '',
    company: (j.hiringOrganization && (j.hiringOrganization.name || j.hiringOrganization)) || '',
    salary: money(j.baseSalary) || money(j.estimatedSalary) || '',
    location: place(j),
    deadline: (j.validThrough || '').slice(0, 10),
    employmentType: Array.isArray(j.employmentType) ? j.employmentType.join(', ') : (j.employmentType || ''),
    datePosted: (j.datePosted || '').slice(0, 10),
    description: plain(j.description).slice(0, CAP),
  } : null

  const body = pageText()

  return {
    url: cleanUrl(),
    title: document.title || '',
    isTop: window.top === window,
    posting,
    postingCount,
    ogTitle: meta('og:title'),
    ogDescription: meta('og:description'),
    // Whichever is richer. A JSON-LD description is already clean prose; the
    // scraped body is only better when it is substantially longer.
    text: (posting && posting.description.length > body.length ? posting.description : body).slice(0, CAP),
  }
}
