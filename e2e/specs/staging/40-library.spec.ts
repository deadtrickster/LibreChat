import { expect, request as pwRequest, test } from '@playwright/test';
import type { Browser, Locator, Page } from '@playwright/test';
import { apiAs, close, openChat, PASSWORD, startChat, USERS } from './helpers';
import type { Session, Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The library: an answer's verdict badge and citation chips, the cited page beside the chat (a
 * drawn PDF page with the passage boxed, and a passage without pages), and the Library page with
 * shares that reach "searchable", fail, or wait offline, and a fact-check. The library service is
 * the mock's (mock/library.py). Then every surface at every viewport in both themes.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const PDF_CITE = 'e2ebook.12.p0123456789ab';
const TEXT_CITE = 'e2edoc.-.p89abcdef0123';

const VIEWPORTS: [number, number][] = [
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
const THEMES = ['light', 'dark'] as const;

async function resetLibrary() {
  const mock = await pwRequest.newContext({
    baseURL: MOCK,
    extraHTTPHeaders: { Authorization: 'Bearer e2e-library' },
  });
  const res = await mock.post('/lib/_reset');
  expect(res.ok(), `library reset: ${res.status()}`).toBeTruthy();
  await mock.dispose();
}

async function openAt(
  browser: Browser,
  who: Who,
  viewport: { width: number; height: number },
  theme: string,
): Promise<Session> {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  await context.addInitScript(
    ({ nav, chosen }) => {
      localStorage.setItem('navVisible', nav);
      localStorage.setItem('color-theme', chosen);
    },
    { nav: String(viewport.width >= 768), chosen: theme },
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  const { api, userId } = await apiAs(who);
  return { who, context, page, api, userId, errors };
}

const viewer = (page: Page) => page.getByTestId('library-viewer');

async function openCite(page: Page, cite: string) {
  await page.locator(`[data-testid="library-cite"][data-cite="${cite}"]`).first().click();
  await expect(viewer(page)).toBeVisible();
  if (cite === PDF_CITE) {
    await expect(page.getByTestId('library-page-image').locator('img')).toBeVisible();
    await expect(page.getByTestId('library-box')).toHaveCount(6);
  } else {
    await expect(page.getByTestId('library-passage')).toBeVisible();
  }
}

async function libraryTab(page: Page, tab: 'books' | 'shares' | 'tools') {
  const button = page.getByTestId(`library-tab-${tab}`);
  if ((await button.getAttribute('aria-selected')) !== 'true') {
    await button.click();
  }
  await expect(button).toHaveAttribute('aria-selected', 'true');
}

async function shareUntil(page: Page, url: string, status: string) {
  await libraryTab(page, 'shares');
  await page.getByTestId('library-url').fill(url);
  await page.getByTestId('library-share-url').click();
  await expect(
    page.locator(`[data-testid="library-share"][data-status="${status}"]`).first(),
  ).toBeVisible({ timeout: 30_000 });
}

let chat = '';

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
  await resetLibrary();
  const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
  try {
    chat = await startChat(s, 'e2e-library what happened at the campout?', {
      until: 'tickets went by lottery',
    });
  } finally {
    await close(s);
  }
});

