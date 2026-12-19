# DialledIn — browser extension

A toolbar button that logs the job advert you are looking at straight into
DialledIn, so applying and recording the application are one action instead of
two.

Click the target logo on any job page. The extension reads the advert, pulls
out the details, shows them for you to correct, and writes the row to the same
Supabase database the web app uses. It appears in DialledIn the next time you
open or refresh it.

## Installing it

Chrome, Edge, Brave and Arc all take the same steps.

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose this `extension` folder.
4. Pin the target icon to the toolbar so it is one click away.
5. Click it once and sign in with your DialledIn email and password. It stays
   signed in — the session refreshes itself.

There is no build step. The folder is plain HTML, CSS and ES modules; what is
on disk is what runs.

## What it does with a page

It tries three things, in descending order of trust:

1. **schema.org `JobPosting`** — most job boards and applicant tracking
   systems publish the title, employer, salary, location and closing date as
   structured data. Where it exists it is passed through as fact.
2. **The advert text** — the densest plausible content block on the page, with
   navigation, headers, footers and cookie banners stripped out. It reads
   every frame, because employers routinely embed Greenhouse, Lever or
   Workable in an iframe on their own careers page.
3. **Claude**, via the `analyse-jd` Edge Function — the same one the web app's
   paste box uses. That is deliberate: a job logged from the toolbar is read
   by exactly the same prompt and schema as one logged by hand, so the fields
   come out the same, including the dynamic **extra fields** for things with
   no column of their own (interview format, reference number, benefits,
   referral source).

Anything with no column in `applications` — location most obviously — is
written as an extra field, where the web app shows and edits it like any
other.

Two checks run while you look at the form, neither of which blocks you:

- **Sponsor register** — the company is looked up in your uploaded GOV.UK
  register through the same `search_sponsors` function the app uses, and the
  result is stored on the row.
- **Duplicates** — if the same link, or the same company and role, is already
  in the tracker, it says so. It does not stop you; re-applying is a real
  thing.

The row is saved with `source: 'logged'`, so it counts toward the daily quota
and the streak. `imported` stays reserved for history reconstructed after the
fact.

## Copy description

**Copy description** puts the advert on the clipboard ready to paste into
Claude, or any other assistant, to tailor a CV against it — instead of
selecting the page by hand and dragging through the furniture.

It is built from the form, not from the raw page, so corrections you have
just made are in what gets pasted. Key facts come first and the full advert
after, which means a paste that gets truncated still carries the part that
matters:

```
Compliance Coordinator — Rendall & Rittner
Salary: £40,000
Closing date: 2027-01-06
Contact: Priya Shah — careers@rendallandrittner.co.uk
Link: https://www.reed.co.uk/jobs/compliance-coordinator/57612032
Location: Wandsworth, London SW18
Hours: Mon–Fri 0900–1730
Reference: RR-57612032

My notes: Applied via Reed, mentioned the Wandsworth site.

In short: A site-based compliance role covering statutory inspections …

Right to work: Applicants must have the right to work in the UK; we are …

--- Full job description ---

COMPLIANCE COORDINATOR
…
```

The button appears twice: on the form, and again on the confirmation screen,
because tailoring a CV is what you tend to do straight after logging the
application — and by then the form is out of reach. It copies whether or not
you save, so it is also usable on a job you have only shortlisted.

## Permissions, and why each one

| Permission | Why |
| --- | --- |
| `activeTab` | Read the page **only** for the tab whose toolbar button you just clicked. This is why the extension does not ask to "read your data on all websites" — it has no standing access to anything. |
| `scripting` | Run the reader in that tab. |
| `storage` | Keep the signed-in session between clicks. |
| `srbhqgiiwzgaqpdhsita.supabase.co` | Talk to your database and the Edge Function. It is the only host the extension may contact. |

The publishable key in `config.js` is a public identifier, the same one the
web app ships. Row-level security is the gate and it is pinned to your user
ID. The session is kept in `chrome.storage.local`, which is the same trust
boundary as the web app's `localStorage`: readable by the extension, not by
any website. Signing out deletes it.

## Keeping it in step with the app

`config.js` duplicates the project URL and publishable key from
`src/supabase.js`. If either changes there, change it here too. The field
mapping in `popup.js` mirrors `toRow()` in `src/App.jsx` — a new column in
`applications` needs adding in both places.

## If something misfires

- **"Chrome will not let an extension read this tab"** — you are on a
  `chrome://` page or the Web Store. Open the advert itself.
- **"Not enough text on this page"** — usually a search results list rather
  than a single advert, or a page that has not finished loading. Open the
  advert and click again. **Fill it in myself** gives you the blank form with
  the URL already in it.
- **Wrong employer on an agency advert** — the prompt asks for the hiring
  employer rather than the recruiter, which is right far more often than not,
  but correct the field when it guesses wrong. Correcting the company
  re-runs the sponsor and duplicate checks.
