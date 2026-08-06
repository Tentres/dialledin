// Reads uploaded email screenshots (or a PDF of them) and works out which
// existing applications they refer to and how their status changed.
//
// This function deliberately has NO write path. It reads the application list
// and returns proposals; the browser shows them for confirmation and performs
// any updates itself under row-level security. A misread email therefore cannot
// silently rewrite a record.
import { createClient } from 'npm:@supabase/supabase-js@2'

const OWNER_ID = '3d455937-8109-48bd-a2d6-92622a1412c7'
const MODEL = 'claude-sonnet-5'

const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_APPLICATIONS = 200
const ALLOWED_MEDIA = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif']
const STATUSES = ['Applied', 'Interview', 'Offer', 'Rejected']

const ALLOWED_ORIGINS = ['https://tentres.github.io', 'http://localhost:5173']

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin ?? '') ? origin! : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Vary': 'Origin',
  }
}

// The id enum is built from the rows actually fetched, so the model cannot
// return an application that doesn't exist.
function buildSchema(ids: number[]) {
  return {
    type: 'object',
    properties: {
      updates: {
        type: 'array',
        description: 'One entry per application whose status the evidence shows has changed.',
        items: {
          type: 'object',
          properties: {
            application_id: { type: 'integer', enum: ids, description: 'Which application this refers to.' },
            new_status: { type: 'string', enum: STATUSES },
            evidence: {
              type: 'string',
              description: 'The sentence from the email that establishes this, quoted verbatim.',
            },
            confidence: {
              type: 'string',
              enum: ['high', 'medium', 'low'],
              description: 'How certain the match between email and application is. Low if the company matched but the role did not.',
            },
            extras: {
              type: 'array',
              description: 'Useful details the email carries — interview date, format, interviewer, next step, rejection reason.',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', description: 'Short Title Case label, e.g. "Interview date".' },
                  value: { type: 'string' },
                },
                required: ['label', 'value'],
                additionalProperties: false,
              },
            },
          },
          required: ['application_id', 'new_status', 'evidence', 'confidence', 'extras'],
          additionalProperties: false,
        },
      },
      unmatched: {
        type: 'array',
        description: 'Emails that clearly concern a job application but could not be tied to a row in the list.',
        items: {
          type: 'object',
          properties: {
            summary: { type: 'string', description: 'One line on what the email said.' },
            reason: { type: 'string', description: 'Why it could not be matched.' },
          },
          required: ['summary', 'reason'],
          additionalProperties: false,
        },
      },
    },
    required: ['updates', 'unmatched'],
    additionalProperties: false,
  }
}

const SYSTEM = `You read screenshots of a job seeker's email and determine which of their tracked
applications changed status.

Status meanings:
- Applied: submitted, no substantive response yet. Automated acknowledgements ("we have
  received your application") do NOT change anything — they are not progress.
- Interview: invited to interview, screening call, assessment, or task.
- Offer: an actual offer of employment.
- Rejected: explicitly unsuccessful, or the role was withdrawn or filled.

Rules:
- Only report an application whose status genuinely changed. If the evidence matches its
  current status, report nothing for it.
- Match on employer and role together. If the company matches but the role does not, or the
  employer has several tracked roles and the email does not say which, set confidence to low
  and say so in the evidence rather than guessing.
- Quote the decisive sentence verbatim as evidence. Never paraphrase it.
- If an email plainly concerns an application you cannot tie to a listed row, put it in
  unmatched. Do not force a match.
- Never invent an application. Only ids from the supplied list are valid.`

Deno.serve(async (req: Request) => {
  const cors = corsHeaders(req.headers.get('origin'))
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'Missing bearer token' }, 401)

  // The caller's own token: row-level security applies, so this function can
  // only ever see the owner's applications.
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: authHeader } } },
  )
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return json({ error: 'Not signed in' }, 401)
  if (user.id !== OWNER_ID) return json({ error: 'Not authorised' }, 403)

  let file: { data: string; mediaType: string }
  try {
    const body = await req.json()
    const mediaType = String(body?.file?.mediaType ?? '')
    if (!body?.file?.data) return json({ error: 'Attach a file first' }, 400)
    if (!ALLOWED_MEDIA.includes(mediaType)) {
      return json({ error: `Unsupported file type: ${mediaType || 'unknown'}` }, 400)
    }
    if (Math.floor(String(body.file.data).length * 0.75) > MAX_FILE_BYTES) {
      return json({ error: 'File is larger than 8 MB' }, 413)
    }
    file = { data: String(body.file.data), mediaType }
  } catch {
    return json({ error: 'Body must be JSON' }, 400)
  }

  const { data: apps, error: appsError } = await supabase
    .from('applications')
    .select('id,role,company,status,date_applied')
    .order('date_applied', { ascending: false })
    .limit(MAX_APPLICATIONS)
  if (appsError) {
    console.error('applications read failed', appsError)
    return json({ error: 'Could not read your applications' }, 500)
  }
  if (!apps?.length) {
    return json({ updates: [], unmatched: [], note: 'You have no applications to match against yet.' })
  }

  const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
  if (!apiKey) return json({ error: 'ANTHROPIC_API_KEY is not set on this function' }, 500)

  const roster = apps
    .map((a) => `${a.id} | ${a.company} | ${a.role} | applied ${a.date_applied} | currently ${a.status}`)
    .join('\n')

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4096,
      system: SYSTEM,
      messages: [{
        role: 'user',
        content: [
          file.mediaType === 'application/pdf'
            ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: file.data } }
            : { type: 'image', source: { type: 'base64', media_type: file.mediaType, data: file.data } },
          {
            type: 'text',
            text: `Today is ${new Date().toISOString().slice(0, 10)}.

My tracked applications (id | company | role | applied | current status):

${roster}

Read the attached email screenshots and tell me which of these changed status.`,
          },
        ],
      }],
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: buildSchema(apps.map((a) => a.id)) } },
    }),
  })

  if (!res.ok) {
    const detail = await res.text()
    console.error('Anthropic API error', res.status, detail)
    return json({ error: 'Analysis provider error', status: res.status }, 502)
  }

  const message = await res.json()
  if (message.stop_reason === 'refusal') return json({ error: 'The model declined to read this' }, 422)
  if (message.stop_reason === 'max_tokens') return json({ error: 'That document was too long' }, 422)

  const textBlock = (message.content ?? []).find((b: { type: string }) => b.type === 'text')
  if (!textBlock) return json({ error: 'Empty response from the model' }, 502)

  try {
    const parsed = JSON.parse(textBlock.text)
    const byId = new Map(apps.map((a) => [a.id, a]))

    // Belt and braces: drop anything that isn't actually a change, and attach
    // the current values so the review screen can show a real before/after.
    parsed.updates = (parsed.updates ?? [])
      .filter((u: { application_id: number; new_status: string }) => {
        const app = byId.get(u.application_id)
        return app && app.status !== u.new_status
      })
      .map((u: { application_id: number }) => {
        const app = byId.get(u.application_id)!
        return { ...u, company: app.company, role: app.role, current_status: app.status }
      })

    parsed._meta = {
      model: message.model,
      input_tokens: message.usage?.input_tokens ?? null,
      output_tokens: message.usage?.output_tokens ?? null,
      considered: apps.length,
    }
    return json(parsed)
  } catch {
    console.error('Unparseable model output', textBlock.text?.slice(0, 500))
    return json({ error: 'Could not parse the result' }, 502)
  }
})
