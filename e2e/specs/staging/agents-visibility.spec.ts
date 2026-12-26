import { test, expect, request as pwRequest } from '@playwright/test';
import type { APIRequestContext, Browser, Page } from '@playwright/test';
import { pickerRow } from './helpers';

/**
 * An agent created the way ~/librechat/.mkcadagent.py creates one — straight through the REST
 * API, with MCP tools of one server and a public-view ACL, never named in `modelSpecs` — has to
 * be selectable by its author: in the model menu's Agents group and in the Agents marketplace,
 * and reachable by another user through the public view.
 *
 * Run against a staging stack (E2E_BASE_URL, E2E_PASSWORD). Self-contained: no suite fixture.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://localhost:3380';
const PASSWORD = process.env.E2E_PASSWORD ?? 'staging-pass-1';
/** uaParser refuses API calls that do not look like a browser. */
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

const AUTHOR = 'alex@e2e.test';
const OTHER = 'sam@e2e.test';
const AGENT_NAME = 'CAD designer (API)';
/** The agent the staging seed creates through the API; it is not named in modelSpecs either. */
const SEEDED_AGENT = 'CAD designer';
const DEFAULT_SPEC = 'Mock Assistant';

type Session = { page: Page; api: APIRequestContext; errors: string[] };

async function loginApi(email: string): Promise<{ api: APIRequestContext; token: string }> {
  const anon = await pwRequest.newContext({ baseURL: BASE_URL, userAgent: USER_AGENT });
  const res = await anon.post('/api/auth/login', { data: { email, password: PASSWORD } });
  expect(res.ok(), `login ${email}: ${res.status()}`).toBeTruthy();
  const { token } = await res.json();
  await anon.dispose();
  const api = await pwRequest.newContext({
    baseURL: BASE_URL,
    userAgent: USER_AGENT,
    extraHTTPHeaders: { Authorization: `Bearer ${token}` },
  });
  return { api, token };
}

async function open(browser: Browser, email: string): Promise<Session> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await context.addInitScript(() => localStorage.setItem('navVisible', 'true'));
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  const { api } = await loginApi(email);
  return { page, api, errors };
}

/** The cad server's tool, as the server advertises it — the agent must not end up tool-less. */
async function cadTool(api: APIRequestContext): Promise<string> {
  const res = await api.get('/api/mcp/tools');
  expect(res.ok(), `mcp tools: ${res.status()}`).toBeTruthy();
  const json = JSON.stringify(await res.json());
  const cad = json.match(/"(\w+_mcp_cad)"/)?.[1];
  expect(cad, `no cad MCP tool in ${json.slice(0, 400)}`).toBeTruthy();
  return cad as string;
}

/** Idempotent: POST a new agent, or PATCH the one this script made before. */
async function ensureAgent(
  api: APIRequestContext,
  tools: string[],
): Promise<{ id: string; objectId: string; name: string }> {
  const body = {
    name: AGENT_NAME,
    description: '3D-printable models: OpenSCAD, image to STL (created through the API)',
    instructions: 'You are building 3D-printable models.',
    provider: 'Mock',
    model: 'mock-chat',
    tools,
    artifacts: 'default',
    model_parameters: { max_tokens: 32768, maxContextTokens: 131072 },
    category: 'general',
  };
  const list = await api.get('/api/agents?limit=100');
  expect(list.ok(), `list agents: ${list.status()}`).toBeTruthy();
  const existing = (await list.json()) as {
    data: Array<{ id: string; name: string; _id: string }>;
  };
  const found = existing.data.find((agent) => agent.name === AGENT_NAME);
  const res = found
    ? await api.patch(`/api/agents/${found.id}`, { data: body })
    : await api.post('/api/agents', { data: body });
  expect(res.ok(), `create agent: ${res.status()} ${await res.text()}`).toBeTruthy();
  const agent = (await res.json()) as {
    id: string;
    _id: string;
    name: string;
    tools?: string[];
  };
  expect(agent.tools ?? tools, `${AGENT_NAME}: tools were dropped`).toContain(tools[0]);

  const acl = await api.put(`/api/permissions/agent/${agent._id}`, {
    data: { updated: [], removed: [], public: true, publicAccessRoleId: 'agent_viewer' },
  });
  expect(acl.ok(), `share public: ${acl.status()} ${await acl.text()}`).toBeTruthy();
  return { id: agent.id, objectId: agent._id, name: AGENT_NAME };
}

