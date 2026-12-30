'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const RP = require('../public/roster-profile.js');

const staff = { clientLogin: false, coach: false, view: 'staff', staffView: true };
const client = { clientLogin: true, coach: false, view: 'client', staffView: false };
const coach = { clientLogin: false, coach: true, view: 'coach', staffView: false };

assert.strictEqual(RP.isSD('San Diego - Refine SD'), true);
assert.strictEqual(RP.isSD('Lenexa - Refine KC'), false);
assert.strictEqual(RP.isSD('Overland Park - Refine KC'), false);

assert.strictEqual(RP.staffCanOpenProfiles(staff), true);
assert.strictEqual(RP.staffCanOpenProfiles(client), false);
assert.strictEqual(RP.staffCanOpenProfiles(coach), false);

assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-lucas', loc: 'San Diego - Refine SD', staff: staff }), true);
assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-lucas', loc: 'Lenexa - Refine KC', staff: staff }), false);
assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-lucas', loc: 'San Diego - Refine SD', staff: client }), false);
assert.strictEqual(RP.canLinkPlayer({ clientId: '', loc: 'San Diego - Refine SD', staff: staff }), false);
assert.strictEqual(RP.canLinkPlayer({ clientId: 'c-other', loc: 'San Diego - Refine SD', staff: staff }), true);

const html = RP.label('c-lucas', 'Lucas Vazquez', 'San Diego - Refine SD', { kind: 'class', id: 'dbc1', date: '2026-12-31' });
assert.ok(html.includes('rp-name'));
assert.ok(html.includes("RosterProfile.open('c-lucas'"));
assert.ok(html.includes('Lucas Vazquez'));
assert.ok(!html.includes("RosterProfile.open('Lucas"));
assert.ok(!html.includes('{'));
assert.ok(!html.includes('"kind"'));

const kc = RP.label('c-kc', 'Alex KC', 'Lenexa - Refine KC', { kind: 'class', id: 'dbc2', date: '2026-12-31' });
assert.strictEqual(kc, 'Alex KC');
assert.ok(!kc.includes('rp-name'));

const xss = RP.label('c-x', '<img src=x onerror=alert(1)>', 'San Diego - Refine SD', { kind: 'class' });
assert.ok(!xss.includes('<img'));
assert.ok(xss.includes('&lt;img'));

const app = fs.readFileSync(path.join(__dirname, '..', 'public/index.html'), 'utf8');
const ops = fs.readFileSync(path.join(__dirname, '..', 'public/staff-ops.js'), 'utf8');
const owner = fs.readFileSync(path.join(__dirname, '..', 'public/owner-schedule.js'), 'utf8');
const clientHtml = fs.readFileSync(path.join(__dirname, '..', 'public/client.html'), 'utf8');

assert.ok(app.includes('roster-profile.js'));
assert.ok(app.includes('rosterPlayerLabel(b.client_id,b.client_name'));
assert.ok(app.includes("rosterPlayerLabel(a.client_id,a.client_name,a.location||''"));
assert.ok(app.includes('rosterPlayerLabel(w.client_id,w.client_name'));
assert.ok(app.includes("markAttendance('${b.id}','Attended'"));
assert.ok(app.includes("cancelBooking('${b.id}'"));
assert.ok(ops.includes("rosterPlayerLabel(r.client_id,r.client_name||'',loc||''"));
assert.ok(ops.includes("KR.ciAct"));
assert.ok(owner.includes("openEventDetail"));
assert.ok(owner.includes("apptDetail"));
assert.ok(!clientHtml.includes('roster-profile.js'));
assert.ok(!clientHtml.includes('RosterProfile'));

console.log('roster profile link checks passed');
