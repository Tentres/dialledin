// Same project the web app talks to. The publishable key is a public
// identifier, not a secret — row-level security is the gate, and it is pinned
// to the owner's UID, so a stranger holding this key can read and write
// nothing. Kept identical to src/supabase.js on purpose: if one changes, both
// must.
export const SUPABASE_URL = 'https://srbhqgiiwzgaqpdhsita.supabase.co'
export const SUPABASE_KEY = 'sb_publishable_ga7kmZWf9JYr3WHzMQB30g_XO-pSl83'

// Checked at sign-in so the popup fails loudly rather than silently writing
// into a tracker that is not yours.
export const OWNER_ID = '3d455937-8109-48bd-a2d6-92622a1412c7'

export const APP_URL = 'https://tentres.github.io/dialledin/'
