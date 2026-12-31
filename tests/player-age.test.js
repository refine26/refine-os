'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const PA = require('../public/player-age.js');

const now = new Date(2026, 11, 31); // Dec 31, 2026 local

assert.strictEqual(PA.isSD('San Diego - Refine SD'), true);
assert.strictEqual(PA.isSD('Lenexa - Refine KC'), false);
assert.strictEqual(PA.isSD(''), false);

assert.strictEqual(PA.toISODate('2014-07-15'), '2014-07-15');
assert.strictEqual(PA.toISODate('Jul 15, 2014'), '2014-07-15');
assert.strictEqual(PA.toISODate('Jul 5, 2014'), '2014-07-05');
assert.strictEqual(PA.toISODate('07/15/2014'), '2014-07-15');
assert.strictEqual(PA.parseDob(''), null);

assert.strictEqual(PA.ageYears('2014-07-15', now), 12);
assert.strictEqual(PA.ageYears('Jul 15, 2014', now), 12);
assert.strictEqual(PA.ageYears('2014-12-31', now), 12);
assert.strictEqual(PA.ageYears('2015-01-01', now), 11);
assert.strictEqual(PA.ageYears('', now), null);

assert.strictEqual(PA.validateDob('2014-07-15', now), '');
assert.ok(PA.validateDob('', now));
assert.ok(PA.validateDob('2027-01-01', now));

assert.match(PA.staffAgeHTML({ location: 'San Diego - Refine SD', dob: 'Jul 15, 2014' }), /Age 12/);
assert.match(PA.staffAgeHTML({ location: 'San Diego - Refine SD', dob: '' }), /Age not on file/);
assert.match(PA.staffAgeHTML({ location: 'Lenexa - Refine KC', dob: 'Jul 15, 2014' }), /Age 12/);
assert.match(PA.staffAgeHTML({ location: 'Lenexa - Refine KC', dob: '' }), /Age not on file/);
assert.strictEqual(PA.coachAgeText({ location: 'San Diego - Refine SD', dob: '2014-07-15' }), 'Age ' + PA.ageYears('2014-07-15'));
assert.strictEqual(PA.coachAgeText({ location: 'Overland Park - Refine KC', dob: 'Jul 15, 2014' }), 'Age ' + PA.ageYears('Jul 15, 2014'));
assert.strictEqual(PA.coachAgeText({ location: 'Lenexa - Refine KC', dob: '' }), 'Age not on file');
assert.strictEqual(PA.locationForSignup('SD'), 'San Diego - Refine SD');
assert.strictEqual(PA.locationForSignup('KC'), 'Kansas City');
assert.deepStrictEqual(PA.playerNameFromSignup({ who: 'child', first: 'Jordan', last: 'Hale', playerFirst: 'Riley', playerLast: 'Hale' }), { first: 'Riley', last: 'Hale' });
assert.deepStrictEqual(PA.playerNameFromSignup({ who: 'self', first: 'Riley', last: 'Hale' }), { first: 'Riley', last: 'Hale' });
assert.deepStrictEqual(PA.parentContactFromSignup({ who: 'child', first: 'Jordan', last: 'Hale', phone: '913-555-0100', email: 'jordan.hale.sample@example.com' }), { first: 'Jordan', last: 'Hale', phone: '913-555-0100', email: 'jordan.hale.sample@example.com' });
assert.strictEqual(PA.parentContactFromSignup({ who: 'self', first: 'Riley' }), null);
assert.strictEqual(PA.greetingName({ first_name: 'Riley', parent_first_name: 'Jordan' }), 'Jordan');
assert.strictEqual(PA.greetingName({ first_name: 'Riley' }), 'Riley');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const coach = fs.readFileSync(path.join(root, 'public/coach-app.js'), 'utf8');
const sql = fs.readFileSync(path.join(root, 'database/sd-player-dob.sql'), 'utf8');
const down = fs.readFileSync(path.join(root, 'database/sd-player-dob.down.sql'), 'utf8');
const src = fs.readFileSync(path.join(root, 'public/player-age.js'), 'utf8');

assert.match(html, /player-age\.js/);
assert.match(src, /Player date of birth/);
assert.match(src, /Kansas City/);
assert.match(src, /Choose Kansas City or San Diego/);
assert.match(src, /d\.loc !== 'SD' && d\.loc !== 'KC'/);
assert.doesNotMatch(src, /Kansas City \(default\)/);
assert.match(coach, /PlayerAge/);
assert.match(coach, /agePill/);
assert.doesNotMatch(coach, /PlayerAge\.isSD/);
assert.match(sql, /San Diego and Kansas City/);
assert.match(sql, /p_dob text default null/);
assert.match(sql, /Never overwrite an existing DOB/);
assert.match(sql, /parent_first_name/);
assert.match(sql, /quote_nullable/);
assert.doesNotMatch(sql, /and coalesce\(v,''\) <> ''/);
assert.match(sql, /filled',true/);
assert.match(sql, /'created',false,'client'/);
assert.match(down, /drop column if exists parent_first_name/);
assert.match(sql, /Never overwrites a name/);
assert.match(down, /rb_ensure_my_client\(\s*p_first text default null,\s*p_last text default null,\s*p_phone text default null/);
assert.match(down, /drop function if exists public\.rb_ensure_my_client\(text, text, text, text, text\)/);

console.log('player-age tests passed');
