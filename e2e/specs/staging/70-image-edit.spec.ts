import zlib from 'zlib';
import { expect, test } from '@playwright/test';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { close, conversationId, open, openChat, typeAndSend, waitForAnswer } from './helpers';
import type { Session } from './helpers';
import { shoot } from './reflow';

/**
 * The picture's edit toolbar, no model involved. On a gradient sunset a tap with Recolour takes
 * the whole sky (the old RGB wand took a strip), the sky turns purple with its own lightness
 * kept and a soft edge, and Save makes v2 in the version strip. On a phone the tools sit at the
 * bottom with their names showing; crop, rotate, pen and text save as one version. A save on
 * top of a version that moved meanwhile is refused and says so.
 */

/** An RGB PNG whose pixel (x, y) is `pixel(x, y)`. */
function png(width: number, height: number, pixel: (x: number, y: number) => number[]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x++) {
      row.set(pixel(x, y), 1 + x * 3);
    }
    rows.push(row);
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The sunset: blue to orange across, a pale sun, a dark green hill. 360x240. */
const SUNSET = { w: 360, h: 240, hillTop: 170, sun: [280, 70, 24] };
const sunset = () =>
  png(SUNSET.w, SUNSET.h, (x, y) => {
    const t = x / (SUNSET.w - 1);
    if (y >= SUNSET.hillTop) {
      return [40, 90, 50];
    }
    if (Math.hypot(x - SUNSET.sun[0], y - SUNSET.sun[1]) < SUNSET.sun[2]) {
      return [255, 240, 120];
    }
    return [Math.round(70 + t * 180), Math.round(130 + t * 30), Math.round(230 - t * 150)];
  });

const pictures = (page: Page) => page.getByRole('button', { name: /^View .* in dialog$/ });

async function loaded(picture: Locator) {
  await picture.scrollIntoViewIfNeeded();
  await expect
    .poll(() => picture.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
}

async function photoChat(s: Session, photo: Buffer, name: string, text: string): Promise<string> {
  const { page } = s;
  await page.goto('/c/new');
  await expect(page.getByTestId('text-input')).toBeVisible();
  const uploaded = page.waitForResponse(
    (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
  );
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name, mimeType: 'image/png', buffer: photo });
  expect((await uploaded).ok(), 'photo upload').toBeTruthy();
  await typeAndSend(page, text);
  await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(page);
  await waitForAnswer(s, id, '', 60_000);
  await openChat(s, id);
  await loaded(pictures(page).first());
  return id;
}

async function openEdit(page: Page) {
  const picture = pictures(page).first();
  await picture.hover();
  await page.getByTestId('image-edit-open').first().click();
  await expect(page.getByTestId('image-edit-dialog')).toBeVisible();
  await expect(page.getByTestId('image-edit-box')).toBeVisible();
}

/** A point of the picture, in its own pixels, on screen inside the edit dialog. */
async function editPoint(page: Page) {
  const box = page.getByTestId('image-edit-box');
  const b = (await box.boundingBox())!;
  const w = Number(await box.getAttribute('data-w'));
  const h = Number(await box.getAttribute('data-h'));
  return (x: number, y: number): [number, number] => [
    b.x + (x / w) * b.width,
    b.y + (y / h) * b.height,
  ];
}

type History = Record<
  string,
  { versions: { version: number; sha: string; w: number; h: number; by?: string; edit?: string }[] }
>;
const versions = async (s: Session, id: string) =>
  (await (await s.api.get(`/api/image-selection/${id}/versions`)).json()) as History;

