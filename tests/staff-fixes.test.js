'use strict';
const assert = require('assert');
const SF = require('../public/staff-fixes.js');

function testLastSessionIgnoresCancelledAndFuture() {
  const last = SF.lastSessionDate([
    { date: '2026-12-26', status: 'Cancelled' },
    { date: '2026-12-21', status: 'Attended' },
    { date: '2026-12-28', status: 'Booked' },
    { date: '2027-01-09', status: 'Booked' }
  ], '2026-12-28');
  assert.strictEqual(last, '2026-12-21');
}

function testLastSessionUsesLatestAttended() {
  const last = SF.lastSessionDate([
    { date: '2026-12-05', status: 'Attended' },
    { date: '2026-12-19', status: 'Booked' },
    { date: '2026-12-21', status: 'Cancelled' },
    { date: '2026-12-17', status: 'Attended' }
  ], '2026-12-28');
  assert.strictEqual(last, '2026-12-17');
}

function testAgendaGateUsesCoachFlag() {
  assert.strictEqual(SF.agendaScheduleEnabled(null), false);
  assert.strictEqual(SF.agendaScheduleEnabled({ agenda_schedule: false }), false);
  assert.strictEqual(SF.agendaScheduleEnabled({ name: 'Kaden Lewis' }), false);
  assert.strictEqual(SF.agendaScheduleEnabled({ agenda_schedule: true }), true);
}

function testScheduleDefaultsToSanDiegoAndListsAccess() {
  assert.strictEqual(SF.defaultScheduleLocation(), 'sd');
  const owner = SF.scheduleLocations({ access: SF.staffAccessRegions({ location: null }, true) });
  assert.deepStrictEqual(owner.map(x => x.id), ['sd', 'sd-4s', 'kc', 'kc-lenexa', 'kc-op']);
  const sdOnly = SF.scheduleLocations({ access: SF.staffAccessRegions({ location: 'San Diego' }, false) });
  assert.deepStrictEqual(sdOnly.map(x => x.id), ['sd', 'sd-4s']);
  assert.strictEqual(SF.locationMatches('sd', 'San Diego - Refine SD'), true);
  assert.strictEqual(SF.locationMatches('sd', 'Lenexa - Refine KC'), false);
  assert.strictEqual(SF.locationMatches('kc-lenexa', 'Lenexa - Refine KC'), true);
}

function testAvailabilityGridAlignment() {
  const windows = [{
    coach: 'Kaden Lewis',
    day_of_week: 2,
    start_time: '06:00',
    end_time: '10:00',
    location: 'San Diego - Refine SD',
    lesson_type: 'private',
    slot_min: 60
  }];
  const base = { coach: 'Kaden Lewis', date: '2026-12-29', type: 'private', location: 'San Diego - Refine SD' };
  const onGrid = SF.availabilityCheck(windows, Object.assign({ start: '06:00', end: '07:00' }, base));
  assert.strictEqual(onGrid.ok, true);
  assert.strictEqual(onGrid.needsOverride, false);
  const offGrid = SF.availabilityCheck(windows, Object.assign({ start: '06:15', end: '07:15' }, base));
  assert.strictEqual(offGrid.ok, false);
  assert.strictEqual(offGrid.needsOverride, true);
  assert.strictEqual(offGrid.inside, true);
  const missing = SF.availabilityCheck([], Object.assign({ start: '06:00', end: '07:00' }, base));
  assert.strictEqual(missing.needsOverride, true);
  assert.strictEqual(missing.matched, 0);
}

function testOverlapIgnoresCancelledLessons() {
  const hits = SF.appointmentOverlaps([
    { coach: 'Kaden Lewis', date: '2026-12-29', start_time: '06:00', end_time: '07:00', status: 'Cancelled' },
    { coach: 'Kaden Lewis', date: '2026-12-29', start_time: '06:30', end_time: '07:30', status: 'Booked', client_name: 'Alex' },
    { coach: 'Other Coach', date: '2026-12-29', start_time: '06:30', end_time: '07:30', status: 'Booked' }
  ], { coach: 'Kaden Lewis', date: '2026-12-29', start: '06:15', end: '07:15' });
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].client_name, 'Alex');
}

function testSessionDropdownBounds() {
  assert.strictEqual(SF.packSizeFromName('20 Private Group Lessons (2 players)'), 20);
  assert.strictEqual(SF.packSizeFromName('10 Pack 30 minute Sessions for 1on1'), 10);
  assert.deepStrictEqual(SF.sessionChoices(3), [0, 1, 2, 3]);
  assert.deepStrictEqual(SF.sessionChoices(0), [0]);
  assert.deepStrictEqual(SF.sessionChoices(Math.max(0, 20 - 18)), [0, 1, 2]);
}

function testAttendanceLabels() {
  assert.strictEqual(SF.attendanceLabel('checked in'), 'Attended');
  assert.strictEqual(SF.attendanceLabel('No-show'), 'No-show');
  assert.strictEqual(SF.attendanceLabel('Cancelled'), 'Cancelled');
  assert.strictEqual(SF.regionOf('San Diego - Refine SD'), 'SD');
  assert.strictEqual(SF.regionOf('Lenexa - Refine KC'), 'KC');
}

const tests = [
  testLastSessionIgnoresCancelledAndFuture,
  testLastSessionUsesLatestAttended,
  testAgendaGateUsesCoachFlag,
  testScheduleDefaultsToSanDiegoAndListsAccess,
  testAttendanceLabels,
  testAvailabilityGridAlignment,
  testOverlapIgnoresCancelledLessons,
  testSessionDropdownBounds
];
tests.forEach(fn => fn());
console.log('staff-fixes tests passed:', tests.length);
