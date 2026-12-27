import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { close, expectAlive, open, send } from './helpers';

/**
 * Coming back to the tab refetches what the header shows, and the header keeps showing what it
 * showed: no label changes, empties or shows an unfilled `{…}` template while the reads are in
 * flight. Every animation frame for three seconds after the tab is visible again is checked.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const SESSION = 'visible@staging';
const ROW = {
  id: 's-visible',
  title: 'Visible again',
  model_id: SESSION,
  llm: 'glm',
  workspace: '/home/alex/projects/app',
  host: 'local',
  state: 'idle',
  live: true,
  remote_control: true,
  last_activity_ms: 1734567890000,
  open_cards: 0,
};
/** The header's controls, each read by its text and its accessible name. */
const WATCHED = [
  'model-selector-button',
  'letibot-model-chip',
  'letibot-mode-chip',
  'letibot-drawer-open',
  'letibot-status-llm',
];
/** Longer than the header reads' 60 s stale time, so the return really refetches them. */
const HIDDEN_MS = 61_000;
const SAMPLE_MS = 3_000;

type Sample = Record<string, string | null>;

/** Adds sessions to the models the mock head exposes, as `/v1/models` lists them. */
async function expose(mock: APIRequestContext, extra: string[]) {
  const listed = await mock.get('/head/v1/models', {
    headers: { authorization: 'Bearer e2e-token' },
  });
  const ids: string[] = ((await listed.json()).data ?? []).map((m: { id: string }) => m.id);
  const models = await mock.post('/_mock/head/models', {
    data: { models: [...new Set([...ids, ...extra])] },
  });
  expect(models.ok(), `mock models: ${models.status()}`).toBeTruthy();
}

/**
 * From the first byte of the page: every text or attribute that ever shows a `{{x}}` or `{0}`
 * template, wherever it is, so a placeholder drawn for one frame is still caught.
 */
async function watchTemplates(page: Page) {
  await page.context().addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __templates: string[] }).__templates = seen;
    const pattern = /\{\{?\s*\w+\s*\}\}?/;
    const skip = (node: Node | null) =>
      node?.parentElement?.closest('script, style, code, pre, [data-testid="text-input"]') != null;
    const check = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        if (!skip(node) && pattern.test(node.textContent ?? '')) {
          seen.push(`text: ${node.textContent}`);
        }
        return;
      }
      if (node instanceof Element) {
        if (node.closest('script, style, code, pre') != null) {
          return;
        }
        for (const name of ['aria-label', 'title', 'placeholder']) {
          const value = node.getAttribute(name);
          if (value != null && pattern.test(value)) {
            seen.push(`${name}: ${value}`);
          }
        }
        node.childNodes.forEach(check);
      }
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'characterData') {
          check(record.target);
        } else if (record.type === 'attributes') {
          check(record.target);
        } else {
          record.addedNodes.forEach(check);
        }
      }
    });
    const start = () =>
      observer.observe(document.documentElement, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-label', 'title', 'placeholder'],
      });
    if (document.documentElement) {
      start();
    } else {
      document.addEventListener('DOMContentLoaded', start);
    }
  });
}

async function readHeader(page: Page): Promise<Sample> {
  return page.evaluate((ids) => {
    const out: Record<string, string | null> = {};
    for (const id of ids) {
      const node = document.querySelector(`[data-testid="${id}"]`);
      out[id] =
        node == null
          ? null
          : `${node.textContent ?? ''} | ${node.getAttribute('aria-label') ?? ''}`;
    }
    const bar = document.querySelector('[data-testid="model-selector-button"]')?.closest('.top-0');
    out.header = bar?.textContent ?? null;
    return out;
  }, WATCHED);
}

async function setVisibility(page: Page, state: 'hidden' | 'visible') {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => value === 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    if (value === 'visible') {
      window.dispatchEvent(new Event('focus'));
    }
  }, state);
}

