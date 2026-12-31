'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const RP = require('../public/roster-profile.js');

const staff = { clientLogin: false, coachLocked: false, view: 'staff', staffView: true };
const ownerWhoAlsoCoaches = { clientLogin: false, coachLocked: true, view: 'staff', staffView: true };
const client = { clientLogin: true, coachLocked: false, view: 'client', staffView: false };
const coach = { clientLogin: false, coachLocked: true, view: 'coach', staffView: false };

assert.strictEqual(RP.isSD('San Diego - Refine SD'), true);
assert.strictEqual(RP.isSD('Lenexa - Refine KC'), false);

assert.strictEqual(RP.staffCanOpenProfiles(staff), true);
assert.strictEqual(RP.staffCanOpenProfiles(ownerWhoAlsoCoaches), true);
assert.strictEqual(RP.staffCanOpenProfiles(client), false);
assert.strictEqual(RP.staffCanOpenProfiles(coach), false);

assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-jordan', loc: 'San Diego - Refine SD', staff: staff }), true);
assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-jordan', loc: 'San Diego - Refine SD', staff: ownerWhoAlsoCoaches }), true);
assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-jordan', loc: 'Lenexa - Refine KC', staff: staff }), true);
assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-alex', loc: 'Overland Park - Refine KC', staff: staff }), true);
assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-jordan', loc: 'San Diego - Refine SD', staff: client }), false);
assert.strictEqual(RP.canLinkPlayer({ clientId: '', loc: 'San Diego - Refine SD', staff: staff }), false);

assert.strictEqual(RP.sessionLoc({ loc: 'San Diego - Refine SD' }), 'San Diego - Refine SD');
assert.strictEqual(RP.sessionLoc({ location: 'San Diego - Refine SD' }), 'San Diego - Refine SD');

const html = RP.label('c-jordan', 'Jordan Hale', 'San Diego - Refine SD', { kind: 'class', id: 'dbc1', date: '2026-12-31' });
assert.ok(html.includes('rp-name'));
assert.ok(html.includes('rp-ico'));
assert.ok(html.includes('rp-chev'));
assert.ok(html.includes("RosterProfile.open('c-jordan'"));
assert.ok(html.includes('Jordan Hale'));
assert.ok(!html.includes("RosterProfile.open('Jordan"));
assert.ok(!html.includes('{'));

const kc = RP.label('c-kc', 'Alex Rivera', 'Lenexa - Refine KC', { kind: 'class', id: 'dbc2', date: '2026-12-31' });
assert.ok(kc.includes('rp-name'));
assert.ok(kc.includes("RosterProfile.open('c-kc'"));
assert.ok(kc.includes('Alex Rivera'));
assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-alex', loc: 'Lenexa - Refine KC', staff: client }), false);

const xss = RP.label('c-x', '<img src=x onerror=alert(1)>', 'San Diego - Refine SD', { kind: 'class' });
assert.ok(!xss.includes('<img'));
assert.ok(xss.includes('&lt;img'));

const app = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
const ops = fs.readFileSync(path.join(__dirname, '..', 'public/staff-ops.js'), 'utf8');
const owner = fs.readFileSync(path.join(__dirname, '..', 'public/owner-schedule.js'), 'utf8');
const clientHtml = fs.readFileSync(path.join(__dirname, '..', 'public/client.html'), 'utf8');

assert.ok(app.includes('roster-profile.js?v=rp3'));
assert.ok(fs.readFileSync(path.join(__dirname, '..', 'public/roster-profile.js'), 'utf8').includes('rp-close'));
assert.ok(app.includes('staff-ops.js?v=kr1630-6'));
assert.ok(app.includes('rosterPlayerLabel(b.client_id,b.client_name'));
assert.ok(app.includes("rosterPlayerLabel(a.client_id,a.client_name,a.location||''"));
assert.ok(app.includes('rosterPlayerLabel(w.client_id,w.client_name'));
assert.ok(app.includes("markAttendance('${b.id}','Attended'"));
assert.ok(app.includes("cancelBooking('${b.id}'"));
assert.ok(app.includes("rosterPlayerLabel(c.id,nameOf(c),e.loc||e.location||''"), 'legacy roster uses the same profile chips');
assert.ok(ops.includes("rosterPlayerLabel(r.client_id,r.client_name||'',loc||''"));
assert.ok(ops.includes("KR.ciRow('b',b,e.loc)"));
assert.ok(ops.includes("KR.ciRow('a',a,a.location)"));
assert.ok(owner.includes('openEventDetail'));
assert.ok(owner.includes('apptDetail'));
assert.ok(!clientHtml.includes('roster-profile.js'));
assert.ok(!app.includes('Lucas Vazquez'));
assert.ok(!fs.readFileSync(path.join(__dirname, 'preview-roster-profile.html'), 'utf8').includes('Lucas Vazquez'));

console.log('roster profile link checks passed');
