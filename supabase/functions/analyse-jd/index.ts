// Extracts structured application data from whatever the user provides — a
// pasted advert, their own notes mixed in with it, an uploaded PDF, or a
// screenshot.
//
// Runs server-side so the Anthropic key never reaches the browser. The caller
// must present a valid Supabase session belonging to the owner — the project
// allows public sign-ups, so "signed in" alone is not sufficient here any more
// than it is for the tables.
//
// Deployed with verify_jwt = false because the platform's JWT gate rejects the
// browser's unauthenticated CORS preflight. The check below replaces it and is
// stricter: it validates the token *and* pins the identity.
import { createClient } from 'npm:@supabase/supabase-js@2'

const OWNER_ID = '3d455937-8109-48bd-a2d6-92622a1412c7'

// Plain text is a solved problem and Haiku is a fraction of the cost. Reading a
// document — especially a photographed or low-quality one — is where accuracy
// actually varies, so files get the stronger model.
const TEXT_MODEL = 'claude-haiku-4-5'
const FILE_MODEL = 'claude-sonnet-5'

const MAX_INPUT_CHARS = 24000
const MAX_FILE_BYTES = 8 * 1024 * 1024
const ALLOWED_MEDIA = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif']

const ALLOWED_ORIGINS = ['https://tentres.github.io', 'http://localhost:5173']

// The browser extension's popup calls this too. Its origin is
// chrome-extension://<id>, and the id changes whenever the unpacked folder
// moves, so there is nothing stable to add to the list above.
//
// Reflecting those origins gives away nothing: the gate on this function is
// the owner-pinned JWT checked below, not the allow-list. CORS only decides
// which *page* may read the reply, and no page can produce that token. In
// practice Chrome exempts extension fetches to a host in host_permissions
// from CORS anyway — this is belt and braces for the case where it does not.
function allowOrigin(origin: string | null): string {
  if (origin && ALLOWED_ORIGINS.includes(origin)) return origin
  if (origin && origin.startsWith('chrome-extension://')) return origin
  return ALLOWED_ORIGINS[0]
}

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': allowOrigin(origin),
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

// anyOf rather than a type array — anyOf is explicitly supported by structured
// outputs, a two-element `type` is not.
const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] }

const SCHEMA = {
  type: 'object',
  properties: {
    role: { type: 'string', description: 'The job title. If genuinely absent, use an empty string.' },
    company: { type: 'string', description: 'The hiring employer, not the recruitment agency, where they differ.' },
    link: { ...nullableString, description: 'URL of the posting or application page, if one appears.' },
    salary: { ...nullableString, description: 'Pay or range, quoted verbatim. Never convert, annualise or round.' },
    location: { ...nullableString, description: 'Where the role is based, including remote or hybrid arrangements.' },
    deadline: { ...nullableString, description: 'Closing or follow-up date as YYYY-MM-DD. Resolve relative dates against today.' },
    cv_version: { ...nullableString, description: 'Which CV the user says they used. Only from their own remarks — never inferred from the advert.' },
    contact_name: { ...nullableString, description: 'Named person to contact: recruiter, hiring manager, or referrer.' },
    contact_email: { ...nullableString, description: 'Their email address, if one appears.' },
    sponsorship_mention: { ...nullableString, description: 'The sentence about visa sponsorship or right to work, quoted verbatim.' },
    summary: { type: 'string', description: 'Two or three sentences: key requirements and what the employer wants.' },
    notes: { ...nullableString, description: "The user's own prose remarks, tidied but not reinterpreted. Null if they wrote none." },
    extras: {
      type: 'array',
      description:
        'Discrete labelled facts worth keeping that have no field above — recruiter phone, referral source, interview format, reference number, salary review terms, benefits. Omit anything already captured above.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Short Title Case label, e.g. "Referral source".' },
          value: { type: 'string', description: 'The value, kept brief.' },
        },
        required: ['label', 'value'],
        additionalProperties: false,
      },
    },
  },
  required: [
    'role', 'company', 'link', 'salary', 'location', 'deadline', 'cv_version',
    'contact_name', 'contact_email', 'sponsorship_mention', 'summary', 'notes', 'extras',
  ],
  additionalProperties: false,
}

