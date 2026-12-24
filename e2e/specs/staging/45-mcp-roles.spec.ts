import { test, expect, request as pwRequest } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { MOCK_URL, apiAs, close, open, startChat } from './helpers';

/**
 * A server whose `roles` leaves a role out (`home`: ADMIN and ADULT) is absent for that role from
 * every list the client builds on, and the server refuses it a call the client was never offered.
 * Sam is ADULT for this spec and USER again after it; Kid stays USER.
 */

const HOME_TOOL = /"(fan_status_mcp_home)"/;

async function adminApi(): Promise<APIRequestContext> {
  return (await apiAs('alex')).api;
}

async function joinRole(admin: APIRequestContext, role: string, userId: string) {
  const res = await admin.post(`/api/admin/roles/${role}/members`, { data: { userId } });
  expect(res.ok(), `add ${userId} to ${role}: ${res.status()} ${await res.text()}`).toBeTruthy();
}

/** Leaving a custom role puts the user back in USER. */
async function leaveRole(admin: APIRequestContext, role: string, userId: string) {
  const res = await admin.delete(`/api/admin/roles/${role}/members/${userId}`);
  expect(res.ok(), `remove ${userId} from ${role}: ${res.status()}`).toBeTruthy();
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

/** The servers the MCP panel lists, each row's text starting with the server's title. */
async function panelServers(page: Page): Promise<string[]> {
  await page.getByRole('button', { name: 'MCP Settings' }).click();
  const list = page.getByRole('list', { name: 'MCP Servers' });
  await expect(list.getByRole('listitem').filter({ hasText: /^CAD$/ })).toBeVisible({
    timeout: 20_000,
  });
  return (await list.getByRole('listitem').allTextContents()).map((n) => n.trim());
}

async function agentWith(s: { api: APIRequestContext; who: string }, tools: string[]) {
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
    await joinRole(admin, 'ADULT', samId);
  });

  test.afterAll(async () => {
    await leaveRole(admin, 'ADULT', samId);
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

      const adultPanel = await panelServers(sam.page);
      expect(
        adultPanel.some((n) => n.startsWith('Home')),
        adultPanel.join(' | '),
      ).toBe(true);
      const kidPanel = await panelServers(kid.page);
      expect(
        kidPanel.some((n) => n.startsWith('Home')),
        kidPanel.join(' | '),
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
      const row = sam.page.getByTestId('tool-call').first();
      await expect(row, 'the row names the tool by its configured title').toContainText(
        'Read the fan',
      );
      await expect(row).not.toContainText('fan_status');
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
        const own = (await res.json()) as { id: string; tools?: string[] };
        expect(own.tools ?? [], 'the hidden tool is not saved on her agent').not.toContain(
          'fan_status_mcp_home',
        );
      }
      // An administrator's agent that holds the tool, shared with everyone.
      const made = await agentWith({ api: admin, who: 'alex' }, ['fan_status_mcp_home']);
      expect(made.ok(), `admin agent: ${made.status()}`).toBeTruthy();
      const shared = (await made.json()) as { id: string; _id: string; tools?: string[] };
      expect(shared.tools).toContain('fan_status_mcp_home');
      const acl = await admin.put(`/api/permissions/agent/${shared._id}`, {
        data: { updated: [], removed: [], public: true, publicAccessRoleId: 'agent_viewer' },
      });
      expect(acl.ok(), `share the agent: ${acl.status()} ${await acl.text()}`).toBeTruthy();
      await startChat(kid, 'e2e-home how is the fan', {
        url: `/c/new?agent_id=${shared.id}`,
        // The turn stops before the model: the agent's only tool is one she may not use.
        until: 'AGENT_EXPECTED_MCP_TOOLS_UNAVAILABLE',
      });
      expect(await homeCalls(since), 'no call reached the home server').toEqual([]);
    } finally {
      await close(kid);
    }
  });
});
