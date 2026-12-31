'use strict';
const { chromium } = require('playwright');
const assert = require('assert');

async function ready(page) {
  await page.waitForFunction(() => window.__realAppMockReady === true, null, { timeout: 15000 });
  await page.waitForTimeout(400);
}

async function openAgendaRoster(page) {
  await page.goto('http://127.0.0.1:4174/?agenda=1', { waitUntil: 'domcontentloaded' });
  await ready(page);
  const item = page.locator('.os-item.k-class').first();
  await item.waitFor({ timeout: 10000 });
  await item.click();
  await page.locator('#dbRoster').waitFor({ timeout: 10000 });
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await openAgendaRoster(page);
  const agendaNames = await page.locator('#dbRoster .rp-name .rp-label').allTextContents();
  assert.deepStrictEqual(agendaNames, ['Jordan Hale', 'Maya Chen', 'Noah Patel']);
  assert.ok(await page.locator('#dbRoster .rp-name .rp-chev').count() >= 3);
  assert.ok(await page.locator('#dbRoster button:has-text("Cancel")').count() >= 3);

  await page.locator('#dbRoster .rp-name', { hasText: 'Jordan Hale' }).click();
  await page.locator('h1', { hasText: 'Jordan Hale' }).waitFor({ timeout: 10000 });
  await page.locator('text=jordan.parent@example.com').first().waitFor();
  await page.locator('text=(619) 555-0148').first().waitFor();
  const back = page.locator('#app .link', { hasText: 'Back to session' });
  await back.waitFor();
  await page.locator('#rpClose').waitFor();
  await back.click();
  await page.locator('#dbRoster .rp-name', { hasText: 'Jordan Hale' }).waitFor({ timeout: 10000 });
  await page.locator('#dbRoster .rp-name', { hasText: 'Jordan Hale' }).click();
  await page.locator('#rpClose').click();
  await page.locator('#dbRoster .rp-name', { hasText: 'Jordan Hale' }).waitFor({ timeout: 10000 });

  await page.locator('#dbRoster .rp-name', { hasText: 'Maya Chen' }).click();
  await page.locator('h1', { hasText: 'Maya Chen' }).waitFor();
  await page.locator('#modnav a[data-mod="clients"]').click();
  await page.waitForTimeout(300);
  await page.evaluate(() => openTClient('c-noah'));
  await page.locator('h1', { hasText: 'Noah Patel' }).waitFor({ timeout: 10000 });
  const stale = await page.locator('#app .link', { hasText: 'Back to session' }).count();
  assert.strictEqual(stale, 0, 'unrelated profile must not keep Back to session');
  await page.locator('#app .link', { hasText: 'Clients' }).waitFor();

  await page.goto('http://127.0.0.1:4174/?agenda=0&loc=sd', { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.locator('.evt.class', { hasText: 'Drop-in Technical Session' }).first().click();
  await page.locator('#dbRoster .rp-name', { hasText: 'Jordan Hale' }).waitFor({ timeout: 10000 });

  await page.goto('http://127.0.0.1:4174/?agenda=0&loc=kc', { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.locator('.evt.class', { hasText: 'U8-U12 Technical Class' }).first().click();
  await page.locator('#dbRoster .rp-name', { hasText: 'Alex Rivera' }).waitFor({ timeout: 10000 });
  await page.locator('#dbRoster .rp-name', { hasText: 'Alex Rivera' }).click();
  await page.locator('h1', { hasText: 'Alex Rivera' }).waitFor({ timeout: 10000 });
  await page.locator('#rpClose').waitFor();
  await page.locator('#app .link', { hasText: 'Back to session' }).waitFor();
  await page.locator('#rpClose').click();
  await page.locator('#dbRoster .rp-name', { hasText: 'Alex Rivera' }).waitFor({ timeout: 10000 });

  await page.goto('http://127.0.0.1:4174/?agenda=1', { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.locator('.os-item.k-private').first().click();
  await page.locator('.modal .rp-name', { hasText: 'Jordan Hale' }).waitFor({ timeout: 10000 });

  await page.goto('http://127.0.0.1:4174/?agenda=1&coach=1', { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.locator('.os-item.k-class').first().click();
  await page.locator('#dbRoster .rp-name', { hasText: 'Jordan Hale' }).waitFor({ timeout: 10000 });

  await page.goto('http://127.0.0.1:4174/?agenda=1&mod=kiosk', { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.locator('.kr-ci-nm .rp-name', { hasText: 'Jordan Hale' }).first().waitFor({ timeout: 10000 });

  await page.goto('http://127.0.0.1:4174/?agenda=0&loc=kc&mod=kiosk', { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.locator('.kr-ci-nm .rp-name', { hasText: 'Alex Rivera' }).first().waitFor({ timeout: 10000 });

  await page.goto('http://127.0.0.1:4174/?agenda=0&loc=kc', { waitUntil: 'domcontentloaded' });
  await ready(page);
  await page.locator('.evt.appointment', { hasText: 'Alex Rivera' }).first().click();
  await page.locator('.modal .rp-name', { hasText: 'Alex Rivera' }).waitFor({ timeout: 10000 });

  await page.goto('http://127.0.0.1:4174/?agenda=1&view=coach', { waitUntil: 'domcontentloaded' });
  await ready(page);
  assert.strictEqual(await page.locator('.rp-name').count(), 0);

  assert.deepStrictEqual(errors, []);
  await browser.close();
  console.log('real app roster profile checks passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
