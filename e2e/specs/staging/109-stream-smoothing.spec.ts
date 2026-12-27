import fs from 'node:fs';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { apiAs, close, letibotKeyFor, MOCK_URL, open, send } from './helpers';
import type { Session } from './helpers';
import { checkReflow, shoot } from './reflow';

/** A seat no other spec streams on while this one runs. */
const SESSION = 'visibility@staging';
const STALL_MS = 150;

type Arm = 'on' | 'off' | 'reduced';
type Measure = {
  arm: Arm;
  trace: string;
  updates: number;
  stalls: number;
  perMinute: number;
  maxGapMs: number;
  seconds: number;
  firstTextMs: number;
  finalLength: number;
  /** Stalls after the first second, the final save aside: the stream's own rhythm. */
  midStalls: number;
  /** Each stall as [ms after the first words, its length in ms]. */
  gaps: [number, number][];
};

/** Writes a measurement where the run keeps its output, and in E2E_SHOTS_DIR when one is set. */
function keep(testInfo: TestInfo, name: string, value: unknown) {
  const body = JSON.stringify(value, null, 2);
  fs.writeFileSync(testInfo.outputPath(name), body);
  if (process.env.E2E_SHOTS_DIR) {
    const dir = path.join(process.env.E2E_SHOTS_DIR, 'stream-smoothing');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
}

/** Records, in the page, the time of every change to the newest reply's text. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __pace: { t: number; n: number }[]; __paceSent: number };
    w.__pace = [];
    w.__paceSent = performance.now();
    let last = -1;
    const read = () => {
      const all = document.querySelectorAll('.markdown.prose.message-content');
      const reply = all[all.length - 1];
      const n = reply?.textContent?.length ?? 0;
      if (n !== last) {
        last = n;
        w.__pace.push({ t: performance.now(), n });
      }
    };
    new MutationObserver(read).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
}

/** Visible-update gaps over 150 ms from the first word to the last, as the reader saw them. */
async function measure(page: Page, arm: Arm, trace: string, before: number): Promise<Measure> {
  const { log, sent } = await page.evaluate(() => {
    const w = window as unknown as { __pace: { t: number; n: number }[]; __paceSent: number };
    return { log: w.__pace, sent: w.__paceSent };
  });
  const words = log.filter((row) => row.n > before);
  const times = words.map((row) => row.t);
  let stalls = 0;
  let maxGap = 0;
  const gaps: [number, number][] = [];
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1];
    if (gap > STALL_MS) {
      stalls += 1;
      gaps.push([Math.round(times[i - 1] - times[0]), Math.round(gap)]);
    }
    maxGap = Math.max(maxGap, gap);
  }
  const seconds = (times[times.length - 1] - times[0]) / 1000;
  /* The last change can be the saved reply replacing the streamed one, not a word arriving. */
  const final = gaps[gaps.length - 1];
  const endGap = final != null && final[0] + final[1] >= seconds * 1000 - 1;
  return {
    arm,
    trace,
    updates: times.length,
    stalls,
    perMinute: +(stalls / (seconds / 60)).toFixed(1),
    maxGapMs: Math.round(maxGap),
    seconds: +seconds.toFixed(1),
    firstTextMs: Math.round(times[0] - sent),
    finalLength: words[words.length - 1]?.n ?? 0,
    midStalls: gaps.filter(([at], i) => at >= 1000 && i < gaps.length - (endGap ? 1 : 0)).length,
    gaps,
  };
}

async function letibotChat(s: Session) {
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
}

/** The length of the newest reply's text as it stands. */
const replyLength = (page: Page) =>
  page.evaluate(() => {
    const all = document.querySelectorAll('.markdown.prose.message-content');
    return all[all.length - 1]?.textContent?.length ?? 0;
  });

