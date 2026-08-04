# Pursuit

A single-user job application tracker. Logs applications with AI-assisted
extraction from pasted job descriptions, checks each company against the GOV.UK
register of licensed visa sponsors, and enforces a daily quota of 6 applications
on weekdays with streak tracking and reminder nudges.

Live at **https://tentres.github.io/pursuit/** — installable to a phone home
screen as a PWA.

## Stack

- **Vite + React** — static single-page app, no server of its own.
- **Supabase** — Postgres, auth, and Edge Functions (project `srbhqgiiwzgaqpdhsita`).
- **Nocturne** — the design system. `src/nocturne.css` is used verbatim; every
  colour, space, radius and shadow comes from its variables and classes.
- **Phosphor icons** (regular weight), bundled locally.

## Local development

```bash
npm install
npm run dev
```

The dev server serves the app under `/pursuit/` to match the production base
path, so open http://localhost:5173/pursuit/.

`npm run build` produces `dist/`; `npm run lint` runs oxlint.

## Deployment

Pushing to `main` triggers `.github/workflows/deploy.yml`, which builds and
publishes `dist/` to GitHub Pages. Pages must be set to **Source: GitHub
Actions** in the repository settings.

`vite.config.js` sets `base: '/pursuit/'` — this must match the repository name,
or the published assets will 404.

## Data and access

The Supabase publishable key in `src/supabase.js` is intentionally committed:
it is the client-side key, and row-level security is what actually guards the
data. Every table is restricted to `authenticated`, so a valid session is
required to read or write anything. The service-role key is never used in this
repository.

Applications and settings are cached in `localStorage`, so the app still renders
its last known state when Supabase is unreachable — it shows "Offline — local
only" in that case. Signing out clears the cache.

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
