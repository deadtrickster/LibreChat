import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { close, MOCK_URL, open, startChat, typeAndSend, waitForAnswer } from './helpers';
import type { Session } from './helpers';
import { shoot } from './reflow';

/**
 * Picture edits as proposals. The model's region replace, asked as a proposal or in a chat that
 * asks first, leaves the picture at its version and shows a card: Before and After, Accept,
 * Edit, Reject. Accept makes it the next version and tells the model at once; Reject keeps the
 * picture and rides with the next message; Edit opens the toolbar on the proposed pixels and
 * saves the model's version and then the person's. A plain toolbar save is told to the model too.
 */

type Logged = {
  method: string;
  path: string;
  body?: { messages?: { role: string; content: unknown }[] };
};

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? (content as { text?: string }[]).map((part) => part.text ?? '').join('\n')
    : String(content ?? '');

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

async function imagegen(body: Record<string, unknown> = {}) {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    await mock.post('/_mock/imagegen', { data: body });
  } finally {
    await mock.dispose();
  }
}

const picture = (page: Page) => page.getByRole('button', { name: /^View .* in dialog$/ }).first();

/** The street picture with a rectangle round the car, the editor closed again. */
async function selectCar(page: Page) {
  const pic = picture(page);
  await pic.scrollIntoViewIfNeeded();
  await expect
    .poll(() => pic.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  await pic.hover();
  await page.getByTestId('image-select-open').first().click();
  await page.getByTestId('image-tool-rect').click();
  const b = (await page.getByTestId('image-select-box').boundingBox())!;
  const at = (x: number, y: number): [number, number] => [
    b.x + (x / 480) * b.width,
    b.y + (y / 300) * b.height,
  ];
  await page.mouse.move(...at(190, 170));
  await page.mouse.down();
  await page.mouse.move(...at(330, 250), { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId('image-select-label')).toContainText('region');
  await page.getByTestId('image-select-done').click();
  await expect(page.getByTestId('selection-chip')).toBeVisible();
}

type History = Record<
  string,
  {
    versions: { version: number; by?: string; proposal?: string; edit?: string }[];
    proposals?: { id: string; state: string; base_version: number }[];
  }
>;
const history = async (s: Session, id: string) =>
  Object.values(
    (await (await s.api.get(`/api/image-selection/${id}/versions`)).json()) as History,
  )[0];

/** A street, the car selected, and a replace offered as a proposal. */
async function proposed(s: Session, cue: string, ask = false): Promise<string> {
  const { page } = s;
  const id = await startChat(s, 'draw a street e2e-street', { until: 'Tool finished' });
  await selectCar(page);
  if (ask) {
    await page.getByTestId('selection-ask-edits').click();
    await expect(page.getByTestId('selection-ask-edits')).toHaveAttribute('aria-pressed', 'true');
  }
  await typeAndSend(page, `replace the car with a bicycle ${cue}`);
  await waitForAnswer(s, id, 'Offered as proposal p1 on v1', 60_000);
  await expect(page.getByTestId('image-proposal')).toBeVisible({ timeout: 30_000 });
  return id;
}

const shotOf = (page: Page, testInfo: TestInfo, state: string) =>
  shoot(page, 'image-proposals', state, testInfo);

test.beforeEach(async () => {
  await imagegen({ down: false, reset: true });
});

/** User turns the mock model received that contain `marker`. */
async function promptCount(marker: string): Promise<number> {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const log: Logged[] = await (await mock.get('/_log')).json();
    return log
      .filter((entry) => entry.method === 'POST' && entry.path.endsWith('/chat/completions'))
      .map((entry) => {
        const users = (entry.body?.messages ?? []).filter((m) => m.role === 'user');
        return textOf(users[users.length - 1]?.content);
      })
      .filter((text) => text.includes(marker) && !text.startsWith('# Current Chat')).length;
  } finally {
    await mock.dispose();
  }
}

test('a proposed edit: Before and After, then Accept makes v2 and tells the model next turn', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 860 } });
  const { page } = alex;
  const id = await proposed(alex, 'sel-e2e-propose');
  expect((await history(alex, id)).versions.map((v) => v.version)).toEqual([1]);
  await expect(page.getByTestId('image-proposal-overlay')).toBeVisible();
  await page.mouse.move(0, 0);
  await shotOf(page, testInfo, 'proposal-after');
  await page.getByTestId('image-proposal-before').click();
  await expect(page.getByTestId('image-proposal-overlay')).toHaveCount(0);
  await shotOf(page, testInfo, 'proposal-before');
  await page.getByTestId('image-proposal-after').click();
  await expect(page.getByTestId('image-proposal-overlay')).toBeVisible();

  /* The mock's log spans the run, so counts are taken against what it held before. */
  const sentBefore = await promptCount('accepted proposal p1');
  await page.getByTestId('image-proposal-accept').click();
  await expect(page.getByTestId('image-version-label')).toHaveText('v2 of 2', { timeout: 30_000 });
  await expect(page.getByTestId('image-proposal')).toHaveCount(0);
  const h = await history(alex, id);
  expect(h.versions[1]).toMatchObject({ version: 2, proposal: 'p1' });
  expect(h.proposals?.[0].state).toBe('accepted');
  /* Nothing is posted in the person's name: the answer rides with their next message. */
  await expect(page.getByTestId('selection-edit-picture')).toHaveAttribute(
    'data-state',
    'accepted',
  );
  await expect(page.getByText('Accept or reject it on the picture above.')).toHaveCount(0);
  await page.waitForTimeout(2_000);
  expect(await promptCount('accepted proposal p1')).toBe(sentBefore);
  await typeAndSend(page, 'looks good e2e-after-accept');
  await expect
    .poll(() => receivedPrompt('e2e-after-accept'), { timeout: 30_000 })
    .toContain('looks good e2e-after-accept\n\naccepted proposal p1 (image) as v2');
  expect(await promptCount('accepted proposal p1')).toBe(sentBefore + 1);
  await close(alex);
});