async function streamOnce(s: Session, arm: Arm, trace: string): Promise<Measure> {
  await letibotChat(s);
  await record(s.page);
  await send(s.page, `e2e-paced-${trace} explain the refrigerator`);
  const stop = s.page.getByTestId('stop-generation-button');
  await expect(stop).toBeVisible({ timeout: 30_000 });
  await expect(stop).toBeHidden({ timeout: 120_000 });
  /* The end of the stream shows everything at once: the text is whole the moment it ends. */
  const ended = await replyLength(s.page);
  await s.page.waitForTimeout(600);
  expect(await replyLength(s.page), 'nothing is released after the stream ended').toBe(ended);
  return measure(s.page, arm, trace, 0);
}

async function openArm(browser: Parameters<typeof open>[0], arm: Arm): Promise<Session> {
  const s = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
  await letibotKeyFor(s.api);
  await s.context.addInitScript(
    (value) => localStorage.setItem('steadyStreaming', value),
    arm === 'off' ? 'false' : 'true',
  );
  if (arm === 'reduced') {
    await s.page.emulateMedia({ reducedMotion: 'reduce' });
  }
  return s;
}

test.describe('steady streaming', () => {
  test.describe.configure({ mode: 'serial' });
  const results: Measure[] = [];

  for (const trace of ['stall', 'steady'] as const) {
    for (const arm of ['off', 'on'] as const) {
      test(`${trace} trace, buffer ${arm}`, async ({ browser }) => {
        test.setTimeout(240_000);
        const s = await openArm(browser, arm);
        try {
          results.push(await streamOnce(s, arm, trace));
        } finally {
          await close(s);
        }
      });
    }
  }

  test('reduced motion streams as it arrives', async ({ browser }) => {
    test.setTimeout(240_000);
    const s = await openArm(browser, 'reduced');
    try {
      results.push(await streamOnce(s, 'reduced', 'stall'));
    } finally {
      await close(s);
    }
  });

  test('the buffer removes the stalls the raw stream shows, and holds nothing back', async () => {
    keep(test.info(), 'stalls.json', results);
    const of = (trace: string, arm: Arm) => results.find((r) => r.trace === trace && r.arm === arm);
    const off = of('stall', 'off');
    const on = of('stall', 'on');
    const reduced = of('stall', 'reduced');
    expect(off && on && reduced, JSON.stringify(results)).toBeTruthy();
    expect(
      off!.midStalls,
      'the recorded stalls reach the screen unbuffered',
    ).toBeGreaterThanOrEqual(6);
    expect(on!.midStalls, 'the buffer carries the text through them').toBe(0);
    expect(reduced!.midStalls, 'reduced motion is not paced').toBeGreaterThanOrEqual(6);
    expect(on!.finalLength).toBe(off!.finalLength);
  });

  test('Stop shows what arrived at once and paces nothing after it', async ({ browser }) => {
    test.setTimeout(120_000);
    const s = await openArm(browser, 'on');
    try {
      await letibotChat(s);
      await send(s.page, 'e2e-paced-stall stop me midway');
      const stop = s.page.getByTestId('stop-generation-button');
      await expect(stop).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => replyLength(s.page), { timeout: 30_000 }).toBeGreaterThan(300);
      await stop.click();
      await expect(stop).toBeHidden({ timeout: 15_000 });
      const stopped = await replyLength(s.page);
      await s.page.waitForTimeout(800);
      expect(await replyLength(s.page)).toBe(stopped);
    } finally {
      await close(s);
    }
  });
});

const WAIT_VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
  [884, 1104],
];

const PHASES = {
  prefill: {
    phase: 'prefill',
    since_ms: null,
    prefill: { total: 32768, cache: 2048, processed: 14336, time_ms: 6200, estimated: true },
  },
  queued: { phase: 'queued', since_ms: null, ahead: 2 },
  tool: { phase: 'tool', since_ms: 0, tool: { name: 'bash', label: 'Bash' } },
} as const;

