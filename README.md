# Refine OS — developer handoff

A self-contained booking/CRM platform for Refine Soccer Training. No build step — it's a
static single-file app plus Node serverless functions.

## Stack
- **Frontend:** `index.html` — vanilla JavaScript + CSS, no framework, no bundler. Edit the file directly.
- **PWA:** `manifest.webmanifest`, `sw.js`, `icon-*.png`.
- **Backend:** Supabase (Postgres + Auth + Row Level Security + Realtime). The browser talks to it
  via the Supabase JS client (CDN). Connection = two constants near the bottom of `index.html`:
  `SB_URL` and `SB_KEY` (the public anon/publishable key — safe in the browser).
- **Serverless (Netlify Functions, Node):** `netlify/functions/*.js`
  - `send-email.js` (Resend), `send-sms.js` (Twilio), `send-push.js` (web-push/VAPID)
  - `wl-proxy.js` (WellnessLiving read-only API proxy)
  - `charge-memberships.js`, `review-requests.js`, `nudges.js`, `weekly-summary.js` (scheduled)
  - schedules/config in `netlify.toml`
- **Hosting:** Netlify.
- **Integrations:** Resend (email), Twilio (SMS), Web Push, WellnessLiving API, Airwallex/Stripe (payments, test mode).

## Run locally (no compile)
    npx serve .            # or: python3 -m http.server 8000
Open the printed URL. (The serverless functions only run on Netlify, or via `netlify dev`.)

## Deploy
- Drag this folder onto Netlify Drop, **or** connect a Git repo, **or** `netlify deploy --prod`.
- `publish = "."` and `functions = "netlify/functions"` are set in `netlify.toml`.

## Database
- `database/` holds the SQL. Run them in the Supabase project's SQL Editor.
- Start with the base/schema files, then the feature files (memberships, rewards, waitlist,
  custom-forms, push, reviews, etc.).
- **Run `phase0-security-setup.sql` LAST.** It is the authoritative RLS file and
  supersedes `rls-hardening-setup.sql`, `client-logins-setup.sql` and `viewer-setup.sql`
  (don't run those three after it). It makes staff an explicit allow-list (default-deny),
  drops the lingering permissive policies, and covers waitlist/app_state.
  After running it, open Supabase → Advisors → Security Advisor and confirm no warnings.
- **Add staff logins:** owners go in `app_admins` (seeded with the 2 owner emails);
  every other staff member (manager, front desk) must be added to `app_staff`, or their
  account will have no access. `insert into app_staff(email,role) values ('x@y.com','front_desk');`

## Environment variables (Netlify → Site settings → Environment variables)
Secrets live here, never in the code:
- `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE` (functions)
- `RESEND_API_KEY`, `EMAIL_FROM` (email)
- `TWILIO_SID`, `TWILIO_TOKEN`, `TWILIO_FROM` (SMS)
- `VAPID_PUBLIC`, `VAPID_PRIVATE`, `VAPID_SUBJECT` (push)
- `WL_CLIENT_ID`, `WL_CLIENT_SECRET`, `WL_BUSINESS`, `WL_LOCATION`, `WL_REGION`, `WL_UID` (WellnessLiving)
- Pre-launch safety switches (keep UNSET until go-live): `EMAILS_LIVE`, `BILLING_LIVE`
  (optional `EMAIL_TEST_TO` / `SMS_TEST_TO` route all messages to you for safe testing)
- Auth hardening (optional): `INTERNAL_SECRET` (shared secret so trusted server-to-server
  calls can bypass the user-JWT check) and `ALLOWED_ORIGINS` (comma-separated CORS allow-list;
  defaults to your refinesoccer.com / netlify.app origins)

The browser app's `SB_URL` / `SB_KEY` must also be filled into `index.html` itself (not just Netlify).

## Security status (audited)
Fixed in this build:
- **XSS hardened** — added `jsa()` (JS-string-safe encoder) and applied it to all inline-handler
  arguments, so a malicious client/coach name can't break out of an `onclick` and run script in a
  staff session. (`esc()` also now escapes `'` and backtick for HTML-text contexts.)
- **calendar-feed.js** — the `c`/`coach` id is now validated as a UUID before it's used in the
  service-role query (prevents PostgREST filter injection).

Confirmed safe:
- No secrets in the browser bundle — only `SB_URL`, the public anon key, and `VAPID_PUBLIC`.
- All serverless functions read secrets from `process.env` only.
- `send-email` / `send-sms` honor `EMAILS_LIVE`; `charge-memberships` honors `BILLING_LIVE`
  (so nothing reaches real clients or charges cards until those are set).
- Async render guards (`RENDER_GEN`/`renderStale`) in place; main script passes `node --check`.

### Phase 0 security (Grok report items #1–#6) — DONE in this build
- **#1 default-deny roles** — `is_staff()` is now an explicit allow-list (owners in `app_admins`,
  staff in `app_staff`). A stranded sign-up or the demo viewer is no longer treated as staff.
  The app shows a "No access yet" screen for a signed-in user with no role.
- **#2 auth on serverless functions** — `send-email`, `send-sms`, `send-push`, `wl-proxy` and
  `create-payment-intent` now verify the caller's Supabase JWT (shared `_auth.js`). Email/SMS/
  WL are staff-only; push is scoped to the caller's own client; payment-intent requires login and
  has an origin allow-list instead of `CORS:*`. The browser attaches the token automatically
  (fetch wrapper in `index.html`). Scheduled jobs send directly and are unaffected.
- **#3 RLS finished** — `phase0-security-setup.sql` drops every lingering permissive policy and
  re-creates clean staff/client/coach/viewer policies on all ~30 tables, including the 6 that were
  missed (transactions, client_notes, client_forms, web_leads, waitlist, points_log) plus app_state.
- **#6 XSS** — fixed earlier (`jsa()` on handler args; `esc()` escapes quotes/backtick).
- **#5 foundations** — `booked_count()` (correct capacity regardless of role) and a unique index
  that blocks duplicate bookings. (App still needs to call `booked_count` for its capacity display.)

### Still to do (later phases)
- **#4 money/credits server-side** — clients can no longer *write* transactions, points, memberships
  or edit gift cards (blocked by RLS now), but legitimate credit grants and the real card charge in
  `charge-memberships.js` are still browser-driven / stubbed. Move these to a server RPC before
  `BILLING_LIVE=true`.
- **#5 app wiring** — point the booking UI's capacity check at `booked_count()` and make the
  credit-subtract + booking-insert atomic (a `book_class` RPC).
- Two-location schema, time zones, per-location branding, account deletion — Phases 1–4.

## Notes
- `node_modules/` is included only because `web-push` is bundled for the push function.
- There is no package build/transpile; `package.json` just declares the function dependency.
