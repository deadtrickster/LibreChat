import zlib from 'zlib';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  close,
  conversationId,
  expectAlive,
  MOCK_URL,
  open,
  openChat,
  startChat,
  typeAndSend,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * Selection on pictures (S4, S5, S8): a lasso around the car on a generated street and a wand
 * on an attached photo become a region the model receives as a block and a crop; a region
 * replace (what the edit tool calls) makes v2 through the image editor, with every pixel
 * outside the region kept; the editor down leaves the selection and a Retry; on a kid's account
 * one tap selects and the selection always goes with the message. The mock editor answers every
 * masked edit with the same magenta picture.
 */

type Logged = {
  method: string;
  path: string;
  body?: { messages?: { role: string; content: unknown }[] };
};

type Part = { type?: string; text?: string; image_url?: { url?: string } | string };

/** The last user turn the mock model received whose text contains `marker`, as its parts. */
async function receivedTurn(marker: string): Promise<{ text: string; images: number }> {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const log: Logged[] = await (await mock.get('/_log')).json();
    const turns = log
      .filter((entry) => entry.method === 'POST' && entry.path.endsWith('/chat/completions'))
      .map((entry) => {
        const users = (entry.body?.messages ?? []).filter((m) => m.role === 'user');
        const content = users[users.length - 1]?.content;
        const parts: Part[] = Array.isArray(content)
          ? (content as Part[])
          : [{ type: 'text', text: String(content ?? '') }];
        return {
          text: parts.map((part) => part.text ?? '').join('\n'),
          images: parts.filter((part) => part.type === 'image_url').length,
        };
      })
      .filter((turn) => turn.text.includes(marker));
    return turns[turns.length - 1] ?? { text: '', images: 0 };
  } finally {
    await mock.dispose();
  }
}

async function imagegen(body: Record<string, unknown> = {}) {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    return (await (await mock.post('/_mock/imagegen', { data: body })).json()) as {
      down: boolean;
      edits: { image_id: string; mask: string; instruction: string }[];
    };
  } finally {
    await mock.dispose();
  }
}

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

const inBox = (x: number, y: number, [bx, by, bw, bh]: number[]) =>
  x >= bx && x < bx + bw && y >= by && y < by + bh;

/**
 * A landscape: a pale sky split in two by a tall tree, a white wall touching the sky that a
 * wide colour range spills into, and green ground. 400x260.
 */
const LANDSCAPE = { w: 400, h: 260 };
const TALL_TREE = [150, 0, 30, 260];
const WALL = [280, 70, 90, 120];
const landscape = () =>
  png(LANDSCAPE.w, LANDSCAPE.h, (x, y) => {
    if (inBox(x, y, TALL_TREE)) {
      return [40, 110, 50];
    }
    if (inBox(x, y, WALL)) {
      return [245, 245, 245];
    }
    if (y < 120) {
      return [200 + (y % 3), 220 + (x % 4), 250];
    }
    return [70, 150, 60];
  });

/** A museum photo: a grey hall with one odd blue object in the corner. 360x240. */
const MUSEUM = { w: 360, h: 240 };
const ODD = [290, 170, 40, 40];
const museum = () =>
  png(MUSEUM.w, MUSEUM.h, (x, y) => (inBox(x, y, ODD) ? [30, 60, 200] : [150, 140, 130]));

const pictures = (page: Page) => page.getByRole('button', { name: /^View .* in dialog$/ });

