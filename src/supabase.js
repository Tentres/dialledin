import { createClient } from '@supabase/supabase-js'

export const SUPABASE_URL = 'https://srbhqgiiwzgaqpdhsita.supabase.co'
// Publishable key — safe to ship in the client (RLS is the gate).
export const SUPABASE_KEY = 'sb_publishable_ga7kmZWf9JYr3WHzMQB30g_XO-pSl83'

export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY)
