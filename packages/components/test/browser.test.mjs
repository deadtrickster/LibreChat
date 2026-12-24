// Browser checks: lightbox, carousel, zoom, dashboard staleness, and the reflow rows.
// PLAYWRIGHT names a directory whose node_modules has playwright; shots go to SHOTS.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(process.env.PLAYWRIGHT || root, 'package.json'));
const { chromium } = require('playwright');
const shots = process.env.SHOTS || path.join(root, 'shots');
fs.mkdirSync(shots, { recursive: true });
fs.copyFileSync(path.join(root, 'dist', 'components.js'), path.join(root, 'demo', 'components.js'));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
let server, base, browser;

before(async () => {
  server = http.createServer((req, res) => {
    const p = path.join(root, 'demo', decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
    if (!p.startsWith(path.join(root, 'demo')) || !fs.existsSync(p)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' }).end(fs.readFileSync(p));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

async function open(viewport = { width: 1280, height: 900 }, opts = {}) {
  const ctx = await browser.newContext({ viewport, ...opts });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(base);
  await page.waitForSelector('.lc-gallery .lc-tap img');
  return { page, ctx, errors };
}

test('tap a gallery picture: full screen, arrows move, Esc closes and gives focus back', async () => {
  const { page, ctx, errors } = await open();
  const third = page.locator('.lc-gallery .lc-tap').nth(2);
  await third.click();
  const box = page.locator('.lc-lightbox');
  await box.waitFor();
  assert.equal(await box.getAttribute('role'), 'dialog');
  assert.equal(await page.locator('.lc-lb-count').textContent(), '3 / 10');
  const r = await page.locator('.lc-lb-view').boundingBox();
  assert.ok(r.width >= 1200 && r.height >= 700, 'the viewer fills the screen');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.locator('.lc-lb-count').textContent(), '4 / 10');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.locator('.lc-lb-count').textContent(), '2 / 10');
  await page.keyboard.press('Escape');
  assert.equal(await box.count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-sel')), 'pictures/item/2');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('zoom: double-click, wheel and buttons; reset by double-click', async () => {
  const { page, ctx } = await open();
  await page.locator('.lc-gallery .lc-tap').first().click();
  const view = page.locator('.lc-lb-view');
  await page.waitForFunction(() => document.querySelector('.lc-lightbox')?.dataset.ready === 'true');
  const b = await view.boundingBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  assert.ok(Number(await view.getAttribute('data-zoom')) > 2);
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  assert.equal(Number(await view.getAttribute('data-zoom')), 1);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.wheel(0, -400);
  assert.ok(Number(await view.getAttribute('data-zoom')) > 1.5);
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Close' }).click();
  await ctx.close();
});

test('swipe at fit moves to the next picture; swipe down closes', async () => {
  const { page, ctx } = await open({ width: 390, height: 844 }, { hasTouch: true, isMobile: true });
  await page.locator('.lc-gallery .lc-tap').first().click();
  const b = await page.locator('.lc-lb-view').boundingBox();
  const y = b.y + b.height / 2;
  await page.mouse.move(b.x + b.width - 40, y);
  await page.mouse.down();
  await page.mouse.move(b.x + 60, y, { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.locator('.lc-lb-count').textContent(), '2 / 10');
  await page.mouse.move(b.x + b.width / 2, b.y + 80);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + 300, { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.locator('.lc-lightbox').count(), 0);
  await ctx.close();
});

test('carousel: next moves a slide, tapping a slide opens it full screen at that index, close keeps it', async () => {
  const { page, ctx } = await open();
  const car = page.locator('.lc-carousel');
  await car.scrollIntoViewIfNeeded();
  await car.getByRole('button', { name: 'Next' }).click();
  await page.waitForFunction(() => document.querySelector('.lc-carousel').dataset.index === '1');
  await page.waitForTimeout(500);
  await car.locator('.lc-slide').nth(1).locator('.lc-tap').click();
  assert.equal(await page.locator('.lc-lb-count').textContent(), '2 / 6');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('.lc-carousel').dataset.index === '2');
  await ctx.close();
});

test('a single image opens full screen without a counter', async () => {
  const { page, ctx } = await open();
  await page.locator('figure.lc-figure .lc-tap').click();
  assert.equal(await page.locator('.lc-lb-count').textContent(), '');
  assert.equal(await page.locator('.lc-lightbox').getByRole('button', { name: 'Next' }).count(), 0);
  await page.keyboard.press('Escape');
  await ctx.close();
});

test('dashboard: fresh tiles say their age, a silent source is stale with its reason, no data is not zero', async () => {
  const { page, ctx } = await open();
  assert.equal(await page.locator('[data-sel=copy]').getAttribute('data-fresh'), 'fresh');
  assert.equal(await page.locator('[data-sel=disk]').getAttribute('data-fresh'), 'stale');
  assert.match(await page.locator('[data-sel=disk] .lc-why').textContent(), /df silent/);
  assert.match(await page.locator('[data-sel=empty]').textContent(), /not zero/);
  assert.match(await page.locator('.lc-chip').textContent(), /^live/);
  // The refresher stops: past three heartbeats the whole page turns stale.
  await page.evaluate(() => {
    const d = structuredClone(window.lcDoc);
    d.children[4].live.at = new Date(Date.now() - 3600e3).toISOString();
    window.lcHandle.update(d);
  });
  assert.equal(await page.locator('.lc').first().getAttribute('data-live'), 'stale');
  assert.match(await page.locator('.lc-banner').textContent(), /refresher is not running/);
  assert.equal(await page.locator('[data-sel=copy]').getAttribute('data-fresh'), 'stale');
  await page.evaluate(() => {
    const d = structuredClone(window.lcDoc);
    d.children[4].live = { state: 'final', at: new Date().toISOString(), reason: 'the job ended with exit 0' };
    window.lcHandle.update(d);
  });
  assert.match(await page.locator('.lc-banner').textContent(), /Final snapshot.*exit 0/);
  await ctx.close();
});

const ROWS = [[320, 700], [344, 882], [375, 812], [390, 844], [673, 841], [768, 1024], [1024, 768], [1440, 900], [1920, 1080], [844, 390]];

for (const scheme of ['light', 'dark']) {
  test(`reflow rows, ${scheme}`, async () => {
    for (const [width, height] of ROWS) {
      const { page, ctx, errors } = await open({ width, height }, { colorScheme: scheme, hasTouch: width < 900, isMobile: width < 900 });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(over <= 0, `${width}x${height}: page scrolls sideways by ${over}px`);
      const small = await page.evaluate(() => Array.from(document.querySelectorAll('.lc button')).filter((b) => b.offsetParent && !b.classList.contains('lc-tap'))
        .map((b) => b.getBoundingClientRect()).filter((r) => r.width < 40 || r.height < 40).length);
      assert.equal(small, 0, `${width}x${height}: ${small} buttons under 40px`);
      await page.screenshot({ path: path.join(shots, `${scheme}-${width}x${height}-page.png`), fullPage: true });
      await page.locator('.lc-gallery .lc-tap').nth(1).click();
      await page.waitForFunction(() => document.querySelector('.lc-lightbox')?.dataset.ready === 'true');
      await page.waitForTimeout(100);
      const out = await page.evaluate(() => {
        const vw = innerWidth, vh = innerHeight;
        const bad = Array.from(document.querySelectorAll('.lc-lightbox button')).filter((b) => b.offsetParent).map((b) => b.getBoundingClientRect())
          .filter((r) => r.left < 0 || r.top < 0 || r.right > vw || r.bottom > vh || r.width < 40 || r.height < 40);
        const img = document.querySelector('.lc-lb-stage img').getBoundingClientRect();
        const view = document.querySelector('.lc-lb-view').getBoundingClientRect();
        return { bad: bad.length, fits: img.width <= view.width + 1 && img.height <= view.height + 1, fills: img.width >= view.width - 1 || img.height >= view.height - 1 };
      });
      assert.equal(out.bad, 0, `${width}x${height}: lightbox buttons outside or small`);
      assert.ok(out.fits && out.fills, `${width}x${height}: picture does not fit the viewer at open`);
      await page.screenshot({ path: path.join(shots, `${scheme}-${width}x${height}-lightbox.png`) });
      assert.deepEqual(errors, []);
      await ctx.close();
    }
  });
}