async function loaded(picture: Locator) {
  await picture.scrollIntoViewIfNeeded();
  await expect
    .poll(() => picture.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
}

/** A point of the picture (in its own pixels) on screen, inside the editor. */
async function editorPoint(page: Page, size: { w: number; h: number }) {
  const box = (await page.getByTestId('image-select-box').boundingBox())!;
  return (x: number, y: number): [number, number] => [
    box.x + (x / size.w) * box.width,
    box.y + (y / size.h) * box.height,
  ];
}

/** Sends a photo with a line of text, and waits for the answer and the photo on screen. */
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

/** What the edit tool does with the selected region: one replace through the image editor. */
async function replaceRegion(s: Session, id: string, instruction: string) {
  const selection = await (await s.api.get(`/api/selection/${id}`)).json();
  const entry = selection.entries.find(
    (one: { ref: { type: string } }) => one.ref.type === 'image',
  );
  expect(entry, 'an image region is selected').toBeTruthy();
  return s.api.post(`/api/image-selection/${id}/apply`, {
    data: { ref: entry.ref, base_version: entry.ref.version, op: 'replace', args: { instruction } },
  });
}

/** Pixels outside `box` (grown by `grow`) that differ between two stored versions. */
async function changedOutside(
  s: Session,
  id: string,
  shas: [string, string],
  box: number[],
  grow: number,
): Promise<{ outside: number; changed: number; inside: number }> {
  const bytes = await Promise.all(
    shas.map(async (sha) =>
      (await s.api.get(`/api/image-selection/${id}/blobs/${sha}`))
        .body()
        .then((b) => b.toString('base64')),
    ),
  );
  return s.page.evaluate(
    async ({ bytes, box, grow }) => {
      const decode = async (b64: string) => {
        const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context = canvas.getContext('2d')!;
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [a, b] = await Promise.all(bytes.map(decode));
      let outside = 0;
      let changed = 0;
      let inside = 0;
      for (let y = 0; y < a.height; y++) {
        for (let x = 0; x < a.width; x++) {
          const p = (y * a.width + x) * 4;
          const same =
            a.data[p] === b.data[p] &&
            a.data[p + 1] === b.data[p + 1] &&
            a.data[p + 2] === b.data[p + 2];
          const near =
            x >= box[0] - grow &&
            x < box[0] + box[2] + grow &&
            y >= box[1] - grow &&
            y < box[1] + box[3] + grow;
          if (near) {
            inside += same ? 0 : 1;
          } else {
            outside += 1;
            changed += same ? 0 : 1;
          }
        }
      }
      return { outside, changed, inside };
    },
    { bytes, box, grow },
  );
}

const versions = async (s: Session, id: string) =>
  (await (await s.api.get(`/api/image-selection/${id}/versions`)).json()) as Record<
    string,
    { versions: { version: number; sha: string; mask?: string }[]; failed?: { error: string } }
  >;

test.beforeEach(async () => {
  await imagegen({ down: false, reset: true });
});

test('S4: a lasso around the car, "replace with a bicycle", and v2 changes only the region', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await startChat(alex, 'draw a street e2e-street', { until: 'Tool finished' });
  /* The street; the crop sent with the prompt appears below it as a picture too. */
  const picture = pictures(page).first();
  await loaded(picture);

  await picture.hover();
  await page.getByTestId('image-select-open').last().click();
  await expect(page.getByTestId('image-select-editor')).toBeVisible();
  await expect(page.getByTestId('image-tool-lasso')).toHaveAttribute('aria-pressed', 'true');
  const at = await editorPoint(page, { w: 480, h: 300 });
  /* The car is 200,180 120x60; the lasso goes round it with a margin. */
  const lasso: [number, number][] = [
    [188, 168],
    [260, 160],
    [334, 168],
    [340, 210],
    [334, 252],
    [260, 258],
    [188, 252],
    [182, 210],
  ];
  await page.mouse.move(...at(...lasso[0]));
  await page.mouse.down();
  for (const point of [...lasso.slice(1), lasso[0]]) {
    await page.mouse.move(...at(...point), { steps: 4 });
  }
  await page.mouse.up();
  const label = page.getByTestId('image-select-label');
  await expect(label).toHaveText(/^region (9|10|11)%$/);
  await page.getByTestId('image-select-done').click();
  await expect(page.getByTestId('image-select-editor')).toHaveCount(0);
  await expect(page.getByTestId('image-selection-outline').last()).toBeVisible();
  const chip = page.getByTestId('selection-chip');
  await expect(chip).toHaveText(/^region (9|10|11)% - /);

  /* Added to the prompt: the block rides with the words and the crop as a picture. */
  const crop = page.waitForResponse(
    (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
  );
  await page.getByTestId('selection-chip-add').click();
  await expect(page.getByTestId('selection-attached')).toContainText('1 region');
  expect((await crop).ok(), 'the crop is uploaded with the prompt').toBeTruthy();
  await typeAndSend(page, 'replace with a bicycle sel-e2e-s4');
  await expect
    .poll(async () => (await receivedTurn('sel-e2e-s4')).text, { timeout: 60_000 })
    .toContain('```selection');
  const turn = await receivedTurn('sel-e2e-s4');
  expect(turn.text).toMatch(/selected: 1 region in image "[^"]+" \(480x300\) v1/);
  expect(turn.text).toMatch(
    /- region\/[0-9a-f]{64} "region \d+%" \(lasso, xywh=pixel:1[89]\d,16\d,1[45]\d,9\d, /,
  );
  expect(turn.text).toContain('#d21e1e');
  expect(turn.images, 'the model sees the crop').toBeGreaterThanOrEqual(1);
  await waitForAnswer(alex, id, 'Mock reply: Attached image');

  /* The edit tool's replace: v2 from the editor, through the region's mask. */
  const res = await replaceRegion(alex, id, 'replace with a bicycle');
  expect(res.status(), await res.text()).toBe(200);
  const edit = await res.json();
  expect(edit.version).toMatchObject({
    version: 2,
    parent: 1,
    instruction: 'replace with a bicycle',
  });
  const sent = await imagegen();
  expect(sent.edits).toHaveLength(1);
  expect(sent.edits[0].mask).toMatch(/^img-e2e-up\d+$/);
  expect(sent.edits[0].instruction).toBe('replace with a bicycle');

  await expect(page.getByTestId('image-version-label')).toHaveText('v2 of 2', { timeout: 30_000 });
  await expect(picture.locator('img')).toHaveAttribute('src', /^blob:/);
  await expect(page.getByTestId('selection-chip-edited')).toHaveText('edited');
  const [v1, v2] = Object.values(await versions(alex, id))[0].versions;
  /* The lasso's box grown by the mask's 8 px edge: nothing outside it changed, the car did. */
  const diff = await changedOutside(alex, id, [v1.sha, v2.sha], [182, 160, 158, 98], 9);
  expect(diff.changed, 'pixels changed outside the region').toBe(0);
  expect(diff.outside).toBeGreaterThan(100_000);
  expect(diff.inside).toBeGreaterThan(5_000);

  /* One step back shows v1, the original. */
  await page.getByTestId('image-version-prev').click();
  await expect(page.getByTestId('image-version-label')).toHaveText('v1 of 2');
  await expect(picture.locator('img')).not.toHaveAttribute('src', /^blob:/);

  await page.getByTestId('selection-chip-clear').click();
  await expectAlive(alex);
  await close(alex);
});

test('S4: the image editor is down; the selection stays and the picture offers Retry', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const id = await startChat(alex, 'another street e2e-street', { until: 'Tool finished' });
  const picture = pictures(page).last();
  await loaded(picture);
  await picture.hover();
  await page.getByTestId('image-select-open').last().click();
  await page.getByTestId('image-tool-rect').click();
  const at = await editorPoint(page, { w: 480, h: 300 });
  await page.mouse.move(...at(195, 175));
  await page.mouse.down();
  await page.mouse.move(...at(325, 245), { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('image-select-label')).toHaveText(/^region \d+%$/);
  await page.getByTestId('image-select-done').click();

  await imagegen({ down: true });
  const down = await replaceRegion(alex, id, 'replace with a bicycle');
  expect(down.status()).toBe(502);
  expect((await down.json()).error).toBe('the image editor is unreachable');

  await openChat(alex, id);
  await expect(page.getByTestId('image-edit-failed')).toContainText(
    'The picture editor is offline. Nothing was changed.',
    { timeout: 30_000 },
  );
  await expect(page.getByTestId('selection-chip')).toHaveText(/^region \d+% - /);

  await imagegen({ down: false });
  await page.getByTestId('image-edit-retry').click();
  await expect(page.getByTestId('image-version-label')).toHaveText('v2 of 2', { timeout: 30_000 });
  await expect(page.getByTestId('image-edit-failed')).toHaveCount(0);
  expect((await imagegen()).edits).toHaveLength(1);
  await page.getByTestId('selection-chip-clear').click();
  await expectAlive(alex);
  await close(alex);
});

test('S5: on a phone, the wand takes the sky in two taps, the slider bounds it, "make it sunset"', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex', {
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
  });
  const { page } = alex;
  const id = await photoChat(alex, landscape(), 'landscape.png', 'my photo sel-e2e-s5-photo');

  await page.getByTestId('image-select-open').last().tap();
  await expect(page.getByTestId('image-select-editor')).toBeVisible();
  await page.getByTestId('image-tool-wand').tap();
  const at = await editorPoint(page, LANDSCAPE);
  const label = page.getByTestId('image-select-label');

  /* The left sky, then the right: the tree splits the sky, the second tap adds. */
  await page.touchscreen.tap(...at(60, 40));
  await expect(label).toHaveText('region 17%');
  await page.touchscreen.tap(...at(240, 30));
  await expect(label).toHaveText('region 38%');
  const both = await label.textContent();

  /* A wide range spills into the white wall; lowering it takes the wall back out. */
  await page.getByTestId('image-tolerance').fill('80');
  await expect(label).not.toHaveText(both!);
  await page.getByTestId('image-tolerance').fill('20');
  await expect(label).toHaveText(both!);

  /* Two fingers zoom; one finger never scrolls the page under the editor. */
  const cdp = await page.context().newCDPSession(page);
  const centre = at(200, 200);
  const touch = (points: [number, number][]) =>
    points.map(([x, y], i) => ({ x, y, id: i + 1, radiusX: 2, radiusY: 2, force: 1 }));
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: touch([
      [centre[0] - 30, centre[1]],
      [centre[0] + 30, centre[1]],
    ]),
  });
  for (const spread of [50, 80, 110]) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: touch([
        [centre[0] - spread, centre[1]],
        [centre[0] + spread, centre[1]],
      ]),
    });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect
    .poll(() =>
      page
        .getByTestId('image-select-box')
        .evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a),
    )
    .toBeGreaterThan(1.5);
  await expect(label).toHaveText(both!);
  const scrolled = await page.evaluate(() => window.scrollY);
  expect(scrolled).toBe(0);

  const crop = page.waitForResponse(
    (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
  );
  await page.getByTestId('image-select-attach').tap();
  await expect(page.getByTestId('image-select-editor')).toHaveCount(0);
  await expect(page.getByTestId('selection-attached')).toContainText('1 region');
  await expect(page.getByTestId('selection-chip')).toHaveText('region 38% - landscape');
  expect((await crop).ok(), 'the crop is uploaded with the prompt').toBeTruthy();
  await typeAndSend(page, 'make it sunset sel-e2e-s5');
  await expect
    .poll(async () => (await receivedTurn('sel-e2e-s5')).text, { timeout: 60_000 })
    .toContain('```selection');
  const turn = await receivedTurn('sel-e2e-s5');
  expect(turn.text).toMatch(/selected: 1 region in image "landscape" \(400x260\) v1/);
  expect(turn.text).toContain('(wand, xywh=pixel:0,0,400,120, 38.4% of 400x260');
  await waitForAnswer(alex, id, 'Mock reply: Attached image');

  const res = await replaceRegion(alex, id, 'make it sunset');
  expect(res.status(), await res.text()).toBe(200);
  await expect(page.getByTestId('image-version-label')).toHaveText('v2 of 2', { timeout: 30_000 });
  const [v1, v2] = Object.values(await versions(alex, id))[0].versions;
  /* Below the sky (and its 8 px edge) the photo is untouched; the trees and the wall too. */
  const diff = await changedOutside(alex, id, [v1.sha, v2.sha], [0, 0, 400, 120], 9);
  expect(diff.changed).toBe(0);
  await page.getByTestId('selection-chip-clear').tap();
  await expectAlive(alex);
  await close(alex);
});

