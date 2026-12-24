import crypto from 'node:crypto';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  agentId,
  close,
  distinctColours,
  expectAlive,
  MOCK_URL,
  open,
  startChat,
  typeAndSend,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';
import { shoot } from './reflow';

/**
 * The first-party CAD card end to end against the live cad-mcp in staging (S15-S20): the render
 * tool's result draws the card, a pick leaves the sandboxed frame as a path, the mock model reads
 * the selection through get_selection and edits through selection_edit, and the card follows the
 * new version with the fates cad-mcp measured.
 */

test.describe.configure({ timeout: 300_000 });

const JS_SHA256 = '40ef6dce61a11f3d93fb3443941f45187f0ecf3e78e2c76a1763dcc937d3ea5a';
const CSS_SHA256 = '93de7b6eac0517a7d35f623007dcb96a93d6b5afd7bbab73fb791ffc8b1109bc';

const card = (page: Page) => page.getByTestId('cad-card').first();
const frame = (page: Page) => page.frameLocator('[data-testid="cad-frame"]');

type Logged = {
  method: string;
  path: string;
  body?: { messages?: { role: string; content: unknown }[] };
};

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content.map((part) => (part as { text?: string }).text ?? '').join('\n');
}

/** The last user turn the mock model received that contains `marker`. */
async function receivedPrompt(marker: string): Promise<string> {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const log: Logged[] = await (await mock.get('/_log')).json();
    const prompts = log
      .filter((entry) => entry.method === 'POST' && entry.path.endsWith('/chat/completions'))
      .map((entry) => {
        const users = (entry.body?.messages ?? []).filter((m) => m.role === 'user');
        return textOf(users[users.length - 1]?.content);
      })
      .filter((text) => text.includes(marker) && !text.startsWith('# Current Chat'));
    return prompts[prompts.length - 1] ?? '';
  } finally {
    await mock.dispose();
  }
}

/** The card is mounted, at `version`, loaded and drawn with more than a blank canvas. */
async function settleCad(page: Page, version?: number) {
  const surface = card(page);
  await expect(surface).toBeVisible({ timeout: 60_000 });
  await surface.scrollIntoViewIfNeeded().catch(() => surface.scrollIntoViewIfNeeded());
  if (version != null) {
    await expect(surface).toHaveAttribute('data-version', String(version), { timeout: 90_000 });
  }
  await expect(surface.getByTestId('cad-loading')).toHaveCount(0, { timeout: 90_000 });
  const canvas = frame(page).locator('canvas');
  await expect(canvas).toBeVisible({ timeout: 90_000 });
  await expect
    .poll(async () => distinctColours(page, await canvas.screenshot()), { timeout: 60_000 })
    .toBeGreaterThan(3);
}

