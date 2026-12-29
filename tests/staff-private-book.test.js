'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const sql = fs.readFileSync(path.join(root, 'database/staff-book-private.sql'), 'utf8');
const down = fs.readFileSync(path.join(root, 'database/staff-book-private.down.sql'), 'utf8');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const client = fs.readFileSync(path.join(root, 'public/client.html'), 'utf8');

function testSqlIsStaffOnlyAndKeepsClientRules() {
  assert.match(sql, /if not public\.clive_is_staff\(\)/);
  assert.match(sql, /p_override_availability boolean default false/);
  assert.match(sql, /grant execute on function public\.staff_book_private/);
  assert.match(sql, /Overlapping non-cancelled appointments/);
  assert.match(sql, /credit_ledger/);
  assert.match(sql, /credits_remaining = credits_remaining - 1/);
  assert.doesNotMatch(sql, /create or replace function public\.clive_book_private/);
  assert.doesNotMatch(sql, /create or replace function public\.rb_private_slot_check/);
  assert.doesNotMatch(sql, /create or replace function public\.rb_book_private_core/);
  assert.match(down, /drop function if exists public\.staff_book_private/);
}

function testStaffScheduleHasOverrideUi() {
  assert.match(html, /function staffBookPrivate/);
  assert.match(html, /id="sp_override"/);
  assert.match(html, /staff_book_private/);
  assert.match(html, /p_override_availability/);
  assert.match(html, /＋ Private Lesson/);
  assert.match(html, /staffBookPrivate\(\{date:/);
}

function testClientBookingPathUnchanged() {
  assert.match(html, /await rbRpc\('clive_book_private',bargs\)/);
  assert.doesNotMatch(client, /staff_book_private/);
  assert.doesNotMatch(client, /p_override_availability/);
}

const tests = [
  testSqlIsStaffOnlyAndKeepsClientRules,
  testStaffScheduleHasOverrideUi,
  testClientBookingPathUnchanged
];
tests.forEach(fn => fn());
console.log('staff-private-book tests passed:', tests.length);
