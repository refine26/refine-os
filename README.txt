Refine OS — Prototype (CRM + Booking + Store + Client Portal + Dashboard/Reports/Setup)

=====================================================================
A) JUST A PROTOTYPE LINK FOR KYLE (no payments) — 1 minute
=====================================================================
1. Go to https://app.netlify.com/drop
2. Drag this ENTIRE "refine-os-deploy" folder onto the page.
3. Netlify gives you a live link — send it to Kyle.
The Airwallex checkout runs in SIMULATED test mode (no real charges) until you add keys (section B).

=====================================================================
B) TURN ON REAL AIRWALLEX SANDBOX PAYMENTS
=====================================================================
This folder includes a Netlify Function that creates Airwallex PaymentIntents
server-side (your API key is never exposed to the browser).

1. Create a free Netlify account and a new site from this folder
   (drag-drop works, or connect a Git repo for auto-deploys).
2. In Netlify: Site settings -> Environment variables, add:
       AIRWALLEX_CLIENT_ID = <your Airwallex DEMO client id>
       AIRWALLEX_API_KEY   = <your Airwallex DEMO api key>
       AIRWALLEX_ENV       = demo
   (Get DEMO keys from the Airwallex demo dashboard: Account settings -> API keys.)
3. Redeploy. The checkout will automatically switch from the simulated form
   to the real Airwallex Drop-in element and create real sandbox transactions
   you can see in your Airwallex demo dashboard.

Files:
  index.html                                  the app (frontend)
  netlify/functions/create-payment-intent.js  the secure backend endpoint
  netlify.toml                                Netlify config (functions dir)
  .env.example                                which env vars to set

NOTES
- Prototype uses SAMPLE data only (no real client info).
- Each viewer gets their own local copy (edits don't sync yet — real backend comes later).
- Reset sample data in the browser console with:  resetCRM()