/** Starts sampling every frame, then makes the tab visible; resolves with every frame's reading. */
async function framesAfterVisible(page: Page): Promise<Sample[]> {
  return page.evaluate(
    ({ ids, ms }) =>
      new Promise<Record<string, string | null>[]>((resolve) => {
        const samples: Record<string, string | null>[] = [];
        const read = () => {
          const out: Record<string, string | null> = {};
          for (const id of ids) {
            const node = document.querySelector(`[data-testid="${id}"]`);
            out[id] =
              node == null
                ? null
                : `${node.textContent ?? ''} | ${node.getAttribute('aria-label') ?? ''}`;
          }
          const bar = document
            .querySelector('[data-testid="model-selector-button"]')
            ?.closest('.top-0');
          out.header = bar?.textContent ?? null;
          return out;
        };
        const start = performance.now();
        const tick = () => {
          samples.push(read());
          if (performance.now() - start < ms) {
            requestAnimationFrame(tick);
          } else {
            resolve(samples);
          }
        };
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => 'visible',
        });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
        requestAnimationFrame(tick);
      }),
    { ids: WATCHED, ms: SAMPLE_MS },
  );
}

for (const viewport of [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test(`${viewport.name}: the header does not redraw when the tab is visible again`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const mock = await pwRequest.newContext({ baseURL: MOCK });
    await mock.post('/_mock/head/reset');
    await mock.post('/_mock/head/sessions', { data: { sessions: [ROW] } });
    await expose(mock, [SESSION]);

    const alex = await open(browser, 'alex', { viewport });
    await watchTemplates(alex.page);
    const key = await alex.api.put('/api/keys', {
      data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
    });
    expect(key.ok()).toBeTruthy();
    const { page } = alex;
    await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
    await send(page, 'hello from the visibility spec');
    await page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
    if (viewport.width > 768) {
      /* A value, not the first read or a failure. */
      await expect(page.getByTestId('letibot-model-chip')).toHaveAttribute(
        'aria-label',
        /^Model: (?!Loading|The model)/,
      );
      await expect(page.getByTestId('letibot-mode-chip')).toHaveAttribute(
        'aria-label',
        /^Mode: (?!Loading|The mode)/,
      );
    }
    await expect(page.getByTestId('model-selector-button')).toContainText(/\S/);
    /* The chat's title reaches the header when the turn ends; settling starts after it. */
    await expect
      .poll(async () => (await readHeader(page)).header ?? '', { timeout: 60_000 })
      .toContain('hello from the visibility spec');
    /* Settled: two readings a second apart agree. */
    await expect
      .poll(async () => {
        const first = JSON.stringify(await readHeader(page));
        await page.waitForTimeout(1_000);
        return JSON.stringify(await readHeader(page)) === first;
      })
      .toBe(true);
    const settled = await readHeader(page);
    for (const [id, value] of Object.entries(settled)) {
      if (value != null) {
        expect(value, `${id} settled without a template`).not.toMatch(/\{/);
      }
    }

    await setVisibility(page, 'hidden');
    await page.waitForTimeout(HIDDEN_MS);
    const frames = await framesAfterVisible(page);
    expect(frames.length, 'frames sampled').toBeGreaterThan(30);

    const changed = frames
      .map((frame, index) => ({ index, frame }))
      .filter(({ frame }) => JSON.stringify(frame) !== JSON.stringify(settled));
    expect(
      changed.slice(0, 5).map(({ index, frame }) => ({ index, frame })),
      `no frame differs from the settled header ${JSON.stringify(settled)}`,
    ).toEqual([]);
    for (const frame of frames) {
      for (const [id, value] of Object.entries(frame)) {
        if (settled[id] != null) {
          expect(value, `${id} never empties`).not.toBeNull();
          expect((value ?? '').replace(/\s|\|/g, ''), `${id} never empties`).not.toBe('');
        }
        expect(value ?? '', `${id} never shows a template`).not.toMatch(/\{/);
      }
    }

    const templates = await page.evaluate(
      () => (window as unknown as { __templates?: string[] }).__templates ?? [],
    );
    expect([...new Set(templates)], 'no template was ever drawn').toEqual([]);

    await expectAlive(alex);
    await close(alex);
  });
}
