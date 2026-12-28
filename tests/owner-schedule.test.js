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
console.log('owner schedule count checks passed');
