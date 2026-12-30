'use strict';
const assert = require('assert');
const path = require('path');
const M = require(path.join(__dirname, '..', 'public/broadcast-merge.js'));

function testParentGreetingFallback() {
  assert.strictEqual(M.parentGreeting({ last_name: 'Rivera' }), 'Hi Mr./Mrs. Rivera');
  assert.strictEqual(M.parentGreeting({ first_name: 'Alex' }), 'Hi Refine Family');
  assert.strictEqual(M.parentGreeting({}), 'Hi Refine Family');
}

function testApplyTags() {
  const rec = { first_name: 'Alex', last_name: 'Rivera', email: 'alex@example.com', location: 'San Diego - Refine SD', credits: 1 };
  const out = M.apply('{{parent_greeting}}, {{first_name}} {{last_name}} · {{location}} · {{credits}}', rec);
  assert.strictEqual(out, 'Hi Mr./Mrs. Rivera, Alex Rivera · San Diego · 1');
  const missing = M.apply('{{parent_greeting}} {{first_name}}', {});
  assert.strictEqual(missing, 'Hi Refine Family there');
}

function testHasTagsAndSample() {
  assert.ok(M.hasTags('Hello {{first_name}}'));
  assert.ok(!M.hasTags('Hello families'));
  const sample = M.sampleRecipient([{ email: 'x@y.com' }, { first_name: 'Sam', last_name: 'Lee', name: 'Sam Lee' }]);
  assert.strictEqual(sample.first_name, 'Sam');
}

function testRegionSplit() {
  assert.strictEqual(M.regionOf('San Diego - Refine SD'), 'SD');
  assert.strictEqual(M.regionOf('Lenexa - Refine KC'), 'KC');
  assert.strictEqual(M.locationLabel('Overland Park'), 'Kansas City');
}

const tests = [
  ['parent greeting fallback', testParentGreetingFallback],
  ['applies merge tags', testApplyTags],
  ['detects tags and picks a named sample', testHasTagsAndSample],
  ['keeps SD and KC labels separate', testRegionSplit]
];
let failed = 0;
for (const [name, fn] of tests) {
  try { fn(); console.log('ok  ' + name); }
  catch (e) { failed++; console.error('FAIL  ' + name); console.error(e && e.stack || e); }
}
if (failed) { console.error('\n' + failed + ' failed'); process.exit(1); }
console.log('\n' + tests.length + ' passed');