interface Projected {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

/** Project a model point through the frame's camera to the canvas CSS pixel it sits at. */
async function projectPoint(page: Page, point: [number, number, number]): Promise<Projected> {
  return page.evaluate(
    (pt) =>
      new Promise<Projected>((resolve, reject) => {
        const el = document.querySelector('[data-testid="cad-frame"]') as HTMLIFrameElement | null;
        if (!el || !el.contentWindow) {
          reject(new Error('no CAD frame on the page'));
          return;
        }
        const id = `p${Date.now()}`;
        const onMessage = (event: MessageEvent) => {
          const data = event.data as {
            type?: string;
            id?: string;
            x?: number;
            y?: number;
            width?: number;
            height?: number;
            visible?: boolean;
          };
          if (
            event.source !== el.contentWindow ||
            data?.type !== 'cad:projected' ||
            data?.id !== id
          ) {
            return;
          }
          window.removeEventListener('message', onMessage);
          clearTimeout(timer);
          resolve({
            x: Number(data.x),
            y: Number(data.y),
            width: Number(data.width),
            height: Number(data.height),
            visible: !!data.visible,
          });
        };
        const timer = setTimeout(() => {
          window.removeEventListener('message', onMessage);
          reject(new Error('cad:project timed out'));
        }, 10_000);
        window.addEventListener('message', onMessage);
        el.contentWindow.postMessage({ type: 'cad:project', point: pt, id }, '*');
      }),
    point,
  );
}

/** A synthetic tap on the frame canvas at the projected point, optionally shift-held. */
async function tapPoint(page: Page, point: [number, number, number], shift = false) {
  const at = await projectPoint(page, point);
  expect(at.visible, `point ${point.join(',')} is inside the frame`).toBe(true);
  await frame(page)
    .locator('canvas')
    .click({
      position: { x: Math.round(at.x), y: Math.round(at.y) },
      modifiers: shift ? ['Shift'] : [],
    });
}

/** Start a chat with the CAD designer agent and its first render. */
async function cadChat(
  s: Session,
  prompt: string,
  answer: string,
): Promise<{ id: string; version: number }> {
  const cad = await agentId(s, 'CAD designer');
  const id = await startChat(s, prompt, { url: `/c/new?agent_id=${cad}`, until: answer });
  await settleCad(s.page);
  const version = Number(await card(s.page).getAttribute('data-version'));
  expect(version, 'the card names its render version').toBeGreaterThan(0);
  return { id, version };
}

test('the vendored viewer and its policy are served from the app origin, and the frame stays dark', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const { id, version } = await cadChat(
    alex,
    'e2e-cadlive cade2e-bracket build the bracket',
    'Rendered bracket',
  );
  const js = await page.request.get('/cad-viewer/three-cad-viewer.esm.min.js');
  const css = await page.request.get('/cad-viewer/three-cad-viewer.css');
  expect(
    crypto
      .createHash('sha256')
      .update(await js.body())
      .digest('hex'),
  ).toBe(JS_SHA256);
  expect(
    crypto
      .createHash('sha256')
      .update(await css.body())
      .digest('hex'),
  ).toBe(CSS_SHA256);

  // The frame is opaque-origin: after its srcdoc loads, nothing asks the network for anything.
  const requests: string[] = [];
  page.on('request', (request) => {
    const owner = request.frame();
    if (owner && owner.url().startsWith('about:')) {
      requests.push(request.url());
    }
  });
  await page.reload();
  await settleCad(page, version);
  await page.waitForTimeout(500);
  expect(requests, 'requests made by the sandboxed frame').toEqual([]);

  const srcdoc = await card(page).getByTestId('cad-frame').getAttribute('srcdoc');
  expect(srcdoc).toContain("default-src 'none'");
  expect(srcdoc).toContain("connect-src 'none'");
  expect(srcdoc).not.toContain('<script src');
  expect(srcdoc).not.toContain('<link ');
  await expectAlive(alex);
  await close(alex);
  expect(id).toBeTruthy();
});

test('S15: tap a hole on the bracket and make it 6 mm', async ({ browser }, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const { id, version } = await cadChat(
    alex,
    'e2e-cadlive cade2e-bracket build the bracket',
    'Rendered bracket',
  );
  const c = card(page);

  await c.getByTestId('cad-select').click();
  await expect(c.getByTestId('cad-filter-face')).toHaveAttribute('aria-pressed', 'true');
  // The hole wall at (15, 0), on its far side as the iso camera sees into it.
  await tapPoint(page, [13.23, 1.77, 0]);
  await expect(page.getByTestId('selection-chip')).toContainText('1 face - bracket');
  await expect(c.getByTestId('cad-pick-label')).toContainText('hole d=5 mm');
  await shoot(page, 'cad-selection', 's15-selected', testInfo);

  await typeAndSend(page, 'make this hole 6 mm cade2e-hole');
  await waitForAnswer(alex, id, 'Edited v', 120_000);
  await settleCad(page, version + 1);
  await expect(page.getByTestId('selection-chip')).toContainText('1 face - bracket');
  await expect(page.getByTestId('selection-fate')).toHaveAttribute('data-fate', 'moved');
  await expect(c.getByTestId('cad-pick-label')).toContainText('hole d=6 mm');
  await expect(page.getByTestId('also-changed')).toBeVisible();
  await shoot(page, 'cad-selection', 's15-v2', testInfo);

  // The earlier version is one click away, and Restore copies it forward.
  await c.getByTestId('version-older').click();
  await expect(c.getByTestId('version-label')).toHaveText(`v${version}`);
  await expect(c.getByTestId('version-restore')).toBeVisible();
  await c.getByTestId('version-newer').click();
  await expect(c.getByTestId('version-label')).toHaveText(`v${version + 1}`);
  await expectAlive(alex);
  await close(alex);
});

