# DialledIn — outstanding

Written 19 Dec 2026, after the Pursuit → DialledIn rename and rebrand.
Tick things off as you go; tell Claude what's done and it'll pick up from here.

---

## 1. Blocked on you — email (SMTP)

This one gates two finished features. Nothing else on this list is waiting on it.

**Why:** Supabase's email template editor is locked while you're on their
default mail service. That service is testing-only — fixed templates, sends to
your own address only, ~2 messages/hour. Custom SMTP unlocks the editor and
raises the limit to ~30/hour.

- [ ] Sign up at **resend.com** (free tier is ample)
- [ ] **Domains** → add **tentresai.com** → add the DNS records at your registrar
- [ ] **API Keys** → create one with send permission
- [ ] Supabase → **Authentication → Emails → SMTP Settings** → enable:
  - Host `smtp.resend.com`, Port `465`, Username `resend`
  - Password: the Resend API key
  - Sender: `noreply@tentresai.com`
- [ ] Supabase → **Authentication → Templates → Magic Link** → add a line with
      the code, e.g. `<p>Your DialledIn code: <strong>{{ .Token }}</strong></p>`

**Shortcut** if you only want it working for yourself tonight: skip the domain
step and send from `onboarding@resend.dev`. Unlocks the editor immediately, but
only delivers to your own Resend account address.

Until this is done, the extension's **"Use my password instead"** works fine.

---

## 2. Config — quick, do whenever

- [ ] Supabase → **Authentication → URL Configuration**
  - Site URL → `https://tentres.github.io/dialledin/`
  - Redirect URLs → add `https://tentres.github.io/dialledin/**`
        and `http://localhost:5173/dialledin/**`
  - Remove anything still pointing at `/pursuit/`

  *Why:* a password-reset email sends you to Supabase first, which then
  forwards you to the app. That list is the set of addresses it's allowed to
  forward you to — it exists so nobody can craft a link that bounces you, with
  your login token attached, to their site. The app moved, so the old entry is
  dead and the new one isn't on the list.

- [ ] Turn **off** public signups (Authentication → Sign In / Providers → Email).
      Not urgent: RLS and `analyse-jd` both pin your user ID, so a stranger's
      account can't read, write, or spend your Anthropic credits. It's clutter,
      not exposure.

---

## 3. Clean up after the rename

- [ ] DevTools → Application → Service Workers → "Show all registrations" →
      **Unregister** anything scoped to `/pursuit/`
- [ ] Application → Cache Storage → delete `pursuit-v1` if present
- [ ] Re-add the app if you had it installed — the old `/pursuit/` shortcut 404s
  - Mac Chrome: `chrome://apps` → remove old → reinstall from the new URL
  - iPhone: delete the old home-screen icon → re-add from Safari

---

## 4. Testing — things I built but have never seen run

- [ ] **Password reset, end to end.** Needs §2 done first. This is the thing
      that stranded you, so it's worth proving.
- [ ] **The extension, end to end.** Load unpacked from
      `/Users/samuelwaamah/Job Tracker Environment/pursuit/extension`
      (the folder is still called `pursuit` — only the GitHub repo was renamed).
      Sign in, open a real advert, check it logs a job and that **Copy
      description** gives you something pasteable into Claude.
      Every piece is tested in isolation; the full round trip never has been.
- [ ] **The tracker's interior in the new palette.** I can't sign in, so I've
      only ever seen the login screen. Check the table, calendar, nav and the
      delete confirmation — the old purple was most load-bearing there.

---

## 5. Later — productising

Deliberately **UK-first**. The 142k-row Home Office sponsor register is the
differentiator and it's UK-only; generic job trackers are a crowded free market.

- [ ] **Multi-tenant data migration.** Currently single-user *by construction*,
      not by configuration: `applications` has no `user_id` column at all,
      `settings` is a one-row table, and all three RLS policies hardcode your
      UID. Roughly an afternoon, and cheapest to do while you're the only user
      with real data.
- [ ] **Meter the AI spend.** `analyse-jd` runs on your Anthropic credits.
      Per-advert cost is small; the problem is it's unmetered. Needs a per-user
      cap before signups open.
- [ ] **Privacy policy + account deletion + data export.** You'd be holding
      other people's job-search history — personal data people care about. The
      Chrome Web Store also won't list the extension without a policy.
- [ ] **Chrome Web Store listing.** $5 one-off, a few days' review. Permissions
      are already minimal (`activeTab`, `scripting`, `storage`, one host),
      which should review well.
- [ ] **Per-user Telegram nudges.** Currently one global chat — no chat-id
      column anywhere. Needs one on settings plus a `/start` deep-link flow.
- [ ] **Decide about tentres.com.** It expired and is parked on GoDaddy,
      advertised for sale. Lapsed domains get picked up by brokers, after which
      they get expensive.

---

## 6. Loose end

- [ ] You never answered whether to restore the leftward slide of the status box
      when the delete confirmation opens. Still as-is.
