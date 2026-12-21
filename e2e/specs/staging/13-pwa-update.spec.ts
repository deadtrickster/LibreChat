import fs from 'fs';
import path from 'path';
import { expect, test } from '@playwright/test';
import { close, expectAlive, open } from './helpers';
import type { Page } from '@playwright/test';

/**
 * A deploy must reach the pages that are already open. run.sh hands this spec the images it may
 * swap the api container onto, on the same databases and sessions: E2E_UPDATE_TAG is a second
 * build of the same code, E2E_LEGACY_TAG an older image whose client predates the update watch.
 */
const RUN_TAG = process.env.E2E_RUN_TAG ?? '';
const UPDATE_TAG = process.env.E2E_UPDATE_TAG ?? '';
const LEGACY_TAG = process.env.E2E_LEGACY_TAG ?? '';
/** run.sh mounts the report directory here; the swap watcher reads and writes in it. */
const REPORT_DIR = process.env.E2E_REPORT_DIR ?? '';

type Build = {
  commit: string | null;
  commitShort: string | null;
  branch: string | null;
  buildDate: string | null;
};

const keyOf = (build: Build | null): string | null =>
  build ? JSON.stringify([build.commit, build.branch, build.buildDate]) : null;

/** The build this page is running, as its own bundle reports it. */
async function pageBuild(page: Page): Promise<Build | null> {
  try {
    return await page.evaluate(() => window.__LC_BUILD__ ?? null);
  } catch {
    /* the reload that puts the page on the new build may be in flight */
    return null;
  }
}

/** The hashed entry bundle this page is running — a build from before `__LC_BUILD__` still has
 *  one, so the legacy image can be identified the same way. */
async function pageEntry(page: Page): Promise<string | null> {
  try {
    return await page.evaluate(
      () =>
        document.querySelector('script[type="module"][src*="assets/index"]')?.getAttribute('src') ??
        null,
    );
  } catch {
    return null;
  }
}

/** The entry bundle the server's own shell names right now. */
async function servedEntry(page: Page): Promise<string | null> {
  try {
    const res = await page.request.get('/index.html');
    if (!res.ok()) {
      return null;
    }
    return (await res.text()).match(/src="(\.?\/?assets\/index[^"]+\.js)"/)?.[1] ?? null;
  } catch {
    return null;
  }
}

/** The build the server is serving right now. */
async function serverBuild(page: Page): Promise<Build | null> {
  try {
    const res = await page.request.get('/api/config');
    if (!res.ok()) {
      return null;
    }
    return (await res.json())?.buildInfo ?? null;
  } catch {
    return null;
  }
}

/** Poll until the stack answers with its build, after a swap put `tag` on it. */
async function waitForServedBuild(page: Page, tag: string): Promise<Build> {
  let seen: Build | null = null;
  await expect
    .poll(
      async () => {
        seen = await serverBuild(page);
        return keyOf(seen);
      },
      { timeout: 60_000, message: `the stack should answer /api/config on ${tag}` },
    )
    .not.toBeNull();
  return seen as unknown as Build;
}

/** Ask run.sh's watcher to put the stack on `tag`, and wait for it to be healthy on it. */
async function requestSwap(tag: string): Promise<void> {
  const request = path.join(REPORT_DIR, 'swap-request');
  const done = path.join(REPORT_DIR, 'swap-done');
  const failed = path.join(REPORT_DIR, 'swap-error');
  for (const file of [done, failed]) {
    fs.rmSync(file, { force: true });
  }
  fs.writeFileSync(request, tag);
  const deadline = Date.now() + 240_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(failed)) {
      const why = fs.readFileSync(failed, 'utf8').trim();
      fs.rmSync(failed, { force: true });
      throw new Error(`staging refused the swap to ${tag}: ${why}`);
    }
    if (fs.existsSync(done)) {
      fs.rmSync(done, { force: true });
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`staging did not swap to ${tag} within 4 minutes`);
}

/**
 * Swap the stack to `tag` and return the build it now serves, or null when it serves the same
 * build as `before` (that tag carries neither a different commit nor a different build date).
 */
async function swapTo(page: Page, tag: string, before: Build | null): Promise<Build | null> {
  await requestSwap(tag);
  const seen = await waitForServedBuild(page, tag);
  return keyOf(seen) === keyOf(before) ? null : seen;
}

/** Deploy whichever of the two builds is not the one the stack serves now. */
async function swapToOtherBuild(page: Page, tags: string[]): Promise<Build> {
  const before = await serverBuild(page);
  for (const tag of tags) {
    if (!tag) {
      continue;
    }
    const deployed = await swapTo(page, tag, before);
    if (deployed) {
      return deployed;
    }
  }
  throw new Error(`none of ${tags.join(', ')} serves a build other than the current one`);
}

