'use strict';
const assert = require('assert');
const counts = require('../public/owner-schedule.js');

assert.strictEqual(counts.isActiveBooking({ status: 'Booked' }), true);
assert.strictEqual(counts.isActiveBooking({ status: 'Attended' }), true);
assert.strictEqual(counts.isActiveBooking({ status: 'Cancelled' }), false);
assert.strictEqual(counts.isActiveBooking({ status: 'Cancelled', cancel_reason: 'early_cancel' }), false);
assert.strictEqual(counts.isActiveBooking({ status: 'Booked', cancel_reason: 'early_cancel' }), false);
assert.strictEqual(counts.isActiveBooking({ status: 'late_cancel' }), false);

assert.strictEqual(counts.sessionCapacity(8), 8);
assert.strictEqual(counts.sessionCapacity(10), 10);
assert.strictEqual(counts.sessionCapacity(8, 12), 12);
assert.strictEqual(counts.fillLabel(0, 8), '0/8');
assert.strictEqual(counts.fillLabel(3, 8), '3/8');
assert.strictEqual(counts.fillLabel(2, 10), '2/10');

const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'public/owner-schedule.js'), 'utf8');
assert.ok(src.includes('it.fill'));
assert.ok(src.includes("it.kind === 'class'"));
assert.ok(src.includes('.os-item.k-private{border-left-color:#15803d}'));
assert.ok(src.includes('.os-item.k-request{border-left-color:#dc2626'));
assert.ok(src.includes('.os-item.k-private .os-tag{background:#e8f8ee;color:#166534}'));
assert.ok(src.includes('.os-item.k-request .os-tag{background:#fee2e2;color:#b91c1c}'));
assert.ok(!src.includes('#7c3aed'));
assert.ok(!src.includes('#6d28d9'));
assert.ok(src.includes('>Approve</button>'));
assert.ok(src.includes('>Offer a time</button>'));
assert.ok(src.includes('>Decline</button>'));
assert.ok(src.includes('.os-day h2{font-size:16px;font-weight:800'));
assert.ok(src.includes('os-req-top'));
assert.ok(src.includes('flex-wrap:wrap'));
assert.ok(src.includes('inset 0 0 0 2px'));

const app = require('fs').readFileSync(require('path').join(__dirname, '..', 'public/index.html'), 'utf8');
assert.ok(app.includes("onclick=\"lrApprove('${jsa(r.id)}')\">Approve</button>"));
assert.ok(app.includes('async function lrApprove(id){return lrOffer(id,\'approve\');}'));
assert.ok(app.includes("rb_lr_staff_offer"));
assert.ok(app.includes("approving?'Approve request'"));

function approveSlot(request) {
  const w = (request.windows || [])[0] || {};
  return { date: w.date || '', start: w.from || '', location: request.location || '', coach: request.coach_pref || '' };
}
const sd = approveSlot({ location: 'San Diego - Refine SD', coach_pref: 'Kaden Lewis', windows: [{ date: '2026-12-29', from: '16:00', to: '17:00' }] });
const kc = approveSlot({ location: 'Lenexa - Refine KC', coach_pref: '', windows: [{ date: '2026-12-30', from: '10:00', to: '11:00' }] });
assert.deepStrictEqual(sd, { date: '2026-12-29', start: '16:00', location: 'San Diego - Refine SD', coach: 'Kaden Lewis' });
assert.deepStrictEqual(kc, { date: '2026-12-30', start: '10:00', location: 'Lenexa - Refine KC', coach: '' });
console.log('owner schedule count checks passed');
