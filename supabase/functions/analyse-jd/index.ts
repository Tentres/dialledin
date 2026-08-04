// Extracts structured fields from a pasted job description.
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
const MODEL = 'claude-haiku-4-5'
const MAX_INPUT_CHARS = 12000

const ALLOWED_ORIGINS = [
  'https://tentres.github.io',
  'http://localhost:5173',
]

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin ?? '') ? origin! : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

// Nullable strings are expressed with anyOf rather than a type array — anyOf is
// explicitly supported by structured outputs.
const nullableString = { anyOf: [{ type: 'string' }, { type: 'null' }] }

const SCHEMA = {
  type: 'object',
  properties: {
    role: { type: 'string', description: 'The job title, as written in the posting.' },
    company: { type: 'string', description: 'The hiring company name. Not the recruitment agency, if they differ.' },
    salary: { ...nullableString, description: 'The salary or range, quoted verbatim from the posting. Null if not stated.' },
    location: { ...nullableString, description: 'Where the role is based. Null if not stated.' },
    deadline: { ...nullableString, description: 'Application deadline as YYYY-MM-DD. Null if no explicit date is given.' },
    sponsorship_mention: {
      ...nullableString,
      description:
        'The sentence about visa sponsorship or right to work, quoted verbatim. Null if the posting does not mention it.',
    },
    summary: {
      type: 'string',
      description: 'Two or three sentences covering the key requirements and what the employer is looking for.',
    },
  },
  required: ['role', 'company', 'salary', 'location', 'deadline', 'sponsorship_mention', 'summary'],
  additionalProperties: false,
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

  // --- read the posting ---
  let text: string
  try {
    const body = await req.json()
    text = String(body?.text ?? '').slice(0, MAX_INPUT_CHARS)
  } catch {
    return json({ error: 'Body must be JSON' }, 400)
  }
  if (text.trim().length < 40) return json({ error: 'Posting text is too short to analyse' }, 400)

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ error: 'ANTHROPIC_API_KEY is not set on this function' }, 500)

  // Called over raw HTTP rather than the SDK: one endpoint, and it avoids
  // pinning an npm version whose types may lag `output_config`.
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2048,
      system:
        'You extract structured data from job postings. Quote salary and sponsorship wording verbatim rather than paraphrasing, and use null for anything the posting does not state — never guess.',
      messages: [{ role: 'user', content: 'Extract the details from this job posting:\n\n' + text }],
      output_config: { format: { type: 'json_schema', schema: SCHEMA } },
    }),
  })

  if (!res.ok) {
    const detail = await res.text()
    console.error('Anthropic API error', res.status, detail)
    return json({ error: 'Analysis provider error', status: res.status }, 502)
  }

  const message = await res.json()

  if (message.stop_reason === 'refusal') {
    return json({ error: 'The model declined to analyse this posting' }, 422)
  }
  if (message.stop_reason === 'max_tokens') {
    return json({ error: 'The posting was too long to summarise' }, 422)
  }

  const textBlock = (message.content ?? []).find((b: { type: string }) => b.type === 'text')
  if (!textBlock) return json({ error: 'Empty response from the model' }, 502)

  try {
    // output_config guarantees the text block is JSON matching SCHEMA.
    return json(JSON.parse(textBlock.text))
  } catch {
    console.error('Unparseable model output', textBlock.text?.slice(0, 500))
    return json({ error: 'Could not parse the extraction' }, 502)
  }
})
