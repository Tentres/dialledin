// Weekday reminder that reaches the phone via Telegram.
//
// pg_cron calls this every WINDOW_MINUTES; the function decides whether the
// current Europe/London wall-clock time falls inside a nudge window. Deciding
// here rather than in the cron expression means the schedule follows
// settings.nudges without rescheduling the job, and BST/GMT is handled by the
// timezone database rather than by hand.
//
// Deployed with verify_jwt = true: pg_cron presents the service-role key, so
// the platform gate is the authentication and there is no browser preflight to
// accommodate.
import { createClient } from 'npm:@supabase/supabase-js@2'

// Must match the cron interval. Each nudge time then falls into exactly one
// run, so a nudge fires once rather than repeatedly across a longer window.
const WINDOW_MINUTES = 5

type LondonNow = { weekday: string; minutes: number; date: string }

function londonNow(): LondonNow {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date())
  const get = (type: string) => parts.find((p) => p.type === type)!.value
  return {
    weekday: get('weekday'),
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
    date: `${get('year')}-${get('month')}-${get('day')}`,
  }
}

function parseNudgeTimes(raw: string): number[] {
  return String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^\d{1,2}:\d{2}$/.test(s))
    .map((s) => {
      const [h, m] = s.split(':').map(Number)
      return h * 60 + m
    })
    .filter((m) => m >= 0 && m < 24 * 60)
}

Deno.serve(async () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  const now = londonNow()
  if (now.weekday === 'Sat' || now.weekday === 'Sun') {
    return json({ sent: false, reason: 'weekend' })
  }

  // Service role: this runs with no user session, and the tables are pinned to
  // the owner. The key stays inside Supabase.
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  )

  const { data: settings, error: settingsError } = await supabase
    .from('settings')
    .select('quota,nudges')
    .eq('id', 1)
    .single()
  if (settingsError) {
    console.error('settings read failed', settingsError)
    return json({ sent: false, reason: 'settings unavailable' }, 500)
  }

  const dueNow = parseNudgeTimes(settings.nudges).some(
    (t) => now.minutes >= t && now.minutes < t + WINDOW_MINUTES,
  )
  if (!dueNow) return json({ sent: false, reason: 'not a nudge time' })

  const quota = Math.max(1, Number(settings.quota) || 6)

  // Only work logged through the tracker counts toward the day's quota —
  // records reconstructed from old emails (source='imported') are history,
  // and must not silence a nudge the user still needs.
  const { count, error: countError } = await supabase
    .from('applications')
    .select('id', { count: 'exact', head: true })
    .eq('date_applied', now.date)
    .neq('source', 'imported')
  if (countError) {
    console.error('application count failed', countError)
    return json({ sent: false, reason: 'count unavailable' }, 500)
  }

  const done = count ?? 0
  if (done >= quota) return json({ sent: false, reason: 'quota met', done, quota })

  const token = Deno.env.get('TELEGRAM_BOT_TOKEN')
  const chatId = Deno.env.get('TELEGRAM_CHAT_ID')
  if (!token || !chatId) {
    return json({ sent: false, reason: 'telegram secrets not set' }, 500)
  }

  const remaining = quota - done
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: `DialledIn — ${done} of ${quota} done today. ${remaining} to go.`,
    }),
  })

  if (!res.ok) {
    // Telegram puts the reason in the body; the status alone is rarely enough.
    console.error('telegram send failed', res.status, await res.text())
    return json({ sent: false, reason: 'telegram error', status: res.status }, 502)
  }

  return json({ sent: true, done, quota, remaining })
})
