import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  landingSettled,
  MOCK_URL,
  open,
  openChat,
  typeAndSend,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * The smart wand on the cafe picture: a tap shows the local edge-aware fill at once, then the
 * segmenter's object mask replaces it; a Minus tap (shift-click on a desktop) is a negative point
 * on the same object; while the segmenter makes room on the GPU its progress shows; when it is
 * down the local fill stays with a note. The real run taps against the stack's
 * SELECTION_IMAGE_SEGMENT_URL and records timings instead of driving the mock.
 */

/** An image tagged `*-real` (or WAND_SAM_REAL=1) runs against the real segmenter. */
const REAL = process.env.WAND_SAM_REAL === '1' || (process.env.E2E_RUN_TAG ?? '').endsWith('-real');
const SHOTS =
  process.env.E2E_SHOTS_DIR ??
  (process.env.E2E_REPORT_DIR ? path.join(process.env.E2E_REPORT_DIR, 'screens') : '');

const CAFE = { w: 2256, h: 1539 };
const photo = fs.readFileSync(path.join(__dirname, 'fixtures', 'wand-cafe.jpg'));
/** In the picture's pixels: the front chair's rim, a chair back behind, its seat below it. */
const RIM: [number, number] = [2109, 1077];
const RIM_NEAR: [number, number] = [1980, 1077];
const BACK: [number, number] = [835, 923];
const SEAT: [number, number] = [700, 1080];

const VIEWPORTS = [
  { name: '390x844', width: 390, height: 844, phone: true },
  { name: '900x1000', width: 900, height: 1000, phone: false },
  { name: '1440x900', width: 1440, height: 900, phone: false },
];
const THEMES = ['light', 'dark'] as const;

test.describe.configure({ mode: 'serial' });

interface MockState {
  segment: string;
  segments: { points: { x: number; y: number; positive: boolean }[]; image: boolean }[];
}

async function imagegen(body: Record<string, unknown> = {}): Promise<MockState> {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    return (await (await mock.post('/_mock/imagegen', { data: body })).json()) as MockState;
  } finally {
    await mock.dispose();
  }
}

