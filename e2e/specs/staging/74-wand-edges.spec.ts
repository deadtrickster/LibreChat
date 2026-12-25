import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  landingSettled,
  open,
  openChat,
  typeAndSend,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * The wand on a generated cafe full of yellow chairs against a cream wall: a tap on one chair
 * selects that chair's part, not the wall and the chairs around it. Taps are timed on a phone
 * with the CPU slowed four times.
 */

const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');
/** An image tagged `*-before` (or WAND_BEFORE=1) is the build without edges: shots only. */
const BEFORE =
  process.env.WAND_BEFORE === '1' || (process.env.E2E_RUN_TAG ?? '').endsWith('-before');
const PREFIX = BEFORE ? 'before' : 'after';

const CAFE = { w: 2256, h: 1539 };
const photo = fs.readFileSync(path.join(__dirname, 'fixtures', 'wand-cafe.jpg'));
/** Taps in the picture's own pixels: the rim of the front chair, the back of a chair behind. */
const TAPS: Record<string, [number, number]> = {
  rim: [2109, 1077],
  back: [835, 923],
};

const VIEWPORTS = [
  { name: '390x844', width: 390, height: 844, phone: true },
  { name: '900x1000', width: 900, height: 1000, phone: false },
  { name: '1440x900', width: 1440, height: 900, phone: false },
];
const THEMES = ['light', 'dark'] as const;

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await landingSettled(page);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const pictures = (page: Page) => page.getByRole('button', { name: /^View .* in dialog$/ });

async function loaded(picture: Locator) {
  await picture.scrollIntoViewIfNeeded();
  await expect
    .poll(() => picture.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
}

async function photoChat(s: Session, text: string): Promise<string> {
  const { page } = s;
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  const uploaded = page.waitForResponse(
    (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
  );
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: 'cafe.jpg', mimeType: 'image/jpeg', buffer: photo });
  expect((await uploaded).ok(), 'photo upload').toBeTruthy();
  await typeAndSend(page, text);
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await waitForAnswer(s, id, '', 60_000);
  await openChat(s, id);
  await loaded(pictures(page).first());
  return id;
}

/** The share of the picture the label reports, e.g. 1 for "region 1%". */
async function regionPercent(label: Locator): Promise<number> {
  const text = (await label.textContent()) ?? '';
  const m = /region (\d+(?:\.\d+)?)%/.exec(text);
  return m ? Number(m[1]) : 0;
}

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`wand stops at the chair's edges ${viewport.name} ${theme}`, async ({ browser }) => {
      const s = await open(browser, 'alex', {
        viewport: { width: viewport.width, height: viewport.height },
        ...(viewport.phone ? { hasTouch: true, isMobile: true } : {}),
      });
      const { page } = s;
      await page.context().addInitScript((chosen) => {
        try {
          localStorage.setItem('color-theme', chosen);
        } catch {
          /* a sandboxed frame keeps no theme */
        }
      }, theme);
      await photoChat(s, `cafe wand-e2e-${viewport.name}-${theme}`);

      const tap = async (target: Locator, at?: [number, number]) => {
        if (viewport.phone) {
          if (at) {
            await page.touchscreen.tap(...at);
          } else {
            await target.tap();
          }
        } else if (at) {
          await page.mouse.click(...at);
        } else {
          await target.click();
        }
      };
      await tap(page.getByTestId('image-select-open').last());
      await expect(page.getByTestId('image-select-editor')).toBeVisible();
      await tap(page.getByTestId('image-tool-wand'));
      await expect(page.getByTestId('image-tolerance')).toBeVisible();
      /* The local edge-aware fill alone: the smart wand's object mask is spec 104's. */
      const smart = page.getByTestId('image-wand-smart');
      if ((await smart.count()) > 0 && (await smart.getAttribute('aria-pressed')) === 'true') {
        await tap(smart);
        await expect(smart).toHaveAttribute('aria-pressed', 'false');
      }

      /* The toolbar fits: nothing scrolls sideways and every control is on screen. */
      const toolbar = page.getByTestId('image-select-toolbar');
      const fits = await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
      expect(fits, 'toolbar does not overflow').toBe(true);
      for (const id of ['image-tool-wand', 'image-tolerance', 'image-select-done']) {
        const box = (await page.getByTestId(id).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
      }

      /* The edge map is built in a worker when the editor opens; give it the time a person
         takes to pick the wand. */
      await page.waitForTimeout(4000);
      const worker = await page.evaluate(() =>
        performance.getEntriesByType('resource').some((entry) => entry.name.includes('wandWorker')),
      );
      test.info().annotations.push({ type: 'wand', description: `worker loaded: ${worker}` });
      const cdp = viewport.phone ? await page.context().newCDPSession(page) : null;
      await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 4 });

      const frame = (await page.getByTestId('image-select-box').boundingBox())!;
      const onScreen = ([x, y]: [number, number]): [number, number] => [
        frame.x + (x / CAFE.w) * frame.width,
        frame.y + (y / CAFE.h) * frame.height,
      ];
      const label = page.getByTestId('image-select-label');
      const timings: Record<string, number> = {};
      for (const [name, at] of Object.entries(TAPS)) {
        const clear = page.getByTestId('image-select-clear');
        if (await clear.isEnabled()) {
          await tap(clear);
        }
        const before = (await label.textContent()) ?? '';
        const t0 = Date.now();
        await tap(label, onScreen(at));
        await page.waitForFunction(
          (prev) =>
            document.querySelector('[data-testid="image-select-label"]')?.textContent !== prev,
          before,
          { polling: 'raf', timeout: 10_000 },
        );
        timings[name] = Date.now() - t0;
        timings[`${name}Fill`] = await page.evaluate(() => {
          const fills = performance.getEntriesByName('wand-fill');
          return Math.round(fills[fills.length - 1]?.duration ?? -1);
        });
        await shot(page, `wand-${PREFIX}-${name}-${viewport.name}-${theme}`);
        const percent = await regionPercent(label);
        test.info().annotations.push({
          type: 'wand',
          description: `${PREFIX} ${name} ${viewport.name} ${theme}: ${percent}% in ${timings[name]} ms`,
        });
        if (!BEFORE) {
          /* One chair part is about 1% of this picture; the colour-only wand took 60-95%. */
          expect(percent, `${name}: region size`).toBeGreaterThan(0);
          expect(percent, `${name}: region size`).toBeLessThanOrEqual(3);
        }
      }
      if (SHOTS) {
        fs.writeFileSync(
          path.join(SHOTS, `wand-${PREFIX}-timings-${viewport.name}-${theme}.json`),
          JSON.stringify({ throttle: viewport.phone ? 4 : 1, worker, timings }),
        );
      }
      await cdp?.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await expectAlive(s);
      await close(s);
    });
  }
}
