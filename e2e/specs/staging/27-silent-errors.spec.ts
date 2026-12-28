import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Session } from './helpers';
import {
  atLoud,
  close,
  expectAlive,
  makeBrokeSelectable,
  messageBodies,
  open,
  openChat,
  sharedChat,
} from './helpers';

/**
 * A provider that fails a turn in a shared chat: the turn ends with an error a person can read, on
 * every member's page, and the model switch that led there is one event row, from → to, with its
 * time on it.
 */

const selector = (page: Page) => page.getByRole('button', { name: 'Select a model' }).first();
const switchRows = (page: Page) =>
  page.locator('[data-system-turn="true"]').filter({ hasText: 'switched the model:' });
const switchBubbles = (page: Page) =>
  page.locator('.user-turn').filter({ hasText: 'switched the model' });

type Failure = {
  endpoint: string;
  model: string;
  /** What the error says on the page. */
  copy: RegExp;
  /** What the saved failure carries, so the copy came from the typed payload and not from prose. */
  marker: string;
};

/** One failure per class the mock answers with; the copy names the endpoint and says what to do. */
const FAILURES: Failure[] = [
  {
    endpoint: 'Broke',
    model: 'broke-402',
    copy: /Broke cannot answer right now: its account has run out of credit/,
    marker: '"type":"upstream_model_error","status":402,"reason":"out_of_balance"',
  },
  {
    endpoint: 'Broke',
    model: 'broke-401',
    copy: /Broke cannot answer right now: its access key is not working/,
    marker: '"type":"upstream_model_error","status":401,"reason":"invalid_key"',
  },
  {
    endpoint: 'Broke',
    model: 'broke-429',
    // LangChain classifies a 429 itself.
    copy: /The model is busy right now/,
    marker: '"type":"model_rate_limit"',
  },
  {
    endpoint: 'Broke',
    model: 'broke-500',
    copy: /Broke is having trouble right now/,
    marker: '"type":"upstream_model_error","status":500,"reason":"provider_down"',
  },
  {
    endpoint: 'Dead',
    model: 'dead-chat',
    copy: /Cannot reach Dead right now/,
    marker: '"type":"upstream_model_error","reason":"unreachable"',
  },
];

/**
 * An endpoint's models open in their own popover, outside the selector dialog. An endpoint is
 * matched alone (`^Broke$`, or it would hit the agent "Broke Agent"), and the chat's own endpoint
 * reads "Broke selected" in the list.
 */
async function pick(page: Page, { endpoint, model }: Failure) {
  const listed = (name: string) => new RegExp(`^${name}(\\s*selected)?$`);
  await selector(page).click();
  await page.getByRole('dialog', { name: 'Select a model' }).waitFor();
  await page
    .getByRole('option', { name: listed(endpoint) })
    .last()
    .click();
  const modelOption = page.getByRole('option', { name: listed(model) }).last();
  await expect(modelOption).toBeVisible({ timeout: 10_000 });
  await modelOption.click();
}

/** The failed turn, as a participant's own history read holds it: an error part carrying its class. */
async function expectSavedFailure(s: Session, id: string, failure: Failure) {
  await expect
    .poll(
      async () => {
        const res = await s.api.get(`/api/messages/${id}`);
        const list: { text?: string; content?: unknown }[] = res.ok() ? await res.json() : [];
        /* The error part holds the payload as a string: read it unescaped. */
        return list.some((m) =>
          JSON.stringify([m.text ?? '', m.content ?? ''])
            .replace(/\\"/g, '"')
            .includes(failure.marker),
        );
      },
      { timeout: 20_000, message: `${s.who} reads the failed turn of ${failure.model}` },
    )
    .toBe(true);
}

test('every upstream failure ends the turn with a human error on every member’s page', async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const alex = await open(browser, 'alex');
  const kid = await open(browser, 'kid');
  // Kid's switches are a `system` row on Alex's page, drawn at loud.
  await atLoud(alex);
  const id = await sharedChat(alex, kid, 'silent errors');
  await openChat(alex, id, true);
  await openChat(kid, id, true);

  let from = 'Mock Assistant';
  for (const [i, failure] of FAILURES.entries()) {
    /* A 402 or a 401 on a provider greys it in the picker until a probe says it is back: the
     * provider is let back in before the next pick on it, or the picker would refuse the row. */
    await makeBrokeSelectable();
    await pick(kid.page, failure);
    await expect(selector(kid.page)).toContainText(failure.model);
    await expect(selector(alex.page), "Alex's selector follows").toContainText(failure.model, {
      timeout: 20_000,
    });

    // One event row per switch, on both pages: from → to, when, and nothing to click.
    for (const page of [kid.page, alex.page]) {
      const row = switchRows(page).last();
      await expect(switchRows(page)).toHaveCount(i + 1);
      await expect(row).toContainText(`Kid switched the model: ${from} → ${failure.model}`);
      const when = row.locator('h2 time');
      await expect(when).toBeVisible();
      await expect(when).toHaveCSS('opacity', '1');
      await expect(when).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
      await expect(row.getByRole('button')).toHaveCount(0);
      await expect(switchBubbles(page)).toHaveCount(0);
      await row.screenshot({ path: testInfo.outputPath(`silent-errors/row-${i + 1}.png`) });
    }

    await kid.page.getByTestId('text-input').fill(`@bot try ${failure.model}`);
    await kid.page.getByTestId('send-button').click();

    // Live, without a reload: on the sender's page and on the other member's.
    for (const page of [kid.page, alex.page]) {
      await expect(messageBodies(page).filter({ hasText: failure.copy }).first()).toBeVisible({
        timeout: 30_000,
      });
    }
    for (const s of [kid, alex]) {
      await expectSavedFailure(s, id, failure);
      // The turn ended: the saved turn added no switch row.
      await expect(switchRows(s.page)).toHaveCount(i + 1);
    }
    // A viewport shot, so the next step finds the page as it left it.
    await kid.page.screenshot({
      path: testInfo.outputPath(`silent-errors/kid-${failure.model}.png`),
    });
    from = failure.model;
  }

  // Stored once: a reload shows the same rows and the same errors.
  await kid.page.reload();
  await alex.page.reload();
  for (const s of [kid, alex]) {
    await expect(s.page.getByTestId('text-input')).toBeVisible();
    await expect(switchRows(s.page)).toHaveCount(FAILURES.length);
    for (const failure of FAILURES) {
      await expect(messageBodies(s.page).filter({ hasText: failure.copy })).toHaveCount(1);
    }
    await expect(switchBubbles(s.page)).toHaveCount(0);
  }
  await alex.page.screenshot({
    path: testInfo.outputPath('silent-errors/alex.png'),
    fullPage: true,
  });
  await expectAlive(alex);
  await expectAlive(kid);
  await close(alex, kid);
});
