import { expect, test } from '@playwright/test';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { apiAs, close, expectAlive, open } from './helpers';
import type { Session } from './helpers';

/**
 * The chat trash: a delete moves the chat to the Trash with an Undo toast, the Trash lists it
 * with its purge countdown, Restore brings it back, Delete forever and Empty trash destroy it
 * after a confirm, and a shared link to a trashed chat answers like a missing one.
 */

type Listed = { conversationId: string; title?: string };

/** Imports chats through the conversation import, so the spec does not wait on model turns. */
async function importChats(api: APIRequestContext, titles: string[]): Promise<Map<string, string>> {
  const now = Date.now();
  const payload = titles.map((name, i) => ({
    uuid: `trash-${now}-${i}`,
    name,
    created_at: new Date(now - (titles.length - i) * 60_000).toISOString(),
    chat_messages: [
      { uuid: `h-${now}-${i}`, sender: 'human', text: `Question for ${name}` },
      { uuid: `a-${now}-${i}`, sender: 'assistant', text: `Answer for ${name}` },
    ],
  }));
  const res = await api.post('/api/convos/import', {
    multipart: {
      file: {
        name: 'chats.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(payload)),
      },
    },
  });
  expect(res.status(), `import: ${await res.text()}`).toBe(201);
  const ids = new Map<string, string>();
  await expect
    .poll(async () => {
      const list = await listChats(api);
      for (const title of titles) {
        const hit = list.find((c) => c.title === title);
        if (hit) {
          ids.set(title, hit.conversationId);
        }
      }
      return ids.size;
    })
    .toBe(titles.length);
  return ids;
}

async function listChats(api: APIRequestContext): Promise<Listed[]> {
  const res = await api.get('/api/convos?limit=100');
  expect(res.ok()).toBeTruthy();
  return (await res.json()).conversations as Listed[];
}