/** OKLab of named pixels of two stored versions, decoded in the page. */
async function labs(s: Session, id: string, shas: string[], points: [number, number][]) {
  const bytes = await Promise.all(
    shas.map(async (sha) =>
      (await (await s.api.get(`/api/image-selection/${id}/blobs/${sha}`)).body()).toString(
        'base64',
      ),
    ),
  );
  return s.page.evaluate(
    async ({ bytes, points }) => {
      const lin = (c: number) => {
        const v = c / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      const lab = (r: number, g: number, b: number) => {
        const [lr, lg, lb] = [lin(r), lin(g), lin(b)];
        const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
        const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
        const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
        return [
          0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
        ];
      };
      const out: { lab: number[]; rgb: number[] }[][] = [];
      for (const b64 of bytes) {
        const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        const data = context.getImageData(0, 0, bitmap.width, bitmap.height);
        out.push(
          points.map(([x, y]) => {
            const p = (y * data.width + x) * 4;
            const rgb = [data.data[p], data.data[p + 1], data.data[p + 2]];
            return { rgb, lab: lab(rgb[0], rgb[1], rgb[2]) };
          }),
        );
      }
      return out;
    },
    { bytes, points },
  );
}

const shotOf = (page: Page, testInfo: TestInfo, state: string) =>
  shoot(page, 'image-edit', state, testInfo);

test('recolour on a gradient sky: the whole sky, its shading kept, a soft edge, saved as v2', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 860 } });
  const { page } = alex;
  const id = await photoChat(alex, sunset(), 'sunset.png', 'a sunset e2e-imgedit-recolour');
  await pictures(page).first().scrollIntoViewIfNeeded();
  await shotOf(page, testInfo, 'sunset-before');

  await openEdit(page);
  await page.getByTestId('image-edit-tool-recolour').click();
  await expect(page.getByTestId('image-edit-recolour-hint')).toHaveText('Tap an area to recolour');
  const at = await editPoint(page);
  await page.mouse.click(...at(12, 12));
  await expect(page.getByTestId('image-edit-recolour-hint')).toHaveText(
    'Pick a colour, then Apply',
  );
  await page.getByTestId('image-edit-swatch-8e4ec6').click();
  await page.waitForTimeout(300);
  await shotOf(page, testInfo, 'sunset-recolour-preview');
  await page.getByTestId('image-edit-recolour-apply').click();
  await expect(page.getByTestId('image-edit-save')).toHaveText('Save as v2');
  const saved = page.waitForResponse(
    (r) => r.url().includes('/versions') && r.request().method() === 'POST',
  );
  await page.getByTestId('image-edit-save').click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByTestId('image-edit-dialog')).toHaveCount(0);
  await expect(page.getByTestId('image-version-label')).toHaveText('v2 of 2', { timeout: 30_000 });
  await expect(pictures(page).first().locator('img')).toHaveAttribute('src', /^blob:/);
  await page.mouse.move(0, 0);
  await shotOf(page, testInfo, 'sunset-after');

  const history = Object.values(await versions(alex, id))[0].versions;
  expect(history.map((v) => v.version)).toEqual([1, 2]);
  expect(history[1]).toMatchObject({ by: 'person', edit: 'recolour', w: SUNSET.w, h: SUNSET.h });
  const points: [number, number][] = [
    [6, 40],
    [180, 40],
    [350, 120],
    [180, 220],
    [SUNSET.sun[0], SUNSET.sun[1]],
    [180, SUNSET.hillTop - 2],
    [180, SUNSET.hillTop + 6],
  ];
  const [before, after] = await labs(alex, id, [history[0].sha, history[1].sha], points);
  /* Sky: lightness kept (the gradient's ramp survives), hue now purple across all of it. */
  const purpleHue = Math.atan2(-0.11, 0.1);
  for (const i of [0, 1, 2]) {
    expect(Math.abs(after[i].lab[0] - before[i].lab[0])).toBeLessThan(0.02);
    const hue = Math.atan2(after[i].lab[2], after[i].lab[1]);
    expect(Math.abs(Math.atan2(Math.sin(hue - purpleHue), Math.cos(hue - purpleHue)))).toBeLessThan(
      0.5,
    );
  }
  expect(after[2].lab[0] - after[0].lab[0]).toBeGreaterThan(0.08);
  /* The hill and the sun are untouched, and the edge is the hill's, not a band of sky colour. */
  expect(after[3].rgb).toEqual(before[3].rgb);
  expect(after[4].rgb).toEqual(before[4].rgb);
  expect(after[5].rgb).not.toEqual(before[5].rgb);
  expect(after[6].rgb).toEqual(before[6].rgb);
  await close(alex);
});