test('S15 goes wrong: the server measured another diameter than asked', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const { id, version } = await cadChat(
    alex,
    'e2e-cadlive cade2e-bracket build the bracket',
    'Rendered bracket',
  );
  const c = card(page);
  await c.getByTestId('cad-select').click();
  await tapPoint(page, [13.23, 1.77, 0]);
  await expect(page.getByTestId('selection-chip')).toContainText('1 face - bracket');

  /* Asked 8 mm, the source moved the hole to 6 mm: cad-mcp's check_op says so beside the strip. */
  await typeAndSend(page, 'make it 8 mm cade2e-wrong');
  await waitForAnswer(alex, id, 'Edited v', 120_000);
  await settleCad(page, version + 1);
  const note = c.getByTestId('cad-op-not-met');
  await expect(note).toBeVisible({ timeout: 30_000 });
  await expect(note).toContainText('asked hole');
  await expect(note).toContainText('"d": 8');
  await shoot(page, 'cad-selection', 's15-op-not-met', testInfo);
  await expectAlive(alex);
  await close(alex);
});

test('S16: four vertical edges are filleted 2 mm and become four faces', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const { id, version } = await cadChat(
    alex,
    'e2e-cadlive cade2e-box build the box',
    'Rendered box',
  );
  const c = card(page);

  /* Leave the composer, where typing an e is a message, so the card's shortcut sees it. */
  await c.getByTestId('cad-select').click();
  await page.keyboard.press('e');
  await expect(c.getByTestId('cad-filter-edge')).toHaveAttribute('aria-pressed', 'true');
  const corners: [number, number, number][] = [
    [-30, -20, 0],
    [-30, 20, 0],
    [30, -20, 0],
    [30, 20, 0],
  ];
  for (const [i, point] of corners.entries()) {
    await tapPoint(page, point, i > 0);
  }
  await expect(page.getByTestId('selection-chip')).toContainText('4 edges - box');
  await shoot(page, 'cad-selection', 's16-selected', testInfo);

  await typeAndSend(page, 'fillet 2 mm cade2e-fillet');
  await waitForAnswer(alex, id, 'Edited v', 120_000);
  await settleCad(page, version + 1);
  await expect(c.getByTestId('cad-op-not-met')).toHaveCount(0);
  const replaced = page.getByTestId('selection-fate').filter({ hasText: 'replaced by 4 faces' });
  await expect(replaced).toBeVisible({ timeout: 30_000 });
  await replaced.click();
  await expect(page.getByTestId('selection-chip')).toContainText('4 faces - box');
  await shoot(page, 'cad-selection', 's16-replaced', testInfo);

  const modelId = await c.getAttribute('data-model-id');
  const topo = await (
    await alex.api.get(`/api/letibot/cad/${modelId}/v/${version + 1}/topology.json`)
  ).json();
  const fillets = (topo.faces as { surface?: string; radius?: number }[]).filter(
    (face) => face.surface === 'cylinder' && Math.abs((face.radius ?? 0) - 2) < 0.01,
  );
  expect(fillets.length, 'four cylindrical faces of radius 2').toBe(4);
  await expectAlive(alex);
  await close(alex);
});