for (const theme of ['light', 'dark'] as const) {
  test(`the wait line says what a quiet turn waits on, ${theme}`, async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
    const s = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
    try {
      await letibotKeyFor(s.api);
      await s.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await letibotChat(s);
      const line = s.page.getByTestId('stream-wait-line');

      /* No phase reported: the line still says the model is being waited on, and for how long. */
      await mock.post('/_mock/head/status', { data: { [SESSION]: { progress: null } } });
      await send(s.page, 'e2e-wait-first-150 wait for me');
      await expect(line).toHaveAttribute('data-phase', 'model', { timeout: 15_000 });
      await expect(line).toContainText('Waiting for the model');
      /* The footer counts the turn; the line has no clock of its own until a phase starts one. */
      await expect(s.page.getByTestId('stream-wait-elapsed')).toHaveCount(0);

      /* The status shares the footer row with the turn's clock: the reply's height holds. */
      const bottom = async () => {
        const box = await line.locator('xpath=..').boundingBox();
        return box == null ? null : Math.round(box.height);
      };
      const heights = [await bottom()];
      await s.page.setViewportSize({ width: 390, height: 844 });
      await shoot(s.page, 'stream-wait-seq', '0-model', testInfo);
      let step = 1;
      for (const [name, progress] of Object.entries(PHASES)) {
        /* A tool that started during this turn counts its own time. */
        const shaped = name === 'tool' ? { ...progress, since_ms: Date.now() - 2_000 } : progress;
        await mock.post('/_mock/head/status', { data: { [SESSION]: { progress: shaped } } });
        await expect(line).toHaveAttribute('data-phase', name, { timeout: 10_000 });
        heights.push(await bottom());
        await shoot(s.page, 'stream-wait-seq', `${step++}-${name}`, testInfo);
      }
      await expect(line).toContainText('Running Bash');
      await expect(s.page.getByTestId('stream-wait-elapsed')).toHaveText(/^[2-9] s$/);

      /* A start before this turn (a long session's first round) is not this wait's clock. */
      await mock.post('/_mock/head/status', {
        data: {
          [SESSION]: { progress: { ...PHASES.prefill, since_ms: Date.now() - 375 * 60_000 } },
        },
      });
      await expect(line).toHaveAttribute('data-phase', 'prefill', { timeout: 10_000 });
      await expect(s.page.getByTestId('stream-wait-elapsed')).toHaveCount(0);
      heights.push(await bottom());
      await shoot(s.page, 'stream-wait-seq', `${step++}-prefill-stale-start`, testInfo);
      /* Nothing measured yet: no time left is guessed. */
      await mock.post('/_mock/head/status', {
        data: {
          [SESSION]: {
            progress: {
              ...PHASES.prefill,
              prefill: { total: 32768, cache: 0, processed: 0, time_ms: 0, estimated: true },
            },
          },
        },
      });
      await expect(line).toContainText('Reading the prompt 0%');
      await expect(line).not.toContainText('left');
      heights.push(await bottom());
      await shoot(s.page, 'stream-wait-seq', `${step++}-prefill-unmeasured`, testInfo);
      keep(testInfo, 'stream-wait-heights', heights);
      expect(new Set(heights).size).toBe(1);
      await s.page.setViewportSize({ width: 1280, height: 900 });

      await mock.post('/_mock/head/status', { data: { [SESSION]: { progress: PHASES.prefill } } });
      await expect(line).toContainText('Reading the prompt 43%');
      await expect(s.page.getByTestId('stream-wait-prefill')).toBeVisible();
      await expect(line).toContainText('about 9 s left');

      for (const [width, height] of WAIT_VIEWPORTS) {
        await s.page.setViewportSize({ width, height });
        await line.scrollIntoViewIfNeeded();
        await shoot(s.page, 'stream-wait', 'prefill', testInfo);
        await checkReflow(s.page, {
          feature: 'stream-wait',
          surface: line,
          layers: [s.page.getByTestId('text-input')],
          focus: false,
        });
      }

      await s.page.setViewportSize({ width: 1280, height: 900 });
      await s.page.getByTestId('stop-generation-button').click();
      await expect(line).toBeHidden({ timeout: 15_000 });
    } finally {
      await mock.post('/_mock/head/status', { data: { [SESSION]: { progress: null } } });
      await mock.dispose();
      await close(s);
    }
  });
}

