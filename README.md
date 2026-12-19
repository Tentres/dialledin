# DialledIn

A single-user job application tracker. Logs applications with AI-assisted
extraction from pasted job descriptions, checks each company against the GOV.UK
register of licensed visa sponsors, and enforces a daily quota of 6 applications
on weekdays with streak tracking and reminder nudges.

Live at **https://tentres.github.io/dialledin/** — installable to a phone home
screen as a PWA.

## Stack

- **Vite + React** — static single-page app, no server of its own.
- **Supabase** — Postgres, auth, and Edge Functions (project `srbhqgiiwzgaqpdhsita`).
- **Nocturne** — the design system. `src/nocturne.css` is used verbatim; every
  colour, space, radius and shadow comes from its variables and classes.
  `src/app.css` adds a light-theme override layer (`[data-theme='light']`,
  toggled from the nav, applied before first paint by `src/theme.js` so the
  login screen honours it too) — same variables, light values, no component
  rule touched. Falls back to `prefers-color-scheme` until the user picks
  explicitly.
- **Phosphor icons** (regular weight), bundled locally.

## Local development

```bash
npm install
npm run dev
```

The dev server serves the app under `/dialledin/` to match the production base
path, so open http://localhost:5173/dialledin/.

`npm run build` produces `dist/`; `npm run lint` runs oxlint.

## Deployment

Pushing to `main` triggers `.github/workflows/deploy.yml`, which builds and
publishes `dist/` to GitHub Pages. Pages must be set to **Source: GitHub
Actions** in the repository settings.

`vite.config.js` sets `base: '/dialledin/'` — this must match the repository name,
or the published assets will 404.

## Data and access

The Supabase publishable key in `src/supabase.js` is intentionally committed:
it is the client-side key, and row-level security is what actually guards the
data. The service-role key is never used in this repository.

Row-level security is pinned to a single owner account — the policies test
`auth.uid()` against one specific user id, so merely holding a valid session is
**not** sufficient. This is deliberate: the Supabase project allows public
sign-ups, and without the pin anyone who registered would inherit the
`authenticated` role and with it full access to the data.

If the owner account is ever deleted and recreated, its user id changes and the
three `owner_all_*` policies must be updated to match, or the app will sign in
successfully but show no data.

Applications and settings are cached in `localStorage`, so the app still renders
its last known state when Supabase is unreachable — it shows "Offline — local
only" in that case. Signing out clears the cache.

## Edge Functions

Two Supabase Edge Functions live in `supabase/functions/`. Both keep third-party
API keys server-side; neither key is ever sent to the browser.

| Function | Invoked by | Auth |
| --- | --- | --- |
| `analyse-jd` | The app, when you click "Analyse" | Validates the caller's Supabase session **and** checks it belongs to the owner |
| `parse-status` | The app, on "Update from email" | Same owner check |
| `nudge` | pg_cron, every 5 minutes | Platform JWT gate; pg_cron presents the service-role key |

`analyse-jd` takes pasted text, an uploaded file, or both, and returns a
structured-output extraction. Text uses Haiku 4.5; files use Sonnet 5, because
misreading a scan costs more than misreading pasted text. PDFs and images are
sent to Claude directly — it renders pages itself, so there is no OCR step.
Word files have no native support and are flattened to text in the browser by
`mammoth`, dynamically imported so its ~491 kB only loads if a `.docx` is
picked.

Anything with no matching column lands in `applications.extras`, a jsonb array
of `{label, value}`. The AI creates these; they are editable in the dialog, and
re-analysing appends rather than overwriting so manual edits survive.

`parse-status` reads email screenshots and **only ever proposes** — it has no
write path. It returns matches with the deciding sentence quoted verbatim, and
the browser applies confirmed changes under RLS. Low-confidence matches arrive
unticked. The application id is constrained to an enum built from the rows
actually fetched, so the model cannot name a record that doesn't exist.

`analyse-jd` runs with `verify_jwt = false` because the platform's JWT gate
rejects the browser's unauthenticated CORS preflight. The in-function check
replaces it and is stricter — the platform gate only proves *a* valid token,
while the function also pins the user id.

`nudge` is called on a fixed interval and decides for itself whether the current
Europe/London time falls inside a configured nudge window. Keeping that decision
in the function rather than the cron expression means the schedule follows
`settings.nudges` without rescheduling the job, and BST/GMT transitions are
handled by the timezone database. `WINDOW_MINUTES` must stay equal to the cron
interval, or a single nudge time will fire more than once.

Required secrets (set under Edge Functions → Secrets):
`ANTHROPIC_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`.

## Structure

| Path | Purpose |
| --- | --- |
| `src/Root.jsx` | Session gate — renders the login screen or the tracker |
| `src/Login.jsx` | Email + password sign-in |
| `src/App.jsx` | The tracker: dashboard, applications table, calendar, dialogs |
| `src/supabase.js` | Supabase client |
| `src/nocturne.css` | Design system stylesheet (do not edit — upstream source) |
| `src/app.css` | App-level chrome and the responsive rules for phone widths |
| `scripts/gen-icons.mjs` | Generates the PWA icons; run after changing the mark |