test('S17: a body in an assembly is 10% taller through PARAMS', async ({ browser }, testInfo) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1024, height: 768 } });
  const { page } = alex;
  const { id, version } = await cadChat(
    alex,
    'e2e-cadlive cade2e-two build the enclosure',
    'Rendered enclosure',
  );
  const c = card(page);

  const lid = c.locator('[data-testid="cad-tree-item"][data-sel-path="body/1"]');
  await lid.click();
  await expect(page.getByTestId('selection-chip')).toContainText('1 body - 1');
  await typeAndSend(page, 'make it 10% taller cade2e-taller');
  await waitForAnswer(alex, id, 'Edited v', 120_000);
  await settleCad(page, version + 1);
  await expect(page.getByTestId('selection-fate')).toHaveAttribute('data-fate', 'moved');
  await expect(c.getByTestId('cad-pick-label')).toContainText('60x40x13.2');
  await shoot(page, 'cad-selection', 's17-v2', testInfo);

  const modelId = await c.getAttribute('data-model-id');
  const topo = await (
    await alex.api.get(`/api/letibot/cad/${modelId}/v/${version + 1}/topology.json`)
  ).json();
  const sizes = (topo.bodies as { path: string; size_mm: number[] }[]).map((body) => [
    body.path,
    body.size_mm,
  ]);
  expect(sizes).toEqual([
    ['body/0', [60, 40, 5]],
    ['body/1', [60, 40, 13.2]],
  ]);
  await expectAlive(alex);
  await close(alex);
});

test('S18: "thicker" moves the selected top face along its normal', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const { id, version } = await cadChat(
    alex,
    'e2e-cadlive cade2e-thin build the plate',
    'Rendered plate',
  );
  const c = card(page);

  await c.getByTestId('cad-select').click();
  await tapPoint(page, [0, 0, 3]);
  await expect(page.getByTestId('selection-chip')).toContainText('1 face - plate');
  await expect(c.getByTestId('cad-pick-label')).toContainText('normal +Z');

  await typeAndSend(page, 'thicker cade2e-thicker');
  await waitForAnswer(alex, id, '4 mm, was 3', 120_000);
  await settleCad(page, version + 1);
  await expect(page.getByTestId('selection-fate')).toHaveAttribute('data-fate', 'moved');
  await shoot(page, 'cad-selection', 's18-v2', testInfo);

  const modelId = await c.getAttribute('data-model-id');
  const topo = await (
    await alex.api.get(`/api/letibot/cad/${modelId}/v/${version + 1}/topology.json`)
  ).json();
  const top = (topo.faces as { centroid?: number[]; normal?: number[] }[]).find(
    (face) => (face.normal?.[2] ?? 0) > 0.99,
  );
  const bottom = (topo.faces as { centroid?: number[]; normal?: number[] }[]).find(
    (face) => (face.normal?.[2] ?? 0) < -0.99,
  );
  expect(top?.centroid?.[2]).toBeCloseTo(4, 3);
  expect(bottom?.centroid?.[2]).toBeCloseTo(0, 3);
  await expectAlive(alex);
  await close(alex);
});

test('S19: a slot splits the selected top face, and the parts can be kept', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const { id, version } = await cadChat(
    alex,
    'e2e-cadlive cade2e-plate build the plate',
    'Rendered plate',
  );
  const c = card(page);

  await c.getByTestId('cad-select').click();
  await tapPoint(page, [0, 0, 5]);
  await expect(page.getByTestId('selection-chip')).toContainText('1 face - plate');
  await typeAndSend(page, 'cut a 4 mm slot across the top cade2e-slot');
  await waitForAnswer(alex, id, 'Edited v', 120_000);
  await settleCad(page, version + 1);

  const split = page.getByTestId('selection-fate').filter({ hasText: 'split in 2' });
  await expect(split).toBeVisible({ timeout: 30_000 });
  await split.click();
  const parts = page.getByTestId('selection-part');
  await expect(parts).toHaveCount(2);
  await expect(parts.first()).toContainText('40x28');
  await shoot(page, 'cad-selection', 's19-split', testInfo);

  await parts.first().click();
  await expect(page.getByTestId('selection-chip')).toContainText('1 face - plate');
  await expect(page.getByTestId('selection-fate')).toHaveCount(0);
  await expectAlive(alex);
  await close(alex);
});