async function trashIds(api: APIRequestContext): Promise<string[]> {
  const res = await api.get('/api/convos/trash');
  expect(res.ok()).toBeTruthy();
  return ((await res.json()).conversations as Listed[]).map((c) => c.conversationId);
}

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="convo-item"][data-conversation-id="${id}"]`);

/** On a phone the sidebar is a drawer, which may already be open. */
async function showSidebar(page: Page, target: Locator) {
  const drawer = page.getByTestId('header-open-sidebar-button');
  if (!(await target.isVisible()) && (await drawer.isVisible())) {
    await drawer.click();
  }
}

async function deleteFromRow(page: Page, id: string) {
  const item = row(page, id);
  await showSidebar(page, item);
  await expect(item).toBeVisible({ timeout: 20_000 });
  await item.hover();
  /* A phone shows a placeholder trigger until the row's menu is first opened. */
  const menu = page.locator(`[id="conversation-menu-${id}"]`);
  if (await menu.isVisible()) {
    await menu.click();
  } else {
    await item.getByTestId('convo-options-trigger').click();
  }
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const dialog = page.locator('#delete-conversation-dialog');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog).toBeHidden();
}

async function openTrash(page: Page) {
  await showSidebar(page, page.getByTestId('nav-user'));
  await page.getByTestId('nav-user').click();
  await page.getByTestId('nav-trash').click();
  await expect(page.getByTestId('trash-dialog')).toBeVisible();
}

test('delete moves a chat to the trash, Undo and Restore bring it back, Delete forever ends it', async ({
  browser,
}) => {
  const alex = await open(browser, 'alex');
  try {
    const stamp = Date.now();
    const keep = `Trash keep ${stamp}`;
    const gone = `Trash gone ${stamp}`;
    const ids = await importChats(alex.api, [keep, gone]);
    const goneId = ids.get(gone) as string;
    await alex.page.reload();
    await expect(alex.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });

    await deleteFromRow(alex.page, goneId);
    const toast = alex.page.locator('.toast-root').filter({ hasText: 'Moved to Trash' });
    await expect(toast).toBeVisible();
    await expect(row(alex.page, goneId)).toHaveCount(0);
    expect(await trashIds(alex.api)).toContain(goneId);
    expect((await listChats(alex.api)).map((c) => c.conversationId)).not.toContain(goneId);

    await toast.getByTestId('toast-action').click();
    await expect(row(alex.page, goneId)).toBeVisible({ timeout: 20_000 });
    expect(await trashIds(alex.api)).not.toContain(goneId);

    await deleteFromRow(alex.page, goneId);
    await expect(row(alex.page, goneId)).toHaveCount(0);
    await openTrash(alex.page);
    const trashed = alex.page.locator(
      `[data-testid="trash-row"][data-conversation-id="${goneId}"]`,
    );
    await expect(trashed).toContainText(gone);
    await expect(trashed.getByTestId('trash-purge')).toHaveText(/Deleted for good in 30 days/);
    await trashed.getByTestId('trash-restore').click();
    await expect(trashed).toHaveCount(0);
    await alex.page.keyboard.press('Escape');
    await expect(row(alex.page, goneId)).toBeVisible({ timeout: 20_000 });

    await deleteFromRow(alex.page, goneId);
    await openTrash(alex.page);
    await trashed.getByTestId('trash-delete-forever').click();
    await expect(alex.page.getByTestId('trash-confirm-text')).toContainText(gone);
    await alex.page.getByRole('button', { name: 'Delete forever' }).last().click();
    await expect(trashed).toHaveCount(0);
    expect(await trashIds(alex.api)).not.toContain(goneId);
    const messages = await alex.api.get(`/api/messages/${goneId}`);
    const body = messages.ok() ? await messages.json() : [];
    expect(Array.isArray(body) ? body : []).toEqual([]);
    expect((await listChats(alex.api)).map((c) => c.conversationId)).toContain(ids.get(keep));
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});

test('a shared link to a trashed chat answers like a missing one until restored', async () => {
  const { api } = await apiAs('alex');
  try {
    const title = `Trash shared ${Date.now()}`;
    const id = (await importChats(api, [title])).get(title) as string;
    const created = await api.post(`/api/share/${id}`, { data: {} });
    expect(created.ok(), `share: ${created.status()}`).toBeTruthy();
    const { shareId } = await created.json();
    expect((await api.get(`/api/share/${shareId}`)).status()).toBe(200);

    const del = await api.delete('/api/convos', { data: { arg: { conversationId: id } } });
    expect((await del.json()).trashed).toBe(true);
    expect((await api.get(`/api/share/${shareId}`)).status()).toBe(404);

    await api.post('/api/convos/trash/restore', { data: { conversationIds: [id] } });
    expect((await api.get(`/api/share/${shareId}`)).status()).toBe(200);
  } finally {
    await api.dispose();
  }
});

test('delete-all trashes every chat and one restore brings them all back', async () => {
  const { api } = await apiAs('sam');
  try {
    const stamp = Date.now();
    await importChats(api, [`Sam one ${stamp}`, `Sam two ${stamp}`]);
    // Earlier specs may have added Sam to shared chats: delete-all leaves those, it does not trash them.
    const mine = (await listChats(api))
      .filter((c) => c.title?.endsWith(String(stamp)))
      .map((c) => c.conversationId);
    expect(mine).toHaveLength(2);

    /* The pinned Assistant chat cannot be deleted, so delete-all leaves it in the list. */
    const me = await (await api.get('/api/assistant/me')).json();
    const others = async () =>
      (await listChats(api)).filter((c) => c.conversationId !== me.profile?.conversationId);

    const res = await api.delete('/api/convos/all');
    expect(res.status()).toBe(201);
    const body = await res.json();
    expect(body.trashed).toBe(true);
    expect(await others()).toEqual([]);
    expect(body.conversationIds).toEqual(expect.arrayContaining(mine));
    expect(await trashIds(api)).toEqual(expect.arrayContaining(body.conversationIds));

    await api.post('/api/convos/trash/restore', {
      data: { conversationIds: body.conversationIds },
    });
    expect((await others()).map((c) => c.conversationId).sort()).toEqual(
      [...body.conversationIds].sort(),
    );
  } finally {
    await api.dispose();
  }
});

test('Empty trash destroys everything in it after a confirm', async ({ browser }) => {
  const sam: Session = await open(browser, 'sam');
  try {
    const stamp = Date.now();
    const ids = await importChats(sam.api, [`Empty a ${stamp}`, `Empty b ${stamp}`]);
    for (const id of ids.values()) {
      await sam.api.delete('/api/convos', { data: { arg: { conversationId: id } } });
    }
    await openTrash(sam.page);
    await sam.page.getByTestId('trash-empty-all').click();
    await sam.page.getByRole('button', { name: 'Delete forever' }).last().click();
    await expect(sam.page.getByTestId('trash-empty')).toBeVisible();
    expect(await trashIds(sam.api)).toEqual([]);
    await expectAlive(sam);
  } finally {
    await close(sam);
  }
});

test('the Undo toast works on a phone', async ({ browser }) => {
  const alex = await open(browser, 'alex', {
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  try {
    const title = `Trash phone ${Date.now()}`;
    const id = (await importChats(alex.api, [title])).get(title) as string;
    await alex.page.reload();
    await expect(alex.page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
    await deleteFromRow(alex.page, id);
    const toast = alex.page.locator('.toast-root').filter({ hasText: 'Moved to Trash' });
    await expect(toast).toBeInViewport();
    const undo = toast.getByTestId('toast-action');
    /* The toast scales in, so its target is measured once it has landed. */
    await expect
      .poll(async () => (await undo.boundingBox())?.height ?? 0)
      .toBeGreaterThanOrEqual(40);
    await undo.tap();
    await expect.poll(async () => (await trashIds(alex.api)).includes(id)).toBe(false);
    await expectAlive(alex);
  } finally {
    await close(alex);
  }
});
