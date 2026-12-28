'use strict';
const assert = require('assert');
const SD = require('../public/sd-booking-window.js');

const now = Date.parse('2026-12-28T18:00:00Z'); // 10:00 AM PT

assert.strictEqual(SD.isSD('San Diego'), true);
assert.strictEqual(SD.isSD('4S Ranch Sports Park'), false);
assert.strictEqual(SD.isSD('Refine SD'), true);
assert.strictEqual(SD.isSD('Lenexa'), false);
assert.strictEqual(SD.isSD('Overland Park'), false);

// 6:00 PM PT the same day is within 24 hours of 10:00 AM PT.
assert.strictEqual(SD.shouldBlockPrivate('San Diego', '2026-12-28', '18:00', now), true);
// 11:00 AM PT the next day is more than 24 hours away.
assert.strictEqual(SD.shouldBlockPrivate('San Diego', '2026-12-29', '11:00', now), false);
// Kansas City is never blocked by this rule.
assert.strictEqual(SD.shouldBlockPrivate('Lenexa', '2026-12-28', '18:00', now), false);

assert.strictEqual(SD.shouldBlockGroup('San Diego', '2026-12-28', '18:00', 0, now), true);
assert.strictEqual(SD.shouldBlockGroup('San Diego', '2026-12-28', '18:00', 1, now), false);
assert.strictEqual(SD.shouldBlockGroup('Lenexa', '2026-12-28', '18:00', 0, now), false);

const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'public/sd-booking-window.js'), 'utf8');
assert.ok(!src.includes('coach is already scheduled'));
assert.ok(src.includes('return openBook.apply(this, arguments)'));

assert.ok(SD.message.includes('(785) 260-4474'));
assert.strictEqual(SD.phone, '+17852604474');
assert.strictEqual(SD.isWindowMessage(SD.message), true);

console.log('sd booking window checks passed');