test('S19: a face whose boss was deleted goes stale and is never sent as current', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex');
  const { page } = alex;
  const { id, version } = await cadChat(
    alex,
    'e2e-cadlive cade2e-boss build the plate',
    'Rendered plate',
  );
  const c = card(page);

  await c.getByTestId('cad-select').click();
  await tapPoint(page, [0, 0, 11.5]);
  await expect(page.getByTestId('selection-chip')).toContainText('1 face - plate');
  await typeAndSend(page, 'remove the boss cade2e-gone');
  await waitForAnswer(alex, id, 'Edited v', 120_000);
  await settleCad(page, version + 1);

  const chip = page.getByTestId('selection-chip');
  await expect(chip).toHaveAttribute('data-stale', 'true', { timeout: 30_000 });
  await expect(chip).toContainText(`face - gone in v${version + 1}`);
  await expect(chip.locator('span').first()).toHaveClass(/line-through/);
  await shoot(page, 'cad-selection', 's19-stale', testInfo);

  /* With nothing live selected, the next message carries no selection hint and no stale path. */
  await typeAndSend(page, 'what is there now');
  await waitForAnswer(alex, id, 'Mock reply', 60_000);
  const prompt = await receivedPrompt('what is there now');
  expect(prompt).not.toContain('[selection:');
  expect(prompt).not.toContain('body/plate/face/10');
  await expectAlive(alex);
  await close(alex);
});

test('S20: a phone picks edges through the bottom sheet and cycles the fingertip candidates', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const { page } = alex;
  const { id } = await cadChat(
    alex,
    'e2e-cadlive cade2e-bracket build the bracket',
    'Rendered bracket',
  );
  const c = card(page);
  await expect(c).toHaveAttribute('data-tier', 'phone');

  await c.getByTestId('cad-select').click();
  await tapPoint(page, [0, 0, 2.5]);
  await expect(page.getByTestId('selection-chip')).toContainText('1 face - bracket');
  const sheet = c.getByTestId('cad-bottom-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('60x40');
  const outer = sheet.getByTestId('cad-edge-group').filter({ hasText: 'outer edges' });
  await expect(outer).toContainText('4 outer edges');
  await expect(sheet.getByTestId('cad-edge-group').filter({ hasText: 'hole rims' })).toContainText(
    '4 hole rims',
  );
  await shoot(page, 'cad-selection', 's20-sheet', testInfo);

  await outer.click();
  await expect(page.getByTestId('selection-chip')).toContainText('4 edges - bracket');
  await expect(sheet).toHaveCount(0);

  /* Switch to Edge and tap a top corner: several edges are under the fingertip and cycle. */
  await page.getByTestId('selection-chip-clear').click();
  await c.getByTestId('cad-filter-edge').click();
  await tapPoint(page, [-30, -20, 2.5]);
  await expect(page.getByTestId('cad-edge-next')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('cad-pick-label')).toContainText(/edge \d+ - /);
  const first = await page.getByTestId('cad-pick-label').innerText();
  await page.getByTestId('cad-edge-next').click();
  await expect
    .poll(async () => page.getByTestId('cad-pick-label').innerText(), { timeout: 15_000 })
    .not.toBe(first);
  await shoot(page, 'cad-selection', 's20-cycle', testInfo);
  await expectAlive(alex);
  await close(alex);
  expect(id).toBeTruthy();
});
