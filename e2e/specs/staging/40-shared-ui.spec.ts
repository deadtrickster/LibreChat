import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator } from '@playwright/test';
import {
  agentId,
  close,
  conversationId,
  expectAlive,
  open,
  openChat,
  send,
  waitForAnswer,
} from './helpers';
import type { Session } from './helpers';

/**
 * One attachment renderer for both kinds of chat. A native tool's picture and a letibot media
 * fence's picture are drawn by the same components: the test opens one chat of each kind, reads the
 * attachment's own DOM under the shared images bucket, and asserts the two structures are equal —
 * the tag path, the test ids, the accessible name and the wrapper classes, with the item's own name
 * standing in as a placeholder.
 */
const SESSION = 'e2e-session@staging';
const USER_KEY = 'e2e-token';

/** The shared bucket the pictures of one attachment group are drawn in. */
const IMAGES = '[data-testid="attachment-images"]';

/** The letibot chat this spec compares against, kept across worker restarts in a file. */
const SEATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'shared-ui-seats.json');

async function letibotChat(s: Session): Promise<string> {
  const saved = fs.existsSync(SEATS_FILE)
    ? ((JSON.parse(fs.readFileSync(SEATS_FILE, 'utf8')) as { media?: string }) ?? {})
    : {};
  if (saved.media) {
    const existing = await s.api.get(`/api/convos/${saved.media}`);
    if (existing.ok()) {
      return saved.media;
    }
  }
  const key = await s.api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: USER_KEY }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
  await s.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(SESSION)}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, 'e2e-media-image');
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(s.page);
  await waitForAnswer(s, id, 'done-marker');
  fs.writeFileSync(SEATS_FILE, JSON.stringify({ media: id }));
  return id;
}

/** The native agent chat whose tool call returns a picture. */
async function nativeImageChat(s: Session): Promise<void> {
  const agent = await agentId(s, 'Mock Assistant');
  await s.page.goto(`/c/new?agent_id=${agent}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, 'e2e-image draw something');
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  await waitForAnswer(s, conversationId(s.page), 'Tool finished');
}

/** The attachment's own DOM, from the shared images bucket down: one line per node with its tag,
 *  test id, accessible name and classes. The item's name is a placeholder, so two pictures of two
 *  names compare; the picture's own size classes are not, since the fence's pixels and the stored
 *  file's can differ. */
async function attachmentStructure(bucket: Locator, name: string): Promise<string[]> {
  return bucket.evaluate((el, itemName) => {
    const SIZE_CLASSES =
      /^(size-full|object-contain|h-auto|w-auto|max-w-full|max-h-\[45vh\]|mt-1)$/;
    const norm = (text: string | null) =>
      (text ?? '')
        .replaceAll(itemName, '<name>')
        .replace(/^View .+ in dialog$/, 'View <name> in dialog');
    const out: string[] = [];
    const walk = (node: Element, depth: number) => {
      const tag = node.tagName.toLowerCase();
      const testid = node.getAttribute('data-testid');
      const label = node.getAttribute('aria-label');
      const alt = node.getAttribute('alt');
      const src = node.getAttribute('src');
      const classes = (node.getAttribute('class') ?? '')
        .split(/\s+/)
        .filter((token) => token.length > 0 && !SIZE_CLASSES.test(token))
        .sort()
        .join(' ');
      out.push(
        [
          `${'  '.repeat(depth)}${tag}`,
          testid ? `#${testid}` : '',
          label ? `[${norm(label)}]` : '',
          alt != null ? `{alt=${norm(alt)}}` : '',
          src != null ? '{src}' : '',
          classes ? `{${classes}}` : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
      for (const child of Array.from(node.children)) {
        walk(child, depth + 1);
      }
    };
    walk(el, 0);
    return out;
  }, name);
}

/** The picture one attachment group holds, loaded: its bucket and the button that opens its
 *  lightbox, waited for as a reader waits for the bytes to land. */
async function picture(body: Locator, name: string): Promise<{ bucket: Locator; button: Locator }> {
  const bucket = body.locator(IMAGES).first();
  await expect(bucket).toBeVisible({ timeout: 30_000 });
  const button = bucket.getByRole('button', { name: `View ${name} in dialog` });
  await button.scrollIntoViewIfNeeded();
  await expect
    .poll(() => button.locator('img').evaluate((el) => (el as HTMLImageElement).naturalWidth), {
      timeout: 30_000,
    })
    .toBeGreaterThan(0);
  return { bucket, button };
}

test('a native tool image and a letibot media fence draw the same attachment', async ({
  browser,
}) => {
  const s = await open(browser, 'alex');
  try {
    // The native chat: the agent's image tool returns a picture, drawn under its tool row.
    await nativeImageChat(s);
    const nativeBody = s.page.locator('[data-testid="message-body"]').last();
    const nativeBucket = nativeBody.locator(IMAGES).first();
    await expect(nativeBucket).toBeVisible({ timeout: 30_000 });
    const nativeButton = nativeBucket.getByRole('button', { name: /^View .+ in dialog$/ });
    await nativeButton.scrollIntoViewIfNeeded();
    await expect
      .poll(
        () => nativeButton.locator('img').evaluate((el) => (el as HTMLImageElement).naturalWidth),
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
    const nativeName = (await nativeButton.getAttribute('aria-label'))!.replace(
      /^View (.+) in dialog$/,
      '$1',
    );
    const native = await attachmentStructure(nativeBucket, nativeName);

    // The letibot chat: the media fence's picture, in its message body, drawn by the same group.
    const id = await letibotChat(s);
    await openChat(s, id);
    const letibotBody = s.page.locator('[data-testid="message-body"]').last();
    await expect(letibotBody).toBeVisible({ timeout: 30_000 });
    const { bucket: letibotBucket } = await picture(letibotBody, 'shot.png');
    const letibot = await attachmentStructure(letibotBucket, 'shot.png');

    expect(letibot).toEqual(native);
    // The shared renderer's own nodes are in both, so an empty pair cannot pass.
    expect(native[0]).toContain('#attachment-images');
    expect(native.join('\n')).toContain('button [View <name> in dialog]');
    expect(native.join('\n')).toContain('{src}');

    // The letibot message draws no fence text and no second renderer's node.
    await expect(letibotBody.locator('[data-testid="letibot-media"]')).toHaveCount(0);
    await expect(letibotBody.filter({ hasText: '```letibot-media' })).toHaveCount(0);
    await expectAlive(s);
  } finally {
    await close(s);
  }
});