for (const viewport of [
  { width: 768, height: 1024 },
  { width: 844, height: 390 },
]) {
  test(`one tap on Accept answers once on a ${viewport.width}x${viewport.height} touch screen`, async ({
    browser,
  }) => {
    const alex = await open(browser, 'alex', { viewport, hasTouch: true });
    const { page } = alex;
    const id = await proposed(alex, 'sel-e2e-propose');
    await page.getByTestId('image-proposal').scrollIntoViewIfNeeded();
    const sentBefore = await promptCount('accepted proposal p1');
    await page.getByTestId('image-proposal-accept').tap();
    await expect(page.getByTestId('image-proposal')).toHaveCount(0, { timeout: 30_000 });
    await page.waitForTimeout(2_000);
    const h = await history(alex, id);
    expect(h.versions.map((v) => v.version)).toEqual([1, 2]);
    expect(await promptCount('accepted proposal p1')).toBe(sentBefore);
    await expect(page.getByTestId('composer-chip-proposal')).toHaveCount(1);
    await close(alex);
  });
}

test('a chat that asks first: Reject keeps v1 and rides with the next message', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  const { page } = alex;
  const id = await proposed(alex, 'sel-e2e-bicycle', true);
  await page.getByTestId('image-proposal').scrollIntoViewIfNeeded();
  await shotOf(page, testInfo, 'proposal-phone');
  await page.getByTestId('image-proposal-reject').click();
  await expect(page.getByTestId('image-proposal')).toHaveCount(0, { timeout: 30_000 });
  const h = await history(alex, id);
  expect(h.versions).toHaveLength(1);
  expect(h.proposals?.[0].state).toBe('rejected');
  await typeAndSend(page, 'keep the car e2e-after-reject');
  await expect
    .poll(() => receivedPrompt('e2e-after-reject'), { timeout: 30_000 })
    .toContain('keep the car e2e-after-reject\n\nrejected proposal p1 (image)');
  await close(alex);
});

test('Edit opens the toolbar on the proposal; Save keeps the model version and the person version', async ({
  browser,
}, testInfo) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1024, height: 768 } });
  const { page } = alex;
  const id = await proposed(alex, 'sel-e2e-propose');
  await page.getByTestId('image-proposal-edit').click();
  await expect(page.getByTestId('image-edit-box')).toBeVisible();
  await expect(page.getByTestId('image-edit-save')).toHaveText('Save as v3');
  await page.getByTestId('image-edit-tool-pen').click();
  const b = (await page.getByTestId('image-edit-box').boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.5, { steps: 6 });
  await page.mouse.up();
  await shotOf(page, testInfo, 'proposal-edit');
  await page.getByTestId('image-edit-save').click();
  await expect(page.getByTestId('image-edit-dialog')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId('image-version-label')).toHaveText('v3 of 3', { timeout: 30_000 });
  const h = await history(alex, id);
  expect(h.versions.map((v) => [v.version, v.proposal ?? v.by ?? ''])).toEqual([
    [1, ''],
    [2, 'p1'],
    [3, 'person'],
  ]);
  await expect
    .poll(() => receivedPrompt('edited proposal p1'), { timeout: 30_000 })
    .toContain('edited proposal p1 (image) v2 -> v3 (pen)');
  await close(alex);
});

test("a plain toolbar save is told to the model with the person's next message", async ({
  browser,
}) => {
  const alex = await open(browser, 'alex', { viewport: { width: 1280, height: 860 } });
  const { page } = alex;
  await startChat(alex, 'draw a street e2e-street', { until: 'Tool finished' });
  const pic = picture(page);
  await pic.scrollIntoViewIfNeeded();
  await pic.hover();
  await page.getByTestId('image-edit-open').first().click();
  await page.getByTestId('image-edit-tool-rotate').click();
  await page.getByTestId('image-edit-right').click();
  await page.getByTestId('image-edit-save').click();
  await expect(page.getByTestId('image-version-label')).toHaveText('v2 of 2', { timeout: 30_000 });
  await typeAndSend(page, 'what changed e2e-after-save');
  await expect
    .poll(() => receivedPrompt('e2e-after-save'), { timeout: 30_000 })
    .toMatch(/^what changed e2e-after-save\n\nedited image "[^"]+" v1 -> v2 \(rotate\)$/);
  await close(alex);
});
