import { expect, request as pwRequest, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { close, open, MOCK_URL } from './helpers';
import type { Session } from './helpers';

/**
 * A rail entry's label leaves with the tap that used it. A tap's emulated mouse events once read
 * as a hover with no end, and the label ("Projects", "MCP Settings") stayed pinned to the left
 * edge over the page the tap opened. Every size, by tap, mouse and keyboard.
 */
const now = Date.now();
const PROJECTS = [
  {
    name: 'letibot',
    folders: { box3: '~/Projects/letibot' },
    keys: ['aa11bb22cc30'],
    default_box: 'box3',
    model: '',
    mode: '',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 0,
    last_activity_ms: now - 3_600_000,
    registered: true,
    sessions: [],
    seats: [],
    rooms: [],
    board: [],
  },
];

const shownTooltips = (page: Page) => page.locator('[role="tooltip"]:visible, .tooltip:visible');

async function letibotKey(s: Session) {
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
}

/** The rail entry, opening the phone's drawer first when the rail lives in it. */
async function railEntry(page: Page, id: string): Promise<Locator> {
  const entry = page.getByTestId(`nav-panel-${id}`).first();
  await entry.waitFor({ state: 'attached', timeout: 20_000 });
  if (!(await entry.isVisible())) {
    await page.getByTestId('header-open-sidebar-button').click();
    await entry.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => undefined);
  }
  return entry;
}

async function noLabelLeft(page: Page) {
  // Longer than a tooltip's show delay and its exit, shorter than the long-press label's life.
  await page.waitForTimeout(1_200);
  const left = await shownTooltips(page).allTextContents();
  expect(left, 'tooltips still on screen').toEqual([]);
}

/** A focused entry may keep its label, beside it; never one pinned to the screen's left edge. */
async function noLabelAtTheEdge(page: Page) {
  await page.waitForTimeout(1_200);
  const boxes = await shownTooltips(page).evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent, x: el.getBoundingClientRect().left })),
  );
  expect(
    boxes.filter((b) => b.x < 16),
    'tooltips at the left edge',
  ).toEqual([]);
}

test.beforeAll(async () => {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  await mock.post('/_mock/head/reset');
  const seeded = await mock.post('/_mock/head/projects', { data: { projects: PROJECTS } });
  expect(seeded.ok()).toBeTruthy();
  await mock.dispose();
});

const SIZES = [
  { width: 390, height: 844 },
  { width: 576, height: 983 },
  { width: 768, height: 1024 },
  { width: 800, height: 1280 },
  { width: 844, height: 390 },
  { width: 884, height: 1104 },
  { width: 1024, height: 768 },
  { width: 1440, height: 900 },
];
const ENTRIES = [
  {
    id: 'library',
    opened: (page: Page) => expect(page).toHaveURL(/\/library$/, { timeout: 15_000 }),
  },
  {
    id: 'letibot-projects',
    opened: (page: Page) => expect(page.getByTestId('letibot-projects-panel')).toBeVisible(),
  },
];

test.describe('rail labels leave with the tap or click that used them', () => {
  for (const viewport of SIZES) {
    for (const input of ['tap', 'mouse', 'keys'] as const) {
      for (const entry of ENTRIES) {
        test(`${entry.id} by ${input} ${viewport.width}x${viewport.height}`, async ({
          browser,
        }) => {
          const touch = input === 'tap';
          const s = await open(browser, 'alex', {
            viewport,
            hasTouch: touch,
            isMobile: touch && viewport.width < 768,
          });
          try {
            await letibotKey(s);
            await s.page.reload();
            const button = await railEntry(s.page, entry.id);
            if (!(await button.isVisible())) {
              test.skip(true, `no rail entry for ${entry.id} at this size`);
            }
            if (touch) {
              await button.tap();
            } else if (input === 'keys') {
              await button.focus();
              await s.page.keyboard.press('Enter');
            } else {
              // A pointer that came over the neighbour first, as a hand on its way down the rail.
              const box = await button.boundingBox();
              if (box) {
                await s.page.mouse.move(box.x + box.width / 2, box.y - box.height / 2, {
                  steps: 3,
                });
                await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
                  steps: 3,
                });
                await s.page.waitForTimeout(700);
              }
              await button.click();
            }
            await entry.opened(s.page);
            if (input === 'keys') {
              await noLabelAtTheEdge(s.page);
              return;
            }
            if (!touch) {
              // A label under a pointer that has not moved is a hover; once it moves on, none.
              await s.page.mouse.move(viewport.width / 2, viewport.height / 2, { steps: 5 });
            }
            await noLabelLeft(s.page);
          } finally {
            await close(s);
          }
        });
      }
    }
  }
});

/**
 * The rail sliding off screen under a label that is showing, as a drawer shutting or a panel
 * covering the rail does: the label goes with it instead of staying at the screen's edge.
 */
test('a label leaves with a rail that slides away 1440x900', async ({ browser }) => {
  const s = await open(browser, 'alex', { viewport: { width: 1440, height: 900 } });
  try {
    const entry = s.page.getByTestId('nav-rail').getByTestId('nav-panel-conversations');
    await expect(entry).toBeVisible();
    await entry.hover();
    await expect(shownTooltips(s.page)).toHaveCount(1);
    await s.page.getByTestId('nav-rail').evaluate((rail) => {
      (rail as HTMLElement).style.transform = 'translateX(-100%)';
    });
    await noLabelLeft(s.page);
  } finally {
    await close(s);
  }
});