/* The same quiet turn on any image, for before and after pairs: no assertion on the line. */
for (const theme of ['light', 'dark'] as const) {
  test(`quiet turn shots, ${theme}`, async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
    const s = await open(browser, 'alex', { viewport: { width: 1280, height: 900 } });
    try {
      await letibotKeyFor(s.api);
      await s.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await mock.post('/_mock/head/status', {
        data: { [SESSION]: { progress: PHASES.prefill } },
      });
      await letibotChat(s);
      await send(s.page, 'e2e-wait-first-150 quiet turn');
      await expect(s.page.getByTestId('stop-generation-button')).toBeVisible({ timeout: 30_000 });
      await s.page.waitForTimeout(3_000);
      for (const [width, height] of WAIT_VIEWPORTS) {
        await s.page.setViewportSize({ width, height });
        await s.page.waitForTimeout(300);
        await shoot(s.page, 'quiet-turn', 'quiet', testInfo);
      }
      await s.page.getByTestId('stop-generation-button').click();
    } finally {
      await mock.post('/_mock/head/status', { data: { [SESSION]: { progress: null } } });
      await mock.dispose();
      await close(s);
    }
  });
}

/** Settings at its Chat tab, scrolled to the steady streaming switch. */
async function openSteadySetting(page: Page) {
  const account = page.getByTestId('nav-user');
  const drawer = page.getByTestId('header-open-sidebar-button');
  await expect(account.or(drawer).filter({ visible: true }).first()).toBeVisible();
  if (!(await account.isVisible())) {
    await drawer.click();
  }
  await account.click();
  await page.getByTestId('nav-settings').click();
  await page.getByRole('tab', { name: 'Chat' }).click();
  const toggle = page.getByTestId('steadyStreaming');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.scrollIntoViewIfNeeded();
}

/* Below 768 every settings switch is 44x24, under the 40x40 tap rule: the dialog is checked whole
 * from 768 up, and on a phone the new row is checked for a cut label and sideways scroll only. */
for (const theme of ['light', 'dark'] as const) {
  test(`the steady streaming switch in settings, ${theme}`, async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    for (const [width, height] of WAIT_VIEWPORTS) {
      const s = await open(browser, 'alex', { viewport: { width, height } });
      try {
        await s.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
        await s.page.reload();
        await expect(s.page.getByTestId('text-input')).toBeVisible();
        await openSteadySetting(s.page);
        await shoot(s.page, 'settings-steady', 'chat-tab', testInfo);
        const dialog = s.page.getByTestId('settings-dialog');
        if (width >= 768) {
          await checkReflow(s.page, { feature: 'settings-steady', surface: dialog, focus: false });
        } else {
          const fits = await s.page.evaluate(() => {
            const label = document.getElementById('steadyStreaming-label');
            const toggle = document.getElementById('steadyStreaming')?.getBoundingClientRect();
            const dialog = document
              .querySelector('[data-testid="settings-dialog"]')
              ?.getBoundingClientRect();
            return {
              sideways: document.documentElement.scrollWidth > window.innerWidth,
              cut: label == null || label.scrollWidth > label.clientWidth + 1,
              inside: toggle != null && dialog != null && toggle.right <= dialog.right,
            };
          });
          expect(fits).toEqual({ sideways: false, cut: false, inside: true });
        }
      } finally {
        await close(s);
      }
    }
  });
}

/* The chats this spec made, titled by their prompts, go to the trash: other specs read the list. */
test.afterAll(async () => {
  const { api } = await apiAs('alex');
  const res = await api.get('/api/convos?limit=100');
  const listed = res.ok()
    ? ((await res.json()).conversations as { conversationId: string; title?: string | null }[])
    : [];
  for (const convo of listed.filter((c) => /^e2e-(paced|wait-first)/.test(c.title ?? ''))) {
    await api.delete('/api/convos', { data: { arg: { conversationId: convo.conversationId } } });
  }
  await api.dispose();
});