test.describe('library', () => {
  test('an answer shows its verdict and opens each cited page', async ({ browser }) => {
    const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
    try {
      await openChat(s, chat);
      const badge = s.page.getByTestId('library-verdict');
      await expect(badge).toHaveAttribute('data-verdict', 'PARTIAL');
      await expect(badge).toHaveText('Partly supported');
      const chips = s.page.getByTestId('library-cite');
      await expect(chips).toHaveCount(2);
      await expect(chips.nth(0)).toHaveText('p. 12');
      await expect(chips.nth(1)).toHaveText('source');
      await expect(s.page.getByText('[cite:', { exact: false })).toHaveCount(0);

      await openCite(s.page, PDF_CITE);
      await expect(viewer(s.page)).toContainText('Irrational Choices, a Field Guide');
      await expect(viewer(s.page)).toContainText('A. Writer · p. 12 of 240');
      const box = await s.page.getByTestId('library-box').first().boundingBox();
      const pageBox = await s.page.getByTestId('library-page-image').boundingBox();
      expect(
        box && pageBox && box.y > pageBox.y && box.y < pageBox.y + pageBox.height,
      ).toBeTruthy();
      await s.page.keyboard.press('Escape');
      await expect(viewer(s.page)).toBeHidden();

      await openCite(s.page, TEXT_CITE);
      await expect(s.page.getByTestId('library-passage')).toHaveText(
        'Students camped out for two weeks to have a chance at a ticket.',
      );
      await s.page.getByTestId('library-viewer-close').click();
      await expect(viewer(s.page)).toBeHidden();
      expect(s.errors).toEqual([]);
    } finally {
      await close(s);
    }
  });

  test('shares reach searchable, fail with a reason, and wait offline', async ({ browser }) => {
    await resetLibrary();
    const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
    try {
      await s.page.goto('/library');
      await shareUntil(s.page, 'https://example.org/article', 'searchable');
      await expect(s.page.getByText('Parsed, 12 chunks, searchable')).toBeVisible();
      await shareUntil(s.page, 'https://example.org/fail.pdf', 'failed');
      await expect(s.page.getByText('Failed: no text found')).toBeVisible();

      await s.context.setOffline(true);
      await shareUntil(s.page, 'https://example.org/later', 'queued');
      await expect(s.page.getByText('Queued, sends when the library is reachable')).toBeVisible();
      await s.page.reload().catch(() => undefined);
      await s.context.setOffline(false);
      await s.page.goto('/library');
      await libraryTab(s.page, 'shares');
      await expect(
        s.page.locator('[data-testid="library-share"][data-status="searchable"]'),
      ).toHaveCount(2, { timeout: 30_000 });

      const log = await (await pwRequest.newContext({ baseURL: MOCK })).get('/_log');
      const ingests = (
        (await log.json()) as { path: string; body?: { url?: string; client_id?: string } }[]
      ).filter((e) => e.path === '/lib/ingest' && e.body?.url === 'https://example.org/later');
      expect(ingests.length).toBeGreaterThanOrEqual(1);
      expect(new Set(ingests.map((e) => e.body?.client_id)).size).toBe(1);
      expect(ingests[0].body?.client_id).toMatch(new RegExp(`^${s.userId}:`));
    } finally {
      await close(s);
    }
  });

  test('a file share goes up as bytes', async ({ browser }) => {
    await resetLibrary();
    const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
    try {
      await s.page.goto('/library');
      await libraryTab(s.page, 'shares');
      await s.page.getByTestId('library-file-input').setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Notes from the campout.'),
      });
      await expect(
        s.page.locator('[data-testid="library-share"][data-status="searchable"]'),
      ).toBeVisible({ timeout: 30_000 });
      await expect(s.page.getByText('notes.txt')).toBeVisible();
    } finally {
      await close(s);
    }
  });

  test('a fact-check shows its verdict and the excerpt opens its page', async ({ browser }) => {
    const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
    try {
      await s.page.goto('/library');
      await libraryTab(s.page, 'tools');
      await s.page.getByTestId('library-claim').fill('The students camped out for two weeks.');
      await s.page.getByTestId('library-check').click();
      const result = s.page.getByTestId('library-result');
      await expect(result.getByTestId('library-verdict')).toHaveAttribute(
        'data-verdict',
        'PARTIAL',
      );
      await expect(result).toContainText('Students camped out for two weeks');
      await result.getByTestId('library-cite').click();
      await expect(s.page.getByTestId('library-box')).toHaveCount(6);
    } finally {
      await close(s);
    }
  });

  test('browse: collections, books a page at a time, a collection without books', async ({
    browser,
  }) => {
    const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
    try {
      await s.page.goto('/library');
      await expect(s.page.getByTestId('library-tab-books')).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const books = s.page.getByTestId('library-book');
      await expect(books).toHaveCount(30);
      await expect(s.page.getByTestId('library-books-count')).toHaveText('30 of 43');
      await s.page.getByTestId('library-books-more').click();
      await expect(books).toHaveCount(43);
      await expect(s.page.getByTestId('library-books-more')).toHaveCount(0);
      await expect(s.page.locator('[data-book="e2ebook"]')).toContainText('A. Writer');
      await expect(s.page.locator('[data-book="e2ebook"]')).toContainText('~352 pages');
      await expect(s.page.getByText('secret-licence-note')).toHaveCount(0);

      await s.page.getByTestId('library-book-filter').fill('grapes');
      await expect(books).toHaveCount(1);
      await expect(books.first()).toContainText('The Fox and the Grapes');
      await expect(books.first()).toContainText('1 page');
      await s.page.getByTestId('library-book-filter').fill('');

      await s.page.getByTestId('library-base').selectOption('stem-wiki');
      await expect(s.page.getByTestId('library-base-about')).toContainText('encyclopedia');
      await expect(s.page.getByTestId('library-books-empty')).toBeVisible();
      await s.page.getByRole('button', { name: 'Search in stem-wiki' }).click();
      await expect(s.page.getByTestId('library-search')).toBeFocused();
      expect(s.errors).toEqual([]);
    } finally {
      await close(s);
    }
  });

  test('search: excerpts with the words marked, one opens at its passage', async ({ browser }) => {
    const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
    try {
      await s.page.goto('/library');
      await s.page.getByTestId('library-search').fill('giraffe');
      await s.page.getByTestId('library-search').press('Enter');
      const hits = s.page.getByTestId('library-hit');
      await expect(hits).toHaveCount(3);
      const wiki = hits.filter({ hasText: 'Giraffe' }).first();
      await expect(wiki.locator('mark').first()).toHaveText(/giraffe/i);
      await expect(wiki.getByTestId('library-hit-text')).toContainText('4.3–5.7 m tall');
      await expect(wiki.getByTestId('library-hit-text')).not.toContainText('Giraffe > Appearance');
      await s.page
        .locator('[data-testid="library-hit"][data-cite="e2ebook.12.p0123456789ab"]')
        .getByTestId('library-hit-open')
        .click();
      await expect(viewer(s.page)).toBeVisible();
      await expect(s.page.getByTestId('library-box')).toHaveCount(6);
      await s.page.keyboard.press('Escape');

      await s.page.getByTestId('library-search-clear').click();
      await expect(s.page.getByTestId('library-tab-books')).toBeVisible();
      await s.page.getByTestId('library-base').selectOption('kids');
      await s.page.getByTestId('library-search').fill('giraffe');
      await s.page.getByTestId('library-search-go').click();
      await expect(hits).toHaveCount(1);
      await s.page.getByTestId('library-search-everywhere').click();
      await expect(hits).toHaveCount(3);

      await s.page.getByTestId('library-search').fill('zebra');
      await s.page.getByTestId('library-search').press('Enter');
      await expect(s.page.getByTestId('library-no-hits')).toBeVisible();
      expect(s.errors).toEqual([]);
    } finally {
      await close(s);
    }
  });

  test("a kid's account sees kids' and all-ages books only, the same page otherwise", async ({
    browser,
  }) => {
    const s = await openAt(browser, 'kid', { width: 390, height: 844 }, 'light');
    try {
      await s.page.goto('/library');
      await expect(s.page.locator('[data-book="e2efox"]')).toBeVisible();
      await expect(s.page.locator('[data-book="e2ebook"]')).toHaveCount(0);
      // The role's bases are kids and stem-wiki: all-ages books in library stay out too.
      await expect(s.page.locator('[data-book="e2estars"]')).toHaveCount(0);
      await s.page.getByTestId('library-search').fill('giraffe');
      await s.page.getByTestId('library-search').press('Enter');
      await expect(s.page.getByTestId('library-hit')).toHaveCount(2);
      await expect(
        s.page.locator('[data-testid="library-hit"][data-cite="e2ebook.12.p0123456789ab"]'),
      ).toHaveCount(0);
      await s.page.getByTestId('library-search-clear').click();
      for (const tab of ['shares', 'tools'] as const) {
        await libraryTab(s.page, tab);
      }
      await expect(s.page.getByTestId('library-claim')).toBeVisible();
    } finally {
      await close(s);
    }
  });

  test('a failed share is retried as a new share and can be removed', async ({ browser }) => {
    await resetLibrary();
    const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
    try {
      await s.page.goto('/library');
      await shareUntil(s.page, 'https://example.org/fail-again.pdf', 'failed');
      const row = s.page.getByTestId('library-share').first();
      await row.getByTestId('library-share-retry').click();
      await expect(s.page.getByTestId('library-share')).toHaveCount(1);
      await expect(s.page.getByTestId('library-share').first()).not.toHaveAttribute(
        'data-status',
        'failed',
        { timeout: 2_000 },
      );
      await expect(
        s.page.locator('[data-testid="library-share"][data-status="failed"]'),
      ).toHaveCount(1, { timeout: 30_000 });
      await s.page.getByTestId('library-share-remove').click();
      await expect(s.page.getByTestId('library-share')).toHaveCount(0);
      await expect(s.page.getByTestId('library-no-shares')).toBeVisible();
    } finally {
      await close(s);
    }
  });

  test('the sidebar offers the library', async ({ browser }) => {
    const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');
    try {
      // Right after sign-in the new chat's own route change can land after the click and take the
      // page back to /c/new (the mind map link does the same), so the click is retried.
      await expect(async () => {
        await s.page.getByTestId('nav-panel-library').click();
        await expect(s.page).toHaveURL(/\/library$/, { timeout: 3_000 });
      }).toPass({ timeout: 20_000 });
      await expect(s.page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
    } finally {
      await close(s);
    }
  });
});

