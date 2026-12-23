'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');

function testStaffPlusUi() {
  const plus = fs.readFileSync(path.join(ROOT, 'public/staff-plus.js'), 'utf8');
  const page = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  assert.ok(plus.includes('KR.renderStaffDash'));
  assert.ok(plus.includes('Export CSV'));
  assert.ok(plus.includes('This week'));
  assert.ok(plus.includes('Last week'));
  assert.ok(plus.includes('This month'));
  assert.ok(plus.includes('staffLock'));
  assert.ok(plus.includes('Master switch is OFF'));
  assert.ok(plus.includes('Preview who would be emailed today'));
  assert.ok(plus.includes('Send test to me'));
  assert.ok(page.includes('staff-plus.js?v=kr1630-7'));
  assert.ok(page.includes('data-mod="staffdash"'));
  assert.ok(page.includes('data-mod="autocomms"'));
  assert.ok(page.includes('placeholder="NEWYEAR10"'));
  assert.ok(page.includes('Have a code?'));
  assert.ok(plus.includes('San Diego only'));
  assert.ok(!plus.includes('Kansas City'));
  assert.ok(!plus.includes('value="KC"'));
  assert.ok(!/Refine Soccer Training SD/.test(plus));
  assert.ok(!/Proteus/.test(plus + page));
}

testStaffPlusUi();
console.log('ok  staff plus UI strings');
console.log('\n1 passed');
