// Airwallex PaymentIntent status helpers. Credits and bookings are granted only after SUCCEEDED.
function intentOutcome(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'SUCCEEDED') return 'paid';
  if (s === 'CANCELLED') return 'cancelled';
  if (s === 'PENDING' || s === 'REQUIRES_CAPTURE' || s === 'REQUIRES_CUSTOMER_ACTION') return 'processing';
  return 'unpaid';
}
function canReuseIntent(status) {
  return /^REQUIRES_/.test(String(status || '').toUpperCase());
}
function isOpenIntent(status) {
  const o = intentOutcome(status);
  return o === 'processing' || canReuseIntent(status);
}
module.exports = { intentOutcome, canReuseIntent, isOpenIntent };