test('on a phone: tools at the bottom with their names, crop + rotate + pen + text as one version', async ({
  browser,
}, testInfo) => {
  const phone = await open(browser, 'alex', {
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });
  const { page } = phone;
  const id = await photoChat(phone, sunset(), 'sunset.png', 'a sunset e2e-imgedit-phone');
  await expect(page.getByTestId('image-edit-open').first()).toBeVisible();
  await page.getByTestId('image-edit-open').first().click();
  await expect(page.getByTestId('image-edit-box')).toBeVisible();

  /* The tool row is the last row on a phone, and every tool says its name. */
  const tools = page.getByTestId('image-edit-tools');
  const toolsBox = (await tools.boundingBox())!;
  expect(toolsBox.y + toolsBox.height).toBeGreaterThan(812 - 4);
  for (const name of [
    'Crop',
    'Rotate',
    'Resize',
    'Adjust',
    'Recolour',
    'Pen',
    'Arrow',
    'Box',
    'Text',
    'Eraser',
  ]) {
    await expect(tools.getByRole('button', { name, exact: true })).toHaveText(name);
  }
  await shotOf(page, testInfo, 'phone-tools');

  let at = await editPoint(page);
  const drag = async (a: [number, number], b: [number, number]) => {
    await page.mouse.move(...at(...a));
    await page.mouse.down();
    await page.mouse.move(...at(...b), { steps: 6 });
    await page.mouse.up();
  };
  await drag([20, 20], [340, 220]);
  await page.getByTestId('image-edit-crop-apply').click();
  await expect(page.getByTestId('image-edit-box')).toHaveAttribute('data-w', '320');
  await page.getByTestId('image-edit-tool-rotate').click();
  await page.getByTestId('image-edit-right').click();
  await expect(page.getByTestId('image-edit-box')).toHaveAttribute('data-w', '200');
  await expect(page.getByTestId('image-edit-box')).toHaveAttribute('data-h', '320');

  await page.getByTestId('image-edit-tool-pen').click();
  at = await editPoint(page);
  await drag([30, 40], [160, 260]);
  await page.getByTestId('image-edit-tool-text').click();
  at = await editPoint(page);
  await page.mouse.click(...at(40, 150));
  await page.getByTestId('image-edit-text-input').fill('look here');
  await page.getByTestId('image-edit-text-add').click();
  await shotOf(page, testInfo, 'phone-annotated');

  await page.getByTestId('image-edit-undo').click();
  await page.getByTestId('image-edit-redo').click();
  await page.getByTestId('image-edit-save').click();
  await expect(page.getByTestId('image-edit-dialog')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('image-version-label')).toHaveText('v2 of 2', { timeout: 30_000 });
  const v2 = Object.values(await versions(phone, id))[0].versions[1];
  expect(v2).toMatchObject({ w: 200, h: 320, by: 'person', edit: 'crop, rotate, pen, text' });
  await close(phone);
});

test('a save on top of a version that moved meanwhile is refused, and the edits stay', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1024, height: 768 } });
  const { page } = alex;
  const id = await photoChat(alex, sunset(), 'sunset.png', 'a sunset e2e-imgedit-stale');
  await openEdit(page);
  await page.getByTestId('image-edit-tool-rotate').click();
  await page.getByTestId('image-edit-flip-h').click();
  await page.getByTestId('image-edit-save').click();
  await expect(page.getByTestId('image-version-label')).toHaveText('v2 of 2', { timeout: 30_000 });
  const stored = Object.keys(await versions(alex, id))[0];
  /* The dialog opens on v2; meanwhile another tab saves v3. */
  await openEdit(page);
  await page.getByTestId('image-edit-tool-rotate').click();
  await page.getByTestId('image-edit-flip-v').click();
  const res = await alex.api.post(
    `/api/image-selection/${id}/versions?key=${encodeURIComponent(stored)}&base_version=2&edit=other`,
    { headers: { 'Content-Type': 'image/png' }, data: sunset() },
  );
  expect(res.status()).toBe(200);
  await page.getByTestId('image-edit-save').click();
  await expect(page.getByTestId('image-edit-failed')).toBeVisible();
  await expect(page.getByTestId('image-edit-undo')).toBeEnabled();
  await close(alex);
});
