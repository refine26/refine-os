'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const LH = require('../public/location-home.js');

assert.strictEqual(LH.locationForSignup('SD'), 'San Diego - Refine SD');
assert.strictEqual(LH.locationForSignup('KC'), 'Kansas City');
assert.strictEqual(LH.locationForSignup(''), '');

assert.strictEqual(LH.regionOf('San Diego - Refine SD'), 'SD');
assert.strictEqual(LH.regionOf('SD'), 'SD');
assert.strictEqual(LH.regionOf('Kansas City'), 'KC');
assert.strictEqual(LH.regionOf('Lenexa - Refine KC'), 'KC');
assert.strictEqual(LH.regionOf('KC'), 'KC');
assert.strictEqual(LH.regionOf(''), '');

assert.strictEqual(LH.facilityLabel('SD'), 'San Diego - Refine SD');
assert.strictEqual(LH.facilityLabel('San Diego - Refine SD'), 'San Diego - Refine SD');
assert.strictEqual(LH.facilityLabel('KC'), 'Kansas City - Refine KC');
assert.strictEqual(LH.facilityLabel('Kansas City'), 'Kansas City - Refine KC');
assert.strictEqual(LH.facilityLabel('Lenexa - Refine KC'), 'Lenexa - Refine KC');

// Purchase labels follow the item, not the client's home base.
assert.strictEqual(LH.purchaseRegion({ productLocation: 'SD', homeLocation: 'Kansas City' }), 'SD');
assert.strictEqual(LH.purchaseFacility({ productLocation: 'SD', homeLocation: 'Kansas City' }), 'San Diego - Refine SD');
assert.strictEqual(LH.purchaseRegion({ productLocation: 'KC', homeLocation: 'San Diego - Refine SD' }), 'KC');
assert.strictEqual(LH.purchaseFacility({ productLocation: 'KC', homeLocation: 'San Diego - Refine SD' }), 'Kansas City - Refine KC');
assert.strictEqual(LH.purchaseFacility({ classLocation: 'San Diego - Refine SD', homeLocation: '' }), 'San Diego - Refine SD');
assert.strictEqual(LH.catalogRegion({ sessionLocation: 'San Diego - Refine SD', homeLocation: '' }), 'SD');
assert.strictEqual(LH.catalogRegion({ sessionLocation: 'Lenexa - Refine KC', homeLocation: 'San Diego - Refine SD' }), 'KC');
assert.strictEqual(LH.catalogRegion({ homeLocation: '' }), 'KC');

assert.strictEqual(LH.classIdKey('dbcf72e6c03-7843-464a-bd2f-8c718ab91fe7'), 'f72e6c03-7843-464a-bd2f-8c718ab91fe7');
assert.strictEqual(LH.classLocation('dbcf72e6c03-7843-464a-bd2f-8c718ab91fe7', [
  { id: 'f72e6c03-7843-464a-bd2f-8c718ab91fe7', location: 'San Diego - Refine SD' }
]), 'San Diego - Refine SD');

assert.strictEqual(LH.deriveDefaultHome({ location: 'Lenexa - Refine KC' }), 'Lenexa - Refine KC');
assert.strictEqual(LH.deriveDefaultHome({
  location: '',
  bookingLocations: ['San Diego - Refine SD']
}), 'San Diego - Refine SD');
assert.strictEqual(LH.deriveDefaultHome({
  location: '',
  bookingLocations: ['Lenexa - Refine KC']
}), 'Kansas City');
assert.strictEqual(LH.deriveDefaultHome({ location: '', city: 'San Diego' }), 'San Diego - Refine SD');
assert.strictEqual(LH.deriveDefaultHome({ location: '' }), 'Kansas City');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const sql = fs.readFileSync(path.join(root, 'database/home-location-purchase-label.sql'), 'utf8');
const down = fs.readFileSync(path.join(root, 'database/home-location-purchase-label.down.sql'), 'utf8');
const age = fs.readFileSync(path.join(root, 'public/player-age.js'), 'utf8');

assert.match(html, /location-home\.js/);
assert.match(html, /LocationHome\.catalogRegion/);
assert.match(html, /Prices for ' \+ \(priceRegion === 'SD' \? 'San Diego' : 'Kansas City'\)/);
assert.match(html, /rbBuy/);
assert.match(html, /pack-checkout/);
assert.match(age, /Kansas City/);
assert.match(sql, /DO NOT RUN from this pull request/);
assert.match(sql, /\('dbc' \|\| id::text\) = new\.class_id/);
assert.match(sql, /rb_location_label\(pr\.location\)/);
assert.match(sql, /public\.rb_cr_row\('Location', v_loc\)/);
assert.match(sql, /Kansas City and San Diego/);
assert.match(sql, /Never overwrites a set location|Never overwrite a set location|Never overwrite a location that is already set/);
assert.match(down, /select \* into c from public\.classes where id::text = new\.class_id;/);
assert.match(down, /drop function if exists public\.rb_location_label/);

console.log('location-label tests passed');
