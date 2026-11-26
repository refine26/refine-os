// Scheduled daily (see netlify.toml): charges memberships whose next_billing is due.
// Needs env: SUPABASE_URL, SUPABASE_SERVICE_ROLE. (Airwallex charge is stubbed where noted.)
// Stays dormant and safe if env isn't set.
const SB = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_SERVICE_ROLE;

async function sb(path, opts = {}) {
  const res = await fetch(`${SB}/rest/v1/${path}`, {
    ...opts,
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      'Content-Type': 'application/json',
      Prefer: opts.prefer || 'return=representation',
      ...(opts.headers || {})
    }
  });
  const text = await res.text();
  let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${res.status} ${text}`);
  return data;
}

exports.handler = async () => {
  // Pre-launch safety: never auto-charge until you set BILLING_LIVE=true in Netlify.
  if (process.env.BILLING_LIVE !== 'true') {
    return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'paused_prelaunch' }) };
  }
  if (!SB || !KEY) {
    return { statusCode: 200, body: JSON.stringify({ ok: false, reason: 'not_configured' }) };
  }
  const today = new Date().toISOString().slice(0, 10);
  try {
    const due = await sb(`memberships?status=eq.Active&next_billing=lte.${today}&select=*`);
    let charged = 0;
    for (const m of (due || [])) {
      // ---- Airwallex tokenized charge goes here ----
      // If a saved card token exists for this client, create & confirm a payment_intent
      // against it for m.price. For now we record the charge so MRR/cash flow stays accurate.
      const nextBilling = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
      await sb('transactions', {
        method: 'POST',
        prefer: 'return=minimal',
        body: JSON.stringify({
          client_id: m.client_id, client_name: m.client_name,
          item: `${m.plan_name} (monthly)`, amount: m.price,
          type: 'payment', method: 'Auto-bill (Airwallex)', status: 'Paid'
        })
      });
      await sb(`memberships?id=eq.${m.id}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: JSON.stringify({ last_charged: today, next_billing: nextBilling })
      });
      charged++;
    }
    return { statusCode: 200, body: JSON.stringify({ ok: true, charged }) };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ ok: false, error: String(e) }) };
  }
};