async function shot(page: Page, name: string) {
  if (!SHOTS) {
    return;
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  await landingSettled(page);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const pictures = (page: Page) => page.getByRole('button', { name: /^View .* in dialog$/ });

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
  const picture = pictures(page).first();
  await picture.scrollIntoViewIfNeeded();
  await expect
    .poll(() => picture.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  return id;
}

async function regionPercent(label: Locator): Promise<number> {
  const m = /region (\d+(?:\.\d+)?)%/.exec((await label.textContent()) ?? '');
  return m ? Number(m[1]) : 0;
}

const smartCount = (page: Page) =>
  page.evaluate(() => performance.getEntriesByName('wand-smart').length);

for (const viewport of VIEWPORTS) {
  for (const theme of THEMES) {
    test(`smart wand ${REAL ? 'real ' : ''}${viewport.name} ${theme}`, async ({ browser }) => {
      test.setTimeout(240_000);
      if (!REAL) {
        await imagegen({ segment: 'ok', reset: true, down: false });
      }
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
      const tag = `${REAL ? 'real-' : ''}${viewport.name}-${theme}`;
      await photoChat(s, `cafe smart-wand-${tag}`);

      const tap = async (target: Locator, at?: [number, number], shift = false) => {
        if (viewport.phone) {
          await (at ? page.touchscreen.tap(...at) : target.tap());
        } else if (at) {
          if (shift) {
            await page.keyboard.down('Shift');
          }
          await page.mouse.click(...at);
          if (shift) {
            await page.keyboard.up('Shift');
          }
        } else {
          await target.click();
        }
      };
      await tap(page.getByTestId('image-select-open').last());
      await expect(page.getByTestId('image-select-editor')).toBeVisible();
      await tap(page.getByTestId('image-tool-wand'));
      const smart = page.getByTestId('image-wand-smart');
      await expect(smart).toHaveAttribute('aria-pressed', 'true');

      const toolbar = page.getByTestId('image-select-toolbar');
      expect(
        await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        'toolbar does not overflow',
      ).toBe(true);
      for (const id of ['image-wand-smart', 'image-tolerance', 'image-select-done']) {
        const box = (await page.getByTestId(id).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
      }
      await page.waitForTimeout(3000);

      const frame = (await page.getByTestId('image-select-box').boundingBox())!;
      const onScreen = ([x, y]: [number, number]): [number, number] => [
        frame.x + (x / CAFE.w) * frame.width,
        frame.y + (y / CAFE.h) * frame.height,
      ];
      const label = page.getByTestId('image-select-label');
      const note = page.getByTestId('image-smart-note');
      const timings: Record<string, number> = {};
      const results: Record<string, number> = {};

      /** Taps, waits for the local fill, then for the smart answer; returns both percents. */
      const smartTap = async (name: string, at: [number, number], shift = false) => {
        const before = (await label.textContent()) ?? '';
        const count = await smartCount(page);
        const t0 = Date.now();
        await tap(label, onScreen(at), shift);
        await page.waitForFunction(
          (prev) =>
            document.querySelector('[data-testid="image-select-label"]')?.textContent !== prev,
          before,
          { polling: 'raf', timeout: 10_000 },
        );
        timings[`${name}Local`] = Date.now() - t0;
        const local = await regionPercent(label);
        await expect.poll(() => smartCount(page), { timeout: 90_000 }).toBeGreaterThan(count);
        await expect(note).toHaveCount(0);
        timings[`${name}Smart`] = Date.now() - t0;
        timings[`${name}SmartClient`] = await page.evaluate(() => {
          const all = performance.getEntriesByName('wand-smart');
          return Math.round(all[all.length - 1]?.duration ?? -1);
        });
        const smartPct = await regionPercent(label);
        results[`${name}Local`] = local;
        results[`${name}Smart`] = smartPct;
        await shot(page, `sam-${name}-${tag}`);
        return { local, smart: smartPct };
      };

      const rim = await smartTap('rim', RIM);
      if (REAL) {
        /* SAM takes the whole front chair; the local fill took the rim's part. */
        expect(rim.smart).toBeGreaterThan(rim.local);
        expect(rim.smart).toBeLessThanOrEqual(12);
      } else {
        expect(rim.local).toBeLessThanOrEqual(3);
        expect(rim.smart).toBeGreaterThanOrEqual(4);
        const state = await imagegen();
        expect(state.segments[0].image).toBe(true);
        expect(state.segments[0].points).toHaveLength(1);
        expect(state.segments[0].points[0].positive).toBe(true);
      }

      /* A negative point on the same object: Minus on a phone, shift-click on a desktop. */
      const minus = page.getByTestId('image-mode-subtract');
      if (viewport.phone) {
        await tap(minus);
      }
      const near = REAL ? SEAT : RIM_NEAR;
      if (REAL) {
        await tap(page.getByTestId('image-select-clear'));
        if (viewport.phone) {
          await tap(page.getByTestId('image-mode-add'));
        }
        await smartTap('back', BACK);
        if (viewport.phone) {
          await tap(minus);
        }
      }
      const cut = await smartTap('negative', near, !viewport.phone);
      if (viewport.phone) {
        await tap(page.getByTestId('image-mode-add'));
      }
      if (!REAL) {
        expect(cut.smart).toBeLessThan(rim.smart);
        const state = await imagegen();
        const last = state.segments[state.segments.length - 1];
        expect(last.image).toBe(false);
        expect(last.points.map((p) => p.positive)).toEqual([true, false]);
      }

      if (!REAL) {
        /* The segmenter makes room on the GPU first: the note says smart select is starting. */
        await imagegen({ segment: 'slow' });
        await tap(page.getByTestId('image-select-clear'));
        const count = await smartCount(page);
        await tap(label, onScreen(BACK));
        await expect(note).toContainText('Starting smart select', { timeout: 10_000 });
        await expect(note).not.toContainText('GPU');
        await expect(note).toHaveAttribute('data-tone', 'busy');
        await shot(page, `sam-progress-${tag}`);
        await expect.poll(() => smartCount(page), { timeout: 20_000 }).toBeGreaterThan(count);
        await expect(note).toHaveCount(0);

        /* The segmenter is down: the local fill stays, with a note that says so. */
        await imagegen({ segment: 'down' });
        await tap(page.getByTestId('image-select-clear'));
        const before = (await label.textContent()) ?? '';
        await tap(label, onScreen(RIM));
        await expect(note).toHaveAttribute('data-tone', 'warn', { timeout: 10_000 });
        await expect(note).toContainText(/unavailable/i);
        expect(await label.textContent()).not.toBe(before);
        expect(await regionPercent(label)).toBeLessThanOrEqual(3);
        await shot(page, `sam-fallback-${tag}`);

        /* An editor server without the route (prod before its swap) answers a plain 404: the
           ref is dropped, the picture sent once more, then the local fill stays with its note. */
        await imagegen({ segment: 'absent' });
        await tap(page.getByTestId('image-select-clear'));
        const beforeAbsent = (await label.textContent()) ?? '';
        await tap(label, onScreen(RIM));
        await expect(note).toHaveAttribute('data-tone', 'warn', { timeout: 10_000 });
        await expect(note).toContainText(/unavailable/i);
        expect(await label.textContent()).not.toBe(beforeAbsent);
        expect(await regionPercent(label)).toBeLessThanOrEqual(3);
        await shot(page, `sam-absent-${tag}`);
        await imagegen({ segment: 'ok' });
      }

      test.info().annotations.push({
        type: 'wand-sam',
        description: `${tag}: ${JSON.stringify({ timings, results })}`,
      });
      if (SHOTS) {
        fs.writeFileSync(
          path.join(SHOTS, `sam-timings-${tag}.json`),
          JSON.stringify({ real: REAL, timings, results }),
        );
      }
      await expectAlive(s);
      await close(s);
    });
  }
}