function systemPrompt(today: string) {
  return `You extract structured data about a job application from whatever the user provides:
a job advert, an uploaded document, their own notes, or a mixture of all three.

Today's date is ${today}. Resolve relative dates ("apply by next Friday") against it.

Rules:
- The input often mixes advert text with the user's own remarks. Their remarks are
  authoritative statements about this application, not part of the posting. If they name
  a recruiter, say which CV they sent, or note the salary is negotiable, capture it.
- Quote salary and any sponsorship or right-to-work wording verbatim. Never paraphrase,
  convert a currency, or annualise an hourly rate.
- Use null for anything not stated. A plausible invented salary is worse than no salary.
- Route each fact to exactly one place. If it fits a named field, put it there and keep it
  out of extras. Use extras only for discrete labelled facts with nowhere else to go.
- Put the user's prose remarks in notes; put their discrete facts in the proper fields.`
}

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req.headers.get('origin'))
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  // --- authenticate the caller ---
  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'Missing bearer token' }, 401)

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  )
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return json({ error: 'Not signed in' }, 401)
  if (user.id !== OWNER_ID) return json({ error: 'Not authorised' }, 403)

  // --- read the request ---
  let text = ''
  let file: { data: string; mediaType: string } | null = null
  try {
    const body = await req.json()
    text = String(body?.text ?? '').slice(0, MAX_INPUT_CHARS)
    if (body?.file?.data) {
      const mediaType = String(body.file.mediaType ?? '')
      if (!ALLOWED_MEDIA.includes(mediaType)) {
        return json({ error: `Unsupported file type: ${mediaType || 'unknown'}` }, 400)
      }
      // base64 inflates by ~4/3; check the decoded size the user actually picked
      if (Math.floor(String(body.file.data).length * 0.75) > MAX_FILE_BYTES) {
        return json({ error: 'File is larger than 8 MB' }, 413)
      }
      file = { data: String(body.file.data), mediaType }
    }
  } catch {
    return json({ error: 'Body must be JSON' }, 400)
  }

  if (!file && text.trim().length < 40) {
    return json({ error: 'Paste a posting or attach a file first' }, 400)
  }

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ error: 'ANTHROPIC_API_KEY is not set on this function' }, 500)

  // --- build the message ---
  const content: Record<string, unknown>[] = []
  if (file) {
    // The document/image block goes first; the instruction reads better after it.
    content.push(
      file.mediaType === 'application/pdf'
        ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: file.data } }
        : { type: 'image', source: { type: 'base64', media_type: file.mediaType, data: file.data } },
    )
  }
  content.push({
    type: 'text',
    text: file
      ? (text.trim()
          ? `Extract the application details from the attached file.

My own notes on this one:

${text}`
          : 'Extract the application details from the attached file.')
      : `Extract the application details from the following. It may mix the advert with my own notes.

${text}`,
  })

  const usingFile = Boolean(file)
  const payload: Record<string, unknown> = {
    model: usingFile ? FILE_MODEL : TEXT_MODEL,
    max_tokens: 4096,
    system: systemPrompt(new Date().toISOString().slice(0, 10)),
    messages: [{ role: 'user', content }],
    output_config: usingFile
      // Sonnet 5 thinks adaptively by default; low effort keeps the spend down
      // while leaving it room on a messy scan. Haiku 4.5 rejects `effort`.
      ? { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } }
      : { format: { type: 'json_schema', schema: SCHEMA } },
  }

  // Called over raw HTTP rather than the SDK: one endpoint, and it avoids
  // pinning an npm version whose types may lag `output_config`.
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(payload),
  })

  if (!res.ok) {
    const detail = await res.text()
    console.error('Anthropic API error', res.status, detail)
    return json({ error: 'Analysis provider error', status: res.status }, 502)
  }

  const message = await res.json()

  if (message.stop_reason === 'refusal') {
    return json({ error: 'The model declined to analyse this' }, 422)
  }
  if (message.stop_reason === 'max_tokens') {
    return json({ error: 'That document was too long to summarise' }, 422)
  }

  const textBlock = (message.content ?? []).find((b: { type: string }) => b.type === 'text')
  if (!textBlock) return json({ error: 'Empty response from the model' }, 502)

  try {
    const parsed = JSON.parse(textBlock.text)
    // Surfaced so the app can show which model read it and what it cost.
    parsed._meta = {
      model: message.model,
      input_tokens: message.usage?.input_tokens ?? null,
      output_tokens: message.usage?.output_tokens ?? null,
    }
    return json(parsed)
  } catch {
    console.error('Unparseable model output', textBlock.text?.slice(0, 500))
    return json({ error: 'Could not parse the extraction' }, 502)
  }
})