/** The worker is installed, active and controlling this page, with a precache to serve from. */
async function waitForWorker(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (navigator.serviceWorker.controller) {
      return;
    }
    await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), {
        once: true,
      });
    });
  });
  await expect
    .poll(async () => page.evaluate(async () => (await caches.keys()).length))
    .toBeGreaterThan(0);
}

/** The user coming back to the tab is what asks for the new deploy. */
async function focusPage(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

test.describe('PWA update', () => {
  test('a page open across a deploy moves to the new build within one load', async ({
    browser,
  }) => {
    test.skip(!RUN_TAG || !UPDATE_TAG, 'run with E2E_UPDATE_TAG set to a second build');
    const sam = await open(browser, 'sam');
    const { page } = sam;

    const before = await pageBuild(page);
    expect(before, 'the page reports the build it runs').not.toBeNull();
    expect(before, 'the page runs the build the server serves').toEqual(await serverBuild(page));
    await waitForWorker(page);
    await page.evaluate(() => localStorage.setItem('e2e-swap-marker', 'kept'));

    let loads = 0;
    page.on('load', () => {
      loads += 1;
    });

    const deployed = await swapToOtherBuild(page, [UPDATE_TAG, RUN_TAG]);

    await focusPage(page);
    await expect
      .poll(async () => keyOf(await pageBuild(page)), {
        timeout: 60_000,
        message: 'the open page should reload onto the deployed build',
      })
      .toBe(keyOf(deployed));

    expect(await pageBuild(page), 'the page runs the whole deployed build').toEqual(deployed);
    expect(loads, 'the page reloaded exactly once').toBe(1);
    expect(
      await page.evaluate(() => localStorage.getItem('e2e-swap-marker')),
      'storage was not cleared to get the update',
    ).toBe('kept');
    await expect(page).toHaveURL(/\/c\//);
    await expectAlive(sam);
    await close(sam);
  });

  test('a draft in the composer holds the reload until it is sent', async ({ browser }) => {
    test.skip(!RUN_TAG || !UPDATE_TAG, 'run with E2E_UPDATE_TAG set to a second build');
    const sam = await open(browser, 'sam');
    const { page } = sam;
    await waitForWorker(page);
    const before = await pageBuild(page);

    let loads = 0;
    page.on('load', () => {
      loads += 1;
    });

    const composer = page.getByTestId('text-input');
    await composer.click();
    await composer.fill('half a sentence I have not sent yet');

    const deployed = await swapToOtherBuild(page, [RUN_TAG, UPDATE_TAG]);
    await focusPage(page);
    await expect(page.getByText(/Update ready/i).first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(4000);

    expect(loads, 'the page must not reload under a draft').toBe(0);
    expect(keyOf(await pageBuild(page)), 'still on the old build').toBe(keyOf(before));

    await composer.fill('');
    await expect
      .poll(async () => keyOf(await pageBuild(page)), {
        timeout: 30_000,
        message: 'the page should reload once the composer is empty',
      })
      .toBe(keyOf(deployed));

    expect(loads, 'one reload, deferred until the draft was gone').toBe(1);
    await expectAlive(sam);
    await close(sam);
  });

  test('a client from before the update watch lands on the new build after one reload', async ({
    browser,
  }) => {
    test.skip(!RUN_TAG || !LEGACY_TAG, 'run with E2E_LEGACY_TAG set to an older image');

    /* Put the stack on the legacy image first, so the page opened next is served by it. */
    const probe = await browser.newContext();
    const probePage = await probe.newPage();
    await requestSwap(LEGACY_TAG);
    const legacy = await waitForServedBuild(probePage, LEGACY_TAG);
    const legacyEntry = await servedEntry(probePage);
    expect(legacyEntry, 'the legacy shell names its own entry bundle').not.toBeNull();
    await probe.close();

    const sam = await open(browser, 'sam');
    const { page } = sam;
    expect(await pageEntry(page), 'the page runs the legacy client').toBe(legacyEntry);

    await requestSwap(RUN_TAG);
    const deployed = await waitForServedBuild(page, RUN_TAG);
    expect(keyOf(deployed), 'the swap changed the served build').not.toBe(keyOf(legacy));
    const deployedEntry = await servedEntry(page);
    expect(deployedEntry, 'the new shell names its own entry bundle').not.toBe(legacyEntry);

    /* That client has no update watch and its worker never takes over on its own, so an
     * untouched page stays where it is — the honest limit of a build that shipped without one. */
    await focusPage(page);
    await page.waitForTimeout(6000);
    expect(await pageEntry(page), 'the old client does not update itself').toBe(legacyEntry);

    /* One load is all it needs: the shell is served fresh and names the new build's chunks. */
    await page.reload();
    expect(await pageEntry(page), 'one reload lands the page on the deployed build').toBe(
      deployedEntry,
    );
    expect(await pageBuild(page), 'and the page now names its build').toEqual(deployed);
    await expectAlive(sam);
    await close(sam);
  });
});