/** Open the model menu and read the options of the Agents group; null when the group is gone. */
async function agentsGroupOptions(page: Page): Promise<string[] | null> {
  await page.getByTestId('model-selector-button').first().click();
  const menu = page
    .getByRole('tree')
    .or(page.getByRole('listbox'))
    .or(page.getByRole('menu'))
    .first();
  await expect(menu).toBeVisible({ timeout: 15_000 });

  const group = pickerRow(page, /^(My Agents|Agents)\b/).first();
  if ((await group.count()) === 0) {
    await page.screenshot({ path: test.info().outputPath('model-menu-no-agents-group.png') });
    await page.keyboard.press('Escape');
    return null;
  }
  await group.hover();
  await group.click();
  await expect(group).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(500);
  const options = await page.getByRole('option').allTextContents();
  await page.screenshot({ path: test.info().outputPath('model-menu-agents-group.png') });
  return options;
}

test.describe('an API-created agent is visible to its author', () => {
  let agent: { id: string; objectId: string; name: string };

  test.beforeAll(async () => {
    const { api } = await loginApi(AUTHOR);
    agent = await ensureAgent(api, [await cadTool(api)]);
    await api.dispose();
  });

  test('the list API returns it to its author and to another user', async () => {
    for (const email of [AUTHOR, OTHER]) {
      const { api } = await loginApi(email);
      const res = await api.get('/api/agents?limit=100&requiredPermission=1');
      expect(res.ok(), `${email}: list agents ${res.status()}`).toBeTruthy();
      const { data } = (await res.json()) as { data: Array<{ id: string; isPublic?: boolean }> };
      const row = data.find((item) => item.id === agent.id);
      expect(
        row,
        `${email}: ${AGENT_NAME} missing from GET /api/agents?requiredPermission=1`,
      ).toBeTruthy();
      expect(row?.isPublic, `${email}: ${AGENT_NAME} is not public`).toBe(true);
      await api.dispose();
    }
  });

  test('the author sees it in the model menu Agents group and in the marketplace', async ({
    browser,
  }) => {
    const alex = await open(browser, AUTHOR);
    const options = await agentsGroupOptions(alex.page);
    expect(
      options,
      'the model menu has no Agents group, so no agent created outside modelSpecs can be picked',
    ).not.toBeNull();
    expect(
      options?.some((label) => label.includes(AGENT_NAME)),
      `Agents group: ${JSON.stringify(options)}`,
    ).toBe(true);
    await alex.page.keyboard.press('Escape');

    await alex.page.goto('/agents/all');
    const card = alex.page.getByRole('heading', { name: AGENT_NAME, exact: true });
    await expect(card).toBeVisible({ timeout: 20_000 });
    await alex.page.screenshot({ path: test.info().outputPath('marketplace.png'), fullPage: true });
    expect(alex.errors, 'page errors').toEqual([]);
    await alex.api.dispose();
    await alex.page.context().close();
  });

  test('another user reaches it through the public view in the model menu Agents group', async ({
    browser,
  }) => {
    const sam = await open(browser, OTHER);
    const options = await agentsGroupOptions(sam.page);
    expect(options, 'the model menu has no Agents group for a non-author user').not.toBeNull();
    expect(
      options?.some((label) => label.includes(AGENT_NAME)),
      `sam's Agents group: ${JSON.stringify(options)}`,
    ).toBe(true);
    expect(sam.errors, 'page errors').toEqual([]);
    await sam.api.dispose();
    await sam.page.context().close();
  });
});

test('the agents created through the API show in the marketplace beside the specs', async ({
  browser,
}) => {
  const alex = await open(browser, AUTHOR);
  await alex.page.goto('/agents/all');
  await expect(alex.page.getByRole('heading', { name: AGENT_NAME, exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(alex.page.getByRole('heading', { name: SEEDED_AGENT, exact: true })).toBeVisible();
  await alex.page.screenshot({ path: test.info().outputPath('marketplace.png'), fullPage: true });

  // The spec presets are still offered in the menu beside the Agents group once the fix is in.
  await alex.page.goto('/c/new');
  await expect(alex.page.getByTestId('text-input')).toBeVisible();
  await alex.page.getByTestId('model-selector-button').first().click();
  await expect(pickerRow(alex.page, new RegExp(DEFAULT_SPEC)).first()).toBeVisible({
    timeout: 15_000,
  });
  await alex.api.dispose();
  await alex.page.context().close();
});
