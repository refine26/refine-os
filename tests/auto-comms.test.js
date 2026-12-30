'use strict';
// Auto-comms stays default-OFF and never sends real mail in this suite.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const mail = require(path.join(__dirname, '..', 'netlify/lib/auto-comms-mail.js'));

function testDefaultsOff() {
  assert.strictEqual(mail.DEFAULTS.master_enabled, false);
  assert.strictEqual(mail.DEFAULTS.reminders_enabled, false);
  assert.strictEqual(mail.DEFAULTS.low_credit_enabled, false);
  const sql = fs.readFileSync(path.join(__dirname, '..', 'database/auto-comms-setup.sql'), 'utf8');
  assert.ok(/master_enabled boolean not null default false/.test(sql));
  assert.ok(/ADDITIVE ONLY/.test(sql));
  assert.ok(!/drop table/i.test(sql));
  assert.ok(!/delete from/i.test(sql));
}

function testBrandedTemplates() {
  const reminder = mail.renderEmail({
    kind: 'reminder',
    subject: mail.DEFAULTS.reminder_subject,
    body: mail.DEFAULTS.reminder_body,
    recipient: { first_name: 'Alex', last_name: 'Rivera', location: 'San Diego - Refine SD' },
    extra: { session_name: 'Group Technical', session_when: 'Tomorrow · 5:00 PM PT', session_location: '4S Ranch', session_coach: 'Coach' }
  });
  assert.ok(reminder.subject.includes('Alex'));
  assert.ok(reminder.html.includes('Refine Soccer Training'));
  assert.ok(reminder.html.includes('https://booking.refinesoccer.com/logo.png'));
  assert.ok(reminder.html.includes('background:#0A0B0D') || reminder.html.includes('background:#0A0B0D'));
  assert.ok(reminder.html.includes('Tomorrow'));
  assert.ok(!/Refine Soccer Training SD/.test(reminder.html));
  assert.ok(!/Proteus/.test(reminder.html));

  const missing = mail.renderEmail({
    kind: 'low_credit',
    subject: mail.DEFAULTS.low_credit_subject,
    body: mail.DEFAULTS.low_credit_body,
    recipient: { first_name: '', last_name: '', credits: 1 },
    extra: { credits: 1, promo_code: 'NEWYEAR10', promo_blurb: '10% off' }
  });
  assert.ok(missing.html.includes('Hi Refine Family'));
  assert.ok(missing.html.includes('NEWYEAR10'));
}

function testFunctionGuards() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'netlify/functions/auto-comms.js'), 'utf8');
  assert.ok(src.includes('master_enabled'));
  assert.ok(src.includes('paused_prelaunch'));
  assert.ok(src.includes('dry_run'));
  assert.ok(src.includes('recipientAllowed'));
  assert.ok(src.includes("r.region === 'SD'"));
  assert.ok(!src.includes("region === 'KC'"));
  assert.ok(!src.includes('Lenexa - Refine KC'));
  assert.ok(/check \(region = 'SD'\)/.test(fs.readFileSync(path.join(__dirname, '..', 'database/auto-comms-setup.sql'), 'utf8')));
  const toml = fs.readFileSync(path.join(__dirname, '..', 'netlify.toml'), 'utf8');
  assert.ok(toml.includes('[functions."auto-comms"]'));
}

const tests = [
  ['defaults stay off and SQL is additive', testDefaultsOff],
  ['templates stay branded and location-safe', testBrandedTemplates],
  ['function and schedule stay gated', testFunctionGuards]
];
let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok  ' + name); }
  catch (e) { failed++; console.error('FAIL  ' + name); console.error(e && e.stack || e); }
}
if (failed) { console.error('\n' + failed + ' failed'); process.exit(1); }
console.log('\n' + tests.length + ' passed');
