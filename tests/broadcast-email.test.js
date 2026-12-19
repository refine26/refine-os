'use strict';
// Branded Email Broadcast template tests. Never sends real mail.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BE = require(path.join(ROOT, 'public/broadcast-email.js'));

function testEscapesHtmlAndXss() {
  const html = BE.html('<script>alert(1)</script>\n<img src=x onerror=alert(1)>\nHello & friends');
  assert.ok(!html.includes('<script>alert(1)</script>'), 'raw script tags must not appear');
  assert.ok(!html.includes('<img src=x'), 'raw img tags must not appear');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('Hello &amp; friends'));
  const cta = BE.html('Hi', { ctaText: '<b>Go</b>', ctaUrl: 'https://booking.refinesoccer.com/#client' });
  assert.ok(!cta.includes('<b>Go</b>'));
  assert.ok(cta.includes('&lt;b&gt;Go&lt;/b&gt;'));
}

function testParagraphsBulletsHeadingsUrlsBold() {
  const body = [
    'Hi families,',
    '',
    'FIRST TIME JOINING US? YOUR FIRST SESSION IS FREE!',
    '',
    'HOLIDAY BREAK MORNING GROUP TECHNICAL CLASSES (60 minutes each)',
    '',
    'Join us this week:',
    '- Morning technical class',
    '• Goalkeeper session',
    '',
    'Book at https://booking.refinesoccer.com/#client or visit https://refinesoccer.com.',
    '',
    'Please arrive **10 minutes early**.'
  ].join('\n');
  const html = BE.html(body, { subject: 'Holiday classes' });
  assert.ok(html.includes('<p style="margin:0 0 14px;'), 'paragraphs should use spaced <p> tags');
  assert.ok(!html.includes('Hi families,<br>'), 'blank-line paragraphs should not be a <br> wall');
  assert.ok(html.includes('FIRST TIME JOINING US? YOUR FIRST SESSION IS FREE!'));
  assert.ok(html.includes('background:#eef4ff'), 'shouty headings should render as callout boxes');
  assert.ok(html.includes('HOLIDAY BREAK MORNING GROUP TECHNICAL CLASSES (60 minutes each)'));
  assert.ok(html.includes('letter-spacing:.08em'), 'ALL-CAPS headings should render as navy section titles');
  assert.ok(html.includes('Morning technical class'));
  assert.ok(html.includes('Goalkeeper session'));
  assert.ok(html.includes('border-radius:10px'), 'bullets should render as styled cards');
  assert.ok(html.includes('href="https://booking.refinesoccer.com/#client"'));
  assert.ok(html.includes('booking.refinesoccer.com/<wbr>#<wbr>client</a>'));
  assert.ok(html.includes('href="https://refinesoccer.com/"') || html.includes('href="https://refinesoccer.com"'));
  assert.ok(html.includes('>refinesoccer.com</a>'));
  assert.ok(html.includes('<strong style="font-weight:700;color:#0A0B0D">10 minutes early</strong>'));
  assert.ok(html.includes('https://booking.refinesoccer.com/logo.png'), 'must use the hosted Refine logo');
  assert.ok(html.includes('background:#f4f6f9'));
  assert.ok(html.includes('background:#0A0B0D'));
  assert.ok(html.includes('color:#1e293b'));
  assert.ok(html.includes('href="https://refinesoccer.com"'));
  assert.ok(html.includes('max-width:600px'));
}

function testOptionalCta() {
  const none = BE.html('See you Saturday.');
  assert.ok(!none.includes('Book Your Session'));
  assert.ok(!/padding:14px 28px;border-radius:10px/.test(none), 'CTA button markup must be omitted when blank');

  const withCta = BE.html('See you Saturday.', {
    ctaText: 'Book Your Session',
    ctaUrl: 'https://booking.refinesoccer.com/#client'
  });
  assert.ok(withCta.includes('Book Your Session'));
  assert.ok(withCta.includes('href="https://booking.refinesoccer.com/#client"'));
  assert.ok(withCta.includes('background:#2E7DFF'));

  const bad = BE.html('See you Saturday.', { ctaText: 'Click', ctaUrl: 'javascript:alert(1)' });
  assert.ok(!bad.includes('javascript:alert(1)'));
  assert.ok(!bad.includes('>Click</a>'));

  const text = BE.text('See you Saturday.', {
    ctaText: 'Book Your Session',
    ctaUrl: 'https://booking.refinesoccer.com/#client'
  });
  assert.ok(text.includes('Book Your Session: https://booking.refinesoccer.com/#client'));
  assert.ok(text.includes('Refine Soccer Training'));
}

function testComposerAndSendPaths() {
  const ops = fs.readFileSync(path.join(ROOT, 'public/staff-ops.js'), 'utf8');
  const page = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  assert.ok(ops.includes('id="krBcCtaText"'), 'composer needs optional Button text');
  assert.ok(ops.includes('id="krBcCtaUrl"'), 'composer needs optional Button URL');
  assert.ok(ops.includes('id="krBcPreview"'), 'composer needs a live preview');
  assert.ok(ops.includes('Live preview'));
  assert.ok(ops.includes('KR.bcPaintPreview'));
  assert.ok(ops.includes('RefineBroadcast.html'));
  assert.ok(ops.includes('KR.bcSend=async function(){') && ops.includes('html:c.html,text:c.text'), 'live broadcast must send branded html + text');
  assert.ok(ops.includes('KR.bcTest=async function(){') && ops.includes('html:c.html,text:c.text,test:true'), 'test send must use the same branded html + text');
  assert.ok(page.includes('broadcast-email.js?v=kr1630-4'));
  assert.ok(page.includes('staff-ops.js?v=kr1630-4'));
  const sendIdx = ops.indexOf('KR.bcSend=async function()');
  const testIdx = ops.indexOf('KR.bcTest=async function()');
  assert.ok(sendIdx > 0 && testIdx > sendIdx);
  const sendFn = ops.slice(sendIdx, testIdx);
  const testFn = ops.slice(testIdx, ops.indexOf('broadcastModal=', testIdx));
  assert.ok(sendFn.includes('KR.bcCompose()'), 'live send must compose through KR.bcCompose');
  assert.ok(testFn.includes('KR.bcCompose()'), 'test send must compose through KR.bcCompose');
  assert.ok(sendFn.includes('to:chunk'), 'privacy chunking from PR #1 must stay in place');
}

async function main() {
  const tests = [
    ['escapes HTML and blocks XSS', testEscapesHtmlAndXss],
    ['renders paragraphs, bullets, headings, URLs, and bold', testParagraphsBulletsHeadingsUrlsBold],
    ['optional CTA button renders only when valid', testOptionalCta],
    ['composer preview and both send paths use the template', testComposerAndSendPaths]
  ];
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('ok  ' + name);
    } catch (e) {
      failed++;
      console.error('FAIL  ' + name);
      console.error(e && e.stack || e);
    }
  }
  if (failed) {
    console.error('\n' + failed + ' failed');
    process.exit(1);
  }
  console.log('\n' + tests.length + ' passed');
}

main();
