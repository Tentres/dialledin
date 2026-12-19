#!/usr/bin/env node
// Put a job on the CV queue by hand, for testing the watcher without the
// extension button.
//
//   node watcher/enqueue.mjs "Role" "Company" < advert.txt
//   pbpaste | node watcher/enqueue.mjs "Business Analyst" "Government Legal Department"

import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const CONFIG_PATH = join(homedir(), '.dialledin', 'watcher.env')

const cfg = {}
try {
  if ((statSync(CONFIG_PATH).mode & 0o077) !== 0) {
    console.error(`${CONFIG_PATH} is readable by other accounts. Run: chmod 600 ${CONFIG_PATH}`)
    process.exit(1)
  }
  for (const line of readFileSync(CONFIG_PATH, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const eq = t.indexOf('=')
    if (eq > 0) cfg[t.slice(0, eq).trim()] = t.slice(eq + 1).trim()
  }
} catch {
  console.error(`No config at ${CONFIG_PATH}. See watcher/README.md`)
  process.exit(1)
}

const [role, company] = process.argv.slice(2)
const description = readFileSync(0, 'utf8').trim()

if (!description) {
  console.error('No advert text on stdin.\n  pbpaste | node watcher/enqueue.mjs "Role" "Company"')
  process.exit(1)
}

const res = await fetch(cfg.SUPABASE_URL.replace(/\/$/, '') + '/rest/v1/cv_requests', {
  method: 'POST',
  headers: {
    apikey: cfg.SUPABASE_SERVICE_ROLE_KEY,
    authorization: 'Bearer ' + cfg.SUPABASE_SERVICE_ROLE_KEY,
    'content-type': 'application/json',
    prefer: 'return=representation',
  },
  body: JSON.stringify([{ role, company, description, target: 'claude-code' }]),
})

if (!res.ok) {
  console.error(res.status, (await res.text()).replaceAll(cfg.SUPABASE_SERVICE_ROLE_KEY, '[redacted]'))
  process.exit(1)
}

const [row] = await res.json()
console.log(`Queued ${row.id}`)
console.log(`  ${row.role ?? '(no role)'} — ${row.company ?? '(no company)'}`)
console.log(`  ${description.length} characters of advert text`)