test('S8: on a kid account one tap selects, a second tap moves it, and it always goes', async ({
  browser,
}) => {
  const pip = await open(browser, 'pip', {
    hasTouch: true,
    viewport: { width: 820, height: 1180 },
  });
  const { page } = pip;
  await photoChat(pip, museum(), 'museum.png', 'from the museum sel-e2e-s8-photo');
  const picture = pictures(page).first();
  const img = picture.locator('img');

  /* One tap on the odd object: no Select, no viewer, a circle and an attached chip. */
  const box = (await img.boundingBox())!;
  /* The picture is drawn contained in its box: letterboxed on one axis. */
  const scale = Math.min(box.width / MUSEUM.w, box.height / MUSEUM.h);
  const left = box.x + (box.width - MUSEUM.w * scale) / 2;
  const top = box.y + (box.height - MUSEUM.h * scale) / 2;
  const tapAt = (x: number, y: number) => page.touchscreen.tap(left + x * scale, top + y * scale);
  await tapAt(ODD[0] + 20, ODD[1] + 20);
  await expect(page.getByTestId('image-selection-outline').first().locator('circle')).toHaveCount(
    1,
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('selection-attached')).toContainText('1 region');
  const chip = page.getByTestId('selection-chip');
  await expect(chip).toHaveText(/^region \d+% - museum$/);
  const first = await page
    .getByTestId('image-selection-outline')
    .first()
    .locator('circle')
    .getAttribute('cx');

  /* The tap landed wrong: tapping again moves the circle. */
  await tapAt(60, 60);
  await expect
    .poll(() =>
      page.getByTestId('image-selection-outline').first().locator('circle').getAttribute('cx'),
    )
    .not.toBe(first);
  const crop = page.waitForResponse(
    (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
  );
  await tapAt(ODD[0] + 20, ODD[1] + 20);
  await expect
    .poll(() =>
      page.getByTestId('image-selection-outline').first().locator('circle').getAttribute('cx'),
    )
    .toBe(first);
  expect((await crop).ok(), 'the crop of the tapped thing is uploaded').toBeTruthy();

  const restaged = page.waitForResponse(
    (r) => r.url().includes('/api/files/images') && r.request().method() === 'POST',
  );
  await typeAndSend(page, 'what is this? sel-e2e-s8');
  await expect
    .poll(async () => (await receivedTurn('sel-e2e-s8')).text, { timeout: 60_000 })
    .toContain('```selection');
  const turn = await receivedTurn('sel-e2e-s8');
  expect(turn.text).toMatch(
    /\(tap, xywh=pixel:29\d,1[78]\d,3\d,3\d, \d+\.\d% of 360x240, colours #1e3cc8/,
  );
  expect(turn.images, 'the crop of the tapped thing').toBeGreaterThanOrEqual(1);

  /* The next question carries it again, with nothing pressed. */
  await expect(page.getByTestId('selection-attached')).toContainText('1 region', {
    timeout: 15_000,
  });
  expect((await restaged).ok(), 'the crop is staged again').toBeTruthy();
  await typeAndSend(page, 'and how old is it? sel-e2e-s8-again');
  await expect
    .poll(async () => (await receivedTurn('sel-e2e-s8-again')).text, { timeout: 60_000 })
    .toContain('```selection');
  await page.getByTestId('selection-chip-clear').tap();
  await expectAlive(pip);
  await close(pip);
});
