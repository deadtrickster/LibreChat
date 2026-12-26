import { expect, test } from '@playwright/test';
import {
  OLD_LETIBOT,
  close,
  inlineNotices,
  messageBodies,
  open,
  openChat,
  letibotKeyFor,
  primeOldLetibotMedia,
} from './helpers';

/**
 * An old letibot chat read through the api: `seed-old-letibot.sh` stores every fence the head
 * writes raw in the message text, a card saved before cards were fences, and a stopped turn. The
 * read hands the browser parts only, which is what lets the browser carry no fence reader.
 */
const OLD_PARTS = '6f1d3e1a-5c3b-4a51-9a3e-0000000000a4';

type Read = Array<{
  isCreatedByUser?: boolean;
  text?: string;
  content?: Array<{
    type: string;
    card?: { title?: string; decision?: { id?: string; status?: string; answer?: string } };
    notice?: { kind?: string };
  }>;
}>;

const FENCE_WORDS = ['```letibot-', 'letibot:fallback', '"version"'];

test('an old letibot chat reads as parts: cards, a notice, the file list and a stop', async ({
  browser,
}) => {
  const s = await open(browser, 'alex');
  try {
    const raw = await s.api.get(`/api/messages/${OLD_PARTS}`);
    expect(raw.ok(), `old chat read: ${raw.status()}`).toBeTruthy();
    const body = await raw.text();
    for (const word of FENCE_WORDS.slice(0, 2)) {
      expect(body, `the read carries no ${word}`).not.toContain(word);
    }
    const replies = (JSON.parse(body) as Read).filter((m) => m.isCreatedByUser === false);
    expect(replies.map((reply) => reply.content?.map((part) => part.type))).toEqual([
      ['text', 'tool_call', 'notice', 'text', 'changed_files', 'card'],
      ['text', 'card'],
      ['text', 'notice'],
      ['text', 'card'],
    ]);
    const cards = replies.map((reply) => reply.content?.find((part) => part.type === 'card'));
    expect(cards[0]?.card?.decision).toMatchObject({ status: 'open' });
    expect(cards[1]?.card).toMatchObject({
      title: 'The session needs permission',
      decision: { id: 'req-old-legacy', status: 'open' },
    });
    expect(cards[3]?.card?.decision).toMatchObject({ status: 'answered', answer: 'postgres' });
    expect(replies[2].content?.[1].notice?.kind).toBe('stopped');
    expect(replies[0].text, 'the text is the prose a person reads').toBe(
      'Looking at the migration first.\n\nI changed two files.',
    );

    // A shared link reads the same way.
    let shared = await s.api.post(`/api/share/${OLD_PARTS}`, { data: {} });
    if (!shared.ok()) {
      shared = await s.api.get(`/api/share/link/${OLD_PARTS}`);
    }
    expect(shared.ok(), `share: ${shared.status()}`).toBeTruthy();
    const { shareId } = (await shared.json()) as { shareId: string };
    const link = await s.api.get(`/api/share/${shareId}`);
    expect(link.ok(), `shared read: ${link.status()}`).toBeTruthy();
    expect(await link.text()).not.toContain('```letibot-');

    await openChat(s, OLD_PARTS);
    const page = s.page;
    await expect(page.getByTestId('card')).toHaveCount(3);
    await expect(page.getByTestId('file-changes')).toBeVisible();
    await expect(page.getByTestId('file-change-row')).toHaveCount(2);
    await expect(page.getByTestId('tool-call').first()).toBeVisible();
    await expect(inlineNotices(page)).toHaveCount(2);
    await expect(inlineNotices(page).last()).toHaveAttribute('data-kind', 'stopped');
    const shown = (await messageBodies(page).allInnerTexts()).join('\n');
    for (const word of [...FENCE_WORDS, '```', 'The session needs permission**']) {
      expect(shown, `the page shows no ${word}`).not.toContain(word);
    }
    expect(shown).toContain('Before the deploy.');
    expect(shown).not.toContain('Reply with an option number');
    expect(s.errors, 'no page errors').toEqual([]);
  } finally {
    await close(s);
  }
});

test('an old chat with notes stored as prose reads them as labelled notice parts', async ({
  browser,
}) => {
  await primeOldLetibotMedia();
  const s = await open(browser, 'alex');
  try {
    // The picture streams from the session under the reader's own letibot key.
    await letibotKeyFor(s.api);
    const raw = await s.api.get(`/api/messages/${OLD_LETIBOT.notes}`);
    expect(raw.ok(), `notes chat read: ${raw.status()}`).toBeTruthy();
    const body = await raw.text();
    expect(body).not.toContain('```letibot-');
    expect(body, 'a seat id never reaches the label').not.toContain('(box1/cc-');
    type Part = {
      type: string;
      text?: string;
      notice?: { kind?: string; label?: string; text?: string };
      tool_media?: Array<{ filepath?: string }>;
    };
    const replies = (JSON.parse(body) as Array<{ isCreatedByUser?: boolean; content?: Part[] }>)
      .filter((m) => m.isCreatedByUser === false)
      .map((m) => m.content ?? []);
    expect(replies.map((parts) => parts.map((part) => part.type))).toEqual([
      ['text', 'changed_files', 'card'],
      ['notice', 'notice', 'text', 'notice', 'text'],
      ['text', 'tool_media'],
    ]);
    const notices = replies[1].filter((part) => part.type === 'notice').map((p) => p.notice);
    expect(notices).toEqual([
      expect.objectContaining({ kind: 'daemon', label: 'restart' }),
      expect.objectContaining({
        kind: 'room',
        label: '#host · alex@box1',
        text: '"stack 10 deployed, head-api restarted."',
      }),
      expect.objectContaining({ kind: 'monitor' }),
    ]);
    expect(replies[2][1].tool_media?.[0]?.filepath).toContain('/media/');

    await openChat(s, OLD_LETIBOT.notes);
    const page = s.page;
    const group = page.getByTestId('background-group');
    await expect(group).toHaveCount(1);
    await expect(group.getByTestId('background-summary')).toContainText('1 restart · 1 room');
    // The model's answers are its words, never folded in with the notes.
    await expect(page.getByText('Standing by.')).toHaveCount(1);
    await expect(page.getByText('Nothing pending.')).toHaveCount(1);
    await group.getByTestId('background-summary').click();
    await expect(group.getByTestId('background-note')).toHaveCount(2);
    await expect(group.getByTestId('background-reply')).toHaveCount(0);
    await expect(group.locator('[data-note="true"][data-kind="room"]')).toBeVisible();
    await expect(page.getByTestId('file-changes')).toBeVisible();
    await expect(page.getByTestId('card')).toHaveCount(1);
    const picture = page.getByTestId('letibot-tool-media').locator('img').first();
    await expect(picture).toBeVisible();
    await expect
      .poll(() => picture.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    expect(s.errors, 'no page errors').toEqual([]);
  } finally {
    await close(s);
  }
});
