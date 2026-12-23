import { expect, test } from '@playwright/test';
import type { Session } from './helpers';
import {
  close,
  conversationId,
  expectAlive,
  newChat,
  open,
  send,
  startChat,
  waitForAnswer,
} from './helpers';

/** The sidebar rows, top first. */
const rowOrder = (s: Session) =>
  s.page
    .locator('[data-testid="convo-item"]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-conversation-id') ?? ''));

const row = (s: Session, id: string) =>
  s.page.locator(`[data-testid="convo-item"][data-conversation-id="${id}"]`);

/** One turn, past the point the answer is saved: the drop the spec is about happens after it. */
async function ask(s: Session, id: string, text: string) {
  await send(s.page, text);
  await waitForAnswer(s, id, text);
}

/** The list API's own row, which is where the ranking key is visible. */
async function listRow(s: Session, id: string) {
  const res = await s.api.get('/api/convos?sortBy=importance&limit=100');
  expect(res.ok(), `conversation list: ${res.status()}`).toBeTruthy();
  const body = await res.json();
  return (body.conversations ?? []).find(
    (convo: { conversationId: string }) => convo.conversationId === id,
  );
}

test('a first turn leaves the new chat at the head of the sidebar', async ({ browser }) => {
  const s = await open(browser, 'kid');

  /* A chat with four turns is importance-scored, and scores high enough that one question used
     to land below it: that is the drop this spec watches for. */
  const longId = await startChat(s, 'floor-long-1');
  for (const text of ['floor-long-2', 'floor-long-3', 'floor-long-4']) {
    await ask(s, longId, text);
  }
  const longRow = await listRow(s, longId);
  expect(
    longRow.userTurnCount,
    'the seeded chat is counted, so it is scored',
  ).toBeGreaterThanOrEqual(3);

  await newChat(s.page);
  await send(s.page, 'floor-new-1');
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const newId = conversationId(s.page);
  await waitForAnswer(s, newId, 'floor-new-1');

  /* Turn one has ended. The new chat sits above the scored one it used to score below, and it is
     the first row in the list: the band, not the score, decides its place. */
  const freshRow = await listRow(s, newId);
  expect(freshRow.userTurnCount, 'one question is not a ranking yet').toBe(1);
  expect(freshRow.importanceRank, 'the row carries the band, above its own score').toBeGreaterThan(
    freshRow.importanceScore,
  );

  await expect
    .poll(() => rowOrder(s), { message: 'the new chat stays at the head of the sidebar' })
    .toEqual(expect.arrayContaining([newId, longId]));
  const order = await rowOrder(s);
  expect(order.indexOf(newId), 'the new chat is the first row').toBe(0);
  expect(
    order.indexOf(newId) < order.indexOf(longId),
    `new chat above the scored one: ${order.join(', ')}`,
  ).toBe(true);

  /* Its third turn ends the band: from there the chat is ranked by its score, and the row stays
     in the list rather than being lost across the boundary. */
  await ask(s, newId, 'floor-new-2');
  await ask(s, newId, 'floor-new-3');

  await expect
    .poll(() => listRow(s, newId).then((row) => row?.userTurnCount), {
      message: 'three user turns counted',
    })
    .toBe(3);
  const crossed = await listRow(s, newId);
  expect(crossed.importanceRank, 'the rank is the score once the band ends').toBe(
    crossed.importanceScore,
  );
  await expect(row(s, newId), 'the chat is still in the sidebar').toBeVisible();

  await expectAlive(s);
  await close(s);
});
