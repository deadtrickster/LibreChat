import { test, expect, request as pwRequest } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { MOCK_URL, apiAs, close, open, startChat } from './helpers';
import type { Session } from './helpers';

/**
 * A server whose `roles` leaves a role out (`home`: ADMIN and ADULT) is absent for that role from
 * every list the client builds on, and the server refuses it a call the client was never offered.
 * Sam is ADULT for this spec and USER again after it; Kid stays USER.
 */

const HOME_TOOL = /"(fan_status_mcp_home)"/;

async function adminApi(): Promise<APIRequestContext> {
  return (await apiAs('alex')).api;
}

async function setRole(admin: APIRequestContext, role: string, userId: string) {
  const res = await admin.post(`/api/admin/roles/${role}/members`, { data: { userId } });
  expect(res.ok(), `add ${userId} to ${role}: ${res.status()} ${await res.text()}`).toBeTruthy();
}

/** ADULT with USER's permissions, so the role differs from USER only by the servers it sees. */
async function ensureAdultRole(admin: APIRequestContext) {
  if ((await admin.get('/api/admin/roles/ADULT')).ok()) {
    return;
  }
  const user = await admin.get('/api/admin/roles/USER');
  expect(user.ok(), `read USER: ${user.status()}`).toBeTruthy();
  const { role } = (await user.json()) as { role: { permissions: object } };
  const res = await admin.post('/api/admin/roles', {
    data: { name: 'ADULT', description: 'Adults', permissions: role.permissions },
  });
  expect(res.ok(), `create ADULT: ${res.status()} ${await res.text()}`).toBeTruthy();
}

async function listed(api: APIRequestContext): Promise<{ servers: string; tools: string }> {
  const servers = await api.get('/api/mcp/servers');
  expect(servers.ok(), `mcp servers: ${servers.status()}`).toBeTruthy();
  const tools = await api.get('/api/mcp/tools');
  expect(tools.ok(), `mcp tools: ${tools.status()}`).toBeTruthy();
  const agentTools = await api.get('/api/agents/tools');
  expect(agentTools.ok(), `agent tools: ${agentTools.status()}`).toBeTruthy();
  return {
    servers: JSON.stringify(Object.keys(await servers.json())),
    tools: JSON.stringify(await tools.json()) + JSON.stringify(await agentTools.json()),
  };
}

/** The server buttons the composer's tools dialog offers. */
async function pickerServers(page: Page): Promise<string[]> {
  await page.goto('/c/new');
  await page.getByRole('button', { name: 'Attach and tools' }).click();
  const dialog = page.getByRole('dialog', { name: 'Attach and tools' });
  await expect(dialog.getByRole('button', { name: /^CAD\b/ })).toBeVisible({ timeout: 20_000 });
  const names = await dialog.getByRole('button').allTextContents();
  await page.keyboard.press('Escape');
  return names.map((n) => n.trim());
}

async function agentWith(s: Session, tools: string[]) {
  return s.api.post('/api/agents', {
    data: {
      name: `Home (${s.who})`,
      instructions: 'Read the fan when asked.',
      provider: 'Mock',
      model: 'mock-chat',
      tools,
    },
  });
}

type LogEntry = {
  t: number;
  path: string;
  body?: { method?: string; params?: { name?: string } };
  headers?: Record<string, string>;
};

/** Tool calls the home server took since `since` (seconds, the mock's clock is the host's). */
async function homeCalls(since: number): Promise<LogEntry[]> {
  const mock = await pwRequest.newContext({ baseURL: MOCK_URL });
  try {
    const log = (await (await mock.get('/_log')).json()) as LogEntry[];
    return log.filter(
      (e) => e.t >= since && e.path === '/home/mcp' && e.body?.method === 'tools/call',
    );
  } finally {
    await mock.dispose();
  }
}

test.describe('a role-gated MCP server', () => {
  let admin: APIRequestContext;
  let samId: string;

  test.beforeAll(async () => {
    admin = await adminApi();
    await ensureAdultRole(admin);
    const sam = await apiAs('sam');
    samId = sam.userId;
    await sam.api.dispose();
    await setRole(admin, 'ADULT', samId);
  });

  test.afterAll(async () => {
    await setRole(admin, 'USER', samId);
    await admin.dispose();
  });

  test('is listed for an adult and absent for a kid', async ({ browser }) => {
    const sam = await open(browser, 'sam');
    const kid = await open(browser, 'kid');
    try {
      const adult = await listed(sam.api);
      expect(adult.servers).toContain('"home"');
      expect(adult.tools).toMatch(HOME_TOOL);

      const child = await listed(kid.api);
      expect(child.servers).toContain('"cad"');
      expect(child.servers).not.toContain('"home"');
      expect(child.tools).not.toMatch(/_mcp_home/);

      expect(await pickerServers(sam.page)).toEqual(
        expect.arrayContaining([expect.stringMatching(/^Home\b/)]),
      );
      const kidPicker = await pickerServers(kid.page);
      expect(
        kidPicker.some((n) => /^Home\b/.test(n)),
        kidPicker.join(' | '),
      ).toBe(false);
    } finally {
      await close(sam, kid);
    }
  });

  test('answers an adult, with the role and user headers', async ({ browser }) => {
    const sam = await open(browser, 'sam');
    try {
      const tool = JSON.stringify(await (await sam.api.get('/api/mcp/tools')).json()).match(
        HOME_TOOL,
      )?.[1];
      expect(tool, 'home tool listed for the adult').toBeTruthy();
      const res = await agentWith(sam, [tool as string]);
      expect(res.ok(), `adult agent: ${res.status()} ${await res.text()}`).toBeTruthy();
      const agent = (await res.json()) as { id: string; tools?: string[] };
      expect(agent.tools).toContain(tool);

      const since = Date.now() / 1000;
      await startChat(sam, 'e2e-home how is the fan', {
        url: `/c/new?agent_id=${agent.id}`,
        until: 'Tool finished',
      });
      const calls = await homeCalls(since);
      expect(calls.map((c) => c.body?.params?.name)).toContain('fan_status');
      expect(calls[0].headers).toEqual({ 'x-home-role': 'ADULT', 'x-home-user': samId });
      await expect(sam.page.getByTestId('tool-call').first()).toBeVisible();
    } finally {
      await close(sam);
    }
  });

  test('refuses a kid who asks for it by name', async ({ browser }) => {
    const kid = await open(browser, 'kid');
    try {
      const reinit = await kid.api.post('/api/mcp/home/reinitialize');
      expect(reinit.status(), 'reinitialize a hidden server').toBe(404);
      expect((await kid.api.get('/api/mcp/servers/home')).ok(), 'read a hidden server').toBe(false);

      const since = Date.now() / 1000;
      const res = await agentWith(kid, ['fan_status_mcp_home']);
      if (res.ok()) {
        const agent = (await res.json()) as { id: string };
        await startChat(kid, 'e2e-home how is the fan', { url: `/c/new?agent_id=${agent.id}` });
        await expect(kid.page.getByText('No home tool offered.').first()).toBeVisible();
      }
      expect(await homeCalls(since), 'no call reached the home server').toEqual([]);
    } finally {
      await close(kid);
    }
  });
});
