/**
 * An ```svg fence through the same pull and edit as a diagram: get_selection names its picked
 * element with its markup, selection_edit restyles it as v2, the person's own save is v3 only on
 * top of v2, and Restore copies v1 forward.
 */
jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
const mockMessages = new Map();
jest.mock('~/models', () => ({
  getMessages: jest.fn(async (filter) => {
    const one = mockMessages.get(filter.messageId);
    return one && one.conversationId === filter.conversationId ? [one] : [];
  }),
  saveMessage: jest.fn(async (_ctx, params) => {
    const one = mockMessages.get(params.messageId);
    Object.assign(one, { metadata: params.metadata });
    return one;
  }),
}));
const mockSelections = new Map();
jest.mock('~/server/services/Selection/index', () => {
  const key = (user, convo) => `${user}:${convo}`;
  return {
    checkWrite: jest.fn((body) => body.entries),
    getSelection: jest.fn(
      async (user, convo) => mockSelections.get(key(user, convo)) ?? { v: 1, rev: 0, entries: [] },
    ),
    putSelection: jest.fn(async (user, convo, body) => {
      const prev = mockSelections.get(key(user, convo)) ?? { v: 1, rev: 0, entries: [] };
      const next = { v: 1, rev: prev.rev + 1, entries: body.entries };
      mockSelections.set(key(user, convo), next);
      return next;
    }),
  };
});
jest.mock('~/server/services/Collab', () => ({
  enabled: jest.fn(() => false),
  publish: jest.fn(),
}));

const { prepareSelectionTurn } = require('./turn');
const { createSelectionTools } = require('./tools');
const { restoreVersion, saveContentVersion } = require('./edit');

const USER = 'user-1';
const CONVO = 'convo-1';
const LOGO =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><title>Shop logo</title>' +
  '<rect id="bg" width="100" height="50" fill="#eee"/><text id="name" x="10" y="30">Alex</text></svg>';
const TARGET = 'svg:m:m1:0:0';

const ref = (path) => ({
  type: 'svg',
  container: { message: 'm1', part: 0, block: 0 },
  version: 1,
  path,
});

beforeEach(() => {
  mockMessages.clear();
  mockSelections.clear();
  mockMessages.set('m1', {
    messageId: 'm1',
    conversationId: CONVO,
    user: USER,
    text: '',
    content: [{ type: 'text', text: `A logo:\n\n\`\`\`svg\n${LOGO}\n\`\`\`\n` }],
    metadata: {},
  });
  mockSelections.set(`${USER}:${CONVO}`, {
    v: 1,
    rev: 1,
    entries: [{ ref: ref('node/bg'), kind: 'node', label: 'bg' }],
  });
});

const turn = async (text) => {
  const req = { user: { id: USER }, body: { conversationId: CONVO, text, endpoint: 'agents' } };
  await prepareSelectionTurn(req);
  return Object.fromEntries(createSelectionTools(req).map((one) => [one.name, one]));
};

test('get_selection names the picked element with its markup, under the drawing title', async () => {
  const tools = await turn('make this blue');
  const block = await tools.get_selection.invoke({});
  expect(block).toContain('svg "Shop logo"');
  expect(block).toContain('node/bg');
  expect(block).toContain('<rect id="bg" width="100" height="50" fill="#eee"/>');
});

test('selection_edit restyles the element as v2; a person save then lands only on v2', async () => {
  const tools = await turn('make this blue');
  const result = JSON.parse(
    await tools.selection_edit.invoke({
      target: TARGET,
      base_version: 1,
      edits: [{ op: 'restyle', path: 'node/bg', style: { fill: '#00f' } }],
    }),
  );
  expect(result).toMatchObject({ ok: true, from: 1, version: 2, changed: ['node/bg'] });
  const stored = mockMessages.get('m1').metadata.svgVersions['0:0'].versions;
  expect(stored[0]).toMatchObject({ by: 'model', from: 1 });
  expect(stored[0].text).toContain('fill="#00f"');

  await expect(
    saveContentVersion(USER, CONVO, { target: TARGET, base_version: 1, text: LOGO }),
  ).rejects.toThrow(`${TARGET} is at v2, not v1`);
  await expect(
    saveContentVersion(USER, CONVO, { target: TARGET, base_version: 2, text: '<html/>' }),
  ).rejects.toThrow('the edit did not apply');
  const saved = await saveContentVersion(USER, CONVO, {
    target: TARGET,
    base_version: 2,
    text: LOGO.replace('Alex', 'Sam'),
  });
  expect(saved).toEqual({ target: TARGET, version: 3 });
  expect(mockMessages.get('m1').metadata.svgVersions['0:0'].versions[1]).toMatchObject({
    by: 'person',
    from: 2,
  });

  const restored = await restoreVersion(USER, CONVO, { target: TARGET, version: 1 });
  expect(restored).toEqual({ target: TARGET, version: 4, restoredFrom: 1 });
  expect(mockMessages.get('m1').metadata.svgVersions['0:0'].versions[2].text).toBe(LOGO);
});

test('an op the drawing does not take is refused by name', async () => {
  const tools = await turn('connect them');
  const result = JSON.parse(
    await tools.selection_edit.invoke({
      target: TARGET,
      base_version: 1,
      edits: [{ op: 'connect', from: 'node/bg', to: 'label/name' }],
    }),
  );
  expect(result.ok).toBe(false);
  expect(result.error).toContain('svg does not support connect');
});