type Row = {
  id: string;
  arrange: (s: Session) => Promise<Locator>;
  layers?: (page: Page) => Locator[];
};

const ROWS: Row[] = [
  {
    id: 'library-answer',
    arrange: async (s) => {
      await openChat(s, chat);
      await expect(s.page.getByTestId('library-cite')).toHaveCount(2);
      return s.page
        .locator('[data-testid="message-body"]')
        .filter({ has: s.page.getByTestId('library-verdict') });
    },
    layers: (page) => [page.getByTestId('composer-surface').first()],
  },
  {
    id: 'library-viewer-pdf',
    arrange: async (s) => {
      await openChat(s, chat);
      await openCite(s.page, PDF_CITE);
      return viewer(s.page);
    },
  },
  {
    id: 'library-viewer-text',
    arrange: async (s) => {
      await openChat(s, chat);
      await openCite(s.page, TEXT_CITE);
      return viewer(s.page);
    },
  },
  {
    id: 'library-browse',
    arrange: async (s) => {
      await s.page.goto('/library');
      await expect(s.page.getByTestId('library-book')).toHaveCount(30);
      return s.page.locator('main, [data-testid="app-pane"]').first();
    },
  },
  {
    id: 'library-search',
    arrange: async (s) => {
      await s.page.goto('/library');
      await s.page.getByTestId('library-search').fill('giraffe');
      await s.page.getByTestId('library-search').press('Enter');
      await expect(s.page.getByTestId('library-hit')).toHaveCount(3);
      return s.page.locator('main, [data-testid="app-pane"]').first();
    },
  },
  {
    id: 'library-page',
    arrange: async (s) => {
      await resetLibrary();
      await s.page.goto('/library');
      await shareUntil(
        s.page,
        'https://example.org/a-long-article-about-campouts-and-tickets-and-lotteries',
        'searchable',
      );
      await shareUntil(s.page, 'https://example.org/fail.pdf', 'failed');
      return s.page.locator('main, [data-testid="app-pane"]').first();
    },
  },
  {
    id: 'library-tools',
    arrange: async (s) => {
      await s.page.goto('/library');
      await libraryTab(s.page, 'tools');
      await s.page.getByTestId('library-claim').fill('The students camped out for two weeks.');
      await s.page.getByTestId('library-check').click();
      await expect(s.page.getByTestId('library-result')).toBeVisible();
      return s.page.locator('main, [data-testid="app-pane"]').first();
    },
  },
];

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });
    for (const row of ROWS) {
      for (const theme of THEMES) {
        test(`${row.id} ${theme}`, async ({ browser }, testInfo) => {
          const s = await openAt(browser, 'alex', { width, height }, theme);
          try {
            const surface = await row.arrange(s);
            await surface
              .first()
              .scrollIntoViewIfNeeded()
              .catch(() => undefined);
            await shoot(s.page, row.id, row.id, testInfo);
            await checkReflow(s.page, { feature: row.id, surface, layers: row.layers?.(s.page) });
          } finally {
            await close(s);
          }
        });
      }
    }
  });
}
