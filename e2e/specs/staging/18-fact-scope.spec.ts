import { expect, test } from '@playwright/test';
import type { APIRequestContext, Session } from './helpers';
import {
  answerOnScreen,
  befriend,
  close,
  expectAlive,
  invite,
  open,
  openChat,
  startChat,
  typeAndSend,
  openMenuPanel,
} from './helpers';

type Fact = { text: string; owner: string | null; scope: string | null };

const PERSONA = {
  name: 'Sage',
  handle: 'sage',
  aliases: ['Sage'],
  endpoint: 'Mock',
  model: 'mock-chat',
  instructions: 'You are Sage, the family assistant.',
};

async function deletePersonas(s: Session, name: string) {
  const existing = await (await s.api.get('/api/social/personas')).json();
  for (const p of Array.isArray(existing) ? existing : []) {
    if (p.name === name) {
      await s.api.delete(`/api/social/personas/${p.personaId ?? p.id ?? p._id}`);
    }
  }
}

/** Facts the owner's Memory tab lists, as the API gives them. */
async function factsOf(api: APIRequestContext, personaId: string): Promise<Fact[]> {
  const res = await api.get(`/api/social/personas/${personaId}/memory`);
  if (!res.ok()) {
    return [];
  }
  const { groups } = await res.json();
  return groups.flatMap((g: { facts: Fact[] }) => g.facts);
}

const byText = (facts: Fact[], needle: string) => facts.find((f) => f.text.includes(needle));

/** Add the persona to the chat on screen and take the floor's delays out of the test. */
async function addPersona(s: Session, id: string) {
  await openMenuPanel(s.page, 'personas');
  const inChat = s.page.getByTestId('conversation-personas');
  // Adding a persona makes the chat live; wait for its event stream as a person would see it.
  const live = s.page.waitForResponse((r) => r.url().includes(`/api/convos/${id}/events`), {
    timeout: 20_000,
  });
  await inChat.getByRole('button', { name: PERSONA.name }).click();
  const connected = await live.then(() => true).catch(() => false);
  expect.soft(connected, 'chat follows live events once the persona is added').toBe(true);
  await expect(inChat.getByRole('button', { name: `Remove ${PERSONA.name}` })).toBeVisible();
  const floor = await s.api.patch(`/api/social/personas/conversations/${id}/floor`, {
    data: { minDelayMs: 0, maxDelayMs: 0, cooldownMs: 0 },
  });
  expect(floor.ok()).toBeTruthy();
}

test('a fact told in private stays out of chats shared with Sam or Kid', async ({ browser }) => {
  test.setTimeout(240_000);
  const alex = await open(browser, 'alex');
  const { page } = alex;
  await deletePersonas(alex, PERSONA.name);
  const sam = await open(browser, 'sam');
  const kid = await open(browser, 'kid');
  const created = await alex.api.post('/api/social/personas', { data: PERSONA });
  expect(created.status(), await created.text()).toBe(201);
  const { personaId, homeConversationId } = await created.json();

  // The home chat is the parent's private talk. Its extractor stores what Alex says there.
  await openChat(alex, homeConversationId);
  await typeAndSend(page, 'e2e-extract my locker code is 4711');
  await answerOnScreen(alex, homeConversationId, 'Mock reply:');
  await expect
    .poll(() => factsOf(alex.api, personaId).then((f) => Boolean(byText(f, 'locker code'))), {
      timeout: 30_000,
      message: 'the extractor stored the fact from the home chat',
    })
    .toBe(true);

  // Another private chat of Alex's: the fact is recalled there, and so is the home chat.
  const priv = await startChat(alex, 'fact scope private chat');
  await addPersona(alex, priv);
  await typeAndSend(page, "@sage e2e-remember Sam's sailboat is called Marlin");
  await answerOnScreen(alex, priv, "Sage remembered Sam's sailboat is called Marlin:");
  await typeAndSend(page, '@sage e2e-recall Mar+lin');
  await answerOnScreen(alex, priv, 'Sage recall marlin: facts=YES home=YES');
  // A `+` keeps the needle out of the cue's own line, which recall carries back too.
  await typeAndSend(page, '@sage e2e-recall 47+11');
  await answerOnScreen(alex, priv, 'Sage recall 4711: facts=YES home=YES');

  // Sam joins: neither the private fact nor the home chat is in the persona's prompt any more.
  await befriend(alex, sam);
  await invite(alex, priv, sam);
  await typeAndSend(page, '@sage e2e-recall 47+11');
  await answerOnScreen(alex, priv, 'Sage recall 4711: facts=NO home=NO');
  await typeAndSend(page, '@sage e2e-recall Mar+lin');
  await answerOnScreen(alex, priv, 'Sage recall marlin: facts=NO home=NO');

  // A fact told with Alex and Sam is recalled in front of both of them.
  await typeAndSend(page, '@sage e2e-remember Sam takes liquorice tea');
  await answerOnScreen(alex, priv, 'Sage remembered Sam takes liquorice tea:');
  await typeAndSend(page, '@sage e2e-recall liqu+orice');
  await answerOnScreen(alex, priv, 'Sage recall liquorice: facts=YES home=NO');

  // ... and not in a chat with Alex and Kid.
  await befriend(alex, kid);
  const withKid = await startChat(alex, 'fact scope chat with Kid');
  await addPersona(alex, withKid);
  await invite(alex, withKid, kid);
  await typeAndSend(page, '@sage e2e-recall liqu+orice');
  await answerOnScreen(alex, withKid, 'Sage recall liquorice: facts=NO home=NO');

  // The facts all exist: the owner sees them, each with who it was said to. Sam may not read them.
  const facts = await factsOf(alex.api, personaId);
  expect(facts.length).toBeGreaterThanOrEqual(3);
  const alone = `private:${alex.userId}`;
  expect(byText(facts, 'locker code')).toMatchObject({ scope: alone, owner: alex.userId });
  expect(byText(facts, 'Marlin')).toMatchObject({ scope: alone, owner: alex.userId });
  expect(byText(facts, 'liquorice')).toMatchObject({
    scope: `private:${[alex.userId, sam.userId].map(encodeURIComponent).sort().join(',')}`,
    owner: alex.userId,
  });
  expect((await sam.api.get(`/api/social/personas/${personaId}/memory`)).status()).toBe(403);

  await expectAlive(alex);
  await expectAlive(sam);
  await expectAlive(kid);
  const deleted = await alex.api.delete(`/api/social/personas/${personaId}`);
  expect(deleted.ok()).toBeTruthy();
  await close(alex, sam, kid);
});
