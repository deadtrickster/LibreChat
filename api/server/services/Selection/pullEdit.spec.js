/**
 * Pull and edit (S1, S2, S9, S12): the hint a held selection adds to a message, the tools a turn
 * gets, `get_selection` over the turn's snapshot, and `selection_edit` landing as the next
 * version with the selection re-anchored and changes outside it reported.
 */
jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('@librechat/api', () => ({
  ...jest.requireActual('@librechat/api'),
  fetchLetibotSelection: jest.fn(),
  putLetibotSelection: jest.fn(),
}));

const mockMessages = new Map();
jest.mock('~/models', () => ({
  getUserKeyValues: jest.fn(async () => ({ apiKey: 'key-1' })),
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

jest.mock('./letibot', () => ({
  selectionMessages: jest.fn(async () => []),
  letibotRequest: jest.fn(),
}));

const mockSelections = new Map();
jest.mock('~/server/services/Selection/index', () => {
  class SelectionError extends Error {
    constructor(message, status = 400) {
      super(message);
      this.status = status;
    }
  }
  const key = (user, convo) => `${user}:${convo}`;
  return {
    SelectionError,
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

const Collab = require('~/server/services/Collab');
const { fetchLetibotSelection, putLetibotSelection } = require('@librechat/api');
const { selectionMessages } = require('./letibot');
const { prepareSelectionTurn } = require('./turn');
const { createSelectionTools } = require('./tools');
const { restoreVersion } = require('./edit');

const USER = 'user-1';
const CONVO = 'convo-1';
const LOGIN = [
  'flowchart TD',
  '  A[Login] -->|ok| B{Check password}',
  '  B -->|yes| C[Home]',
  '  B -.->|no| R[Retry]',
].join('\n');
const HANDSHAKE = [
  'sequenceDiagram',
  '  Client->>Auth: token',
  '  Auth-->>Client: session',
  '  Client->>Auth: refresh',
].join('\n');

const diagramMessage = (messageId, source) => ({
  messageId,
  conversationId: CONVO,
  user: USER,
  text: '',
  content: [{ type: 'text', text: `Here:\n\n\`\`\`mermaid\n${source}\n\`\`\`\n` }],
  metadata: {},
});

const entry = (path, label, extra = {}) => ({
  ref: {
    type: 'mermaid',
    container: { message: 'm1', part: 0, block: 0 },
    version: 1,
    path,
    ...extra.ref,
  },
  kind: path.split('/')[0] === 'line' ? 'span' : path.split('/')[0],
  label,
  ...(extra.stale ? { stale: true } : {}),
});

const select = (entries) => mockSelections.set(`${USER}:${CONVO}`, { v: 1, rev: 1, entries });

const turnFor = async (text, extra = {}) => {
  const req = {
    user: { id: USER },
    body: { conversationId: CONVO, text, endpoint: 'agents', ...extra },
  };
  await prepareSelectionTurn(req);
  return req;
};

const tools = (req) => Object.fromEntries(createSelectionTools(req).map((one) => [one.name, one]));

beforeEach(() => {
  mockMessages.clear();
  mockSelections.clear();
  mockMessages.set('m1', diagramMessage('m1', LOGIN));
  jest.clearAllMocks();
  /* An older head-api: it keeps no selection, so the letibot turn falls back to this store. */
  fetchLetibotSelection.mockResolvedValue({
    ok: false,
    unsupported: true,
    status: 501,
    error: 'selection_unsupported',
  });
  putLetibotSelection.mockImplementation(async (_deps, _request, entries) => ({
    ok: true,
    selection: { v: 1, rev: 9, entries },
  }));
});

describe('the hint (S9)', () => {
  it('adds one line naming what is selected when the selection is held but not attached', async () => {
    select([entry('node/B', 'Check password')]);
    const req = await turnFor('make it bigger');
    expect(req.body.text).toBe(
      'make it bigger\n\n[selection: the person has 1 node in mermaid "flowchart" (flowchart) selected; call get_selection to read it if the request refers to it]',
    );
    expect(req.selectionTurn.hinted).toBe(true);
  });

  it('adds nothing when the block is attached, when nothing is selected, or on an old head-api', async () => {
    select([entry('node/B', 'Check password')]);
    const attached = await turnFor('red\n\n```selection\nselected: 1 node in x v1\n- node/B\n```');
    expect(attached.body.text).not.toContain('[selection:');
    expect(attached.selectionTurn.entries).toHaveLength(1);

    /* A letibot chat whose head-api keeps no selection: text only, so no hint pointing at it. */
    const letibot = await turnFor('red', { endpoint: 'letibot', model: 's@staging' });
    expect(letibot.body.text).toBe('red');
    expect(letibot.selectionTurn).toMatchObject({ textOnly: true });
    expect(letibot.selectionTurn.hinted).toBeUndefined();
    expect(letibot.selectionTurn.store.kind).toBe('local');

    select([]);
    const empty = await turnFor('red');
    expect(empty.body.text).toBe('red');
    /* The store row exists, so the tools stay registered and the tool list does not change. */
    expect(Object.keys(tools(empty))).toEqual(['get_selection', 'selection_edit']);
  });

  it('a letibot chat hints from the session selection, mapped by fence digest', async () => {
    fetchLetibotSelection.mockResolvedValue({
      ok: true,
      selection: { v: 1, rev: 4, entries: [entry('node/B', 'Check password')] },
    });
    const req = await turnFor('make it bigger', { endpoint: 'letibot', model: 's@staging' });
    expect(req.body.text).toBe(
      'make it bigger\n\n[selection: the person has 1 node in mermaid "flowchart" (flowchart) selected; call get_selection to read it if the request refers to it]',
    );
    expect(req.selectionTurn).toMatchObject({ hinted: true });
    expect(req.selectionTurn.store).toMatchObject({ kind: 'letibot' });
    expect(selectionMessages).toHaveBeenCalledWith(USER, CONVO);
    expect(fetchLetibotSelection).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ endpoint: 'letibot', model: 's@staging', userId: USER }),
    );
    expect(Object.keys(tools(req))).toEqual(['get_selection', 'selection_edit']);
  });

  it('a letibot chat with the block attached adds no hint', async () => {
    fetchLetibotSelection.mockResolvedValue({
      ok: true,
      selection: { v: 1, rev: 4, entries: [entry('node/B', 'Check password')] },
    });
    const req = await turnFor(
      'red\n\n```selection\nselected: 1 node in mermaid "flowchart" (flowchart) v1\n- node/B "Check password"\n```',
      { endpoint: 'letibot', model: 's@staging' },
    );
    expect(req.body.text).not.toContain('[selection:');
    expect(req.selectionTurn.hinted).toBeUndefined();
  });

  it('never offers stale entries: marked stale, or gone from the current version', async () => {
    select([entry('node/B', 'Check password', { stale: true }), entry('node/Gone', 'Gone')]);
    const req = await turnFor('make it bigger');
    expect(req.body.text).toBe('make it bigger');
    const out = await tools(req).get_selection.invoke({});
    expect(out).toBe('Nothing is selected. Ask the person which part they mean.');
  });

  it('gives a conversation that never had a selection no tools', async () => {
    const req = await turnFor('hello');
    expect(createSelectionTools(req)).toEqual([]);
  });
});

describe('get_selection', () => {
  it('returns the described block with the target the edit tool takes', async () => {
    select([entry('node/B', 'Check password'), entry('edge/L_B_R_0', 'no')]);
    const req = await turnFor('these');
    const out = await tools(req).get_selection.invoke({});
    expect(out).toContain('selected: 1 node, 1 edge in mermaid "flowchart" (flowchart) v1');
    expect(out).toContain('target: mermaid:m:m1:0:0');
    expect(out).toContain('- node/B "Check password"');
    expect(out).toContain('- edge/L_B_R_0 "no" (B -> R)');
    expect(out).toContain('2: A[Login] -->|ok| B{Check password}');
  });

  it('reads the snapshot the turn started with, not a selection changed since (S11)', async () => {
    select([entry('node/B', 'Check password')]);
    const req = await turnFor('this');
    select([entry('node/C', 'Home')]);
    expect(await tools(req).get_selection.invoke({})).toContain('node/B');
  });
});

describe('selection_edit', () => {
  it('S1: restyles the selected box as v2, keeps the selection on it and reports nothing else', async () => {
    select([entry('node/B', 'Check password')]);
    const req = await turnFor('make this red, bold font');
    const out = JSON.parse(
      await tools(req).selection_edit.invoke({
        target: 'mermaid:m:m1:0:0',
        base_version: 1,
        edits: [{ op: 'restyle', path: 'node/B', style: { fill: '#f66', 'font-weight': 'bold' } }],
      }),
    );
    expect(out).toMatchObject({ ok: true, version: 2, changed: ['node/B'], also_changed: [] });
    const [stored] = mockMessages.get('m1').metadata.mermaidVersions['0:0'].versions;
    expect(stored).toMatchObject({ by: 'model', from: 1, changed: ['node/B'] });
    expect(stored.text).toBe(`${LOGIN}\n  style B fill:#f66,font-weight:bold`);
    expect(stored.also).toBeUndefined();
    const selection = mockSelections.get(`${USER}:${CONVO}`);
    expect(selection.entries[0].ref).toMatchObject({ path: 'node/B', version: 2 });
    expect(Collab.publish).toHaveBeenCalledWith(
      CONVO,
      expect.objectContaining({ type: 'selection' }),
    );
  });

  it('S1 goes wrong: a change to another box comes back as also changed', async () => {
    select([entry('node/B', 'Check password')]);
    const req = await turnFor('make this red');
    const out = JSON.parse(
      await tools(req).selection_edit.invoke({
        base_version: 1,
        edits: [
          { op: 'restyle', path: 'node/B', style: { fill: 'red' } },
          { op: 'restyle', path: 'node/R', style: { fill: 'red' } },
        ],
      }),
    );
    expect(out.also_changed).toEqual(['Retry']);
    const [stored] = mockMessages.get('m1').metadata.mermaidVersions['0:0'].versions;
    expect(stored.also).toEqual([{ path: 'node/R', label: 'Retry' }]);
  });

  it('S2: replaces two sequence messages by four and the rest of the source is untouched', async () => {
    mockMessages.set('m1', diagramMessage('m1', HANDSHAKE));
    select([entry('edge/i0', 'token'), entry('edge/i1', 'session')]);
    const req = await turnFor('these two should go through the gateway');
    const out = JSON.parse(
      await tools(req).selection_edit.invoke({
        base_version: 1,
        edits: [
          {
            op: 'replace',
            path: 'edge/i0',
            text: 'Client->>Gateway: token\nGateway->>Auth: token',
          },
          {
            op: 'replace',
            path: 'edge/i1',
            text: 'Auth-->>Gateway: session\nGateway-->>Client: session',
          },
        ],
      }),
    );
    expect(out).toMatchObject({ ok: true, version: 2, also_changed: [] });
    const [stored] = mockMessages.get('m1').metadata.mermaidVersions['0:0'].versions;
    expect(stored.text.split('\n')).toEqual([
      'sequenceDiagram',
      '  Client->>Gateway: token',
      '  Gateway->>Auth: token',
      '  Auth-->>Gateway: session',
      '  Gateway-->>Client: session',
      '  Client->>Auth: refresh',
    ]);
  });

  it('refuses an op the type does not declare, a stale base version, and an unselected target', async () => {
    select([entry('node/B', 'Check password')]);
    const req = await turnFor('move it');
    const edit = tools(req).selection_edit;
    expect(
      JSON.parse(await edit.invoke({ base_version: 1, edits: [{ op: 'move', path: 'node/B' }] })),
    ).toEqual({
      ok: false,
      error:
        'mermaid does not support move; it supports relabel, restyle, replace, add, remove, connect',
    });
    expect(
      JSON.parse(
        await edit.invoke({
          base_version: 3,
          edits: [{ op: 'relabel', path: 'node/B', text: 'x' }],
        }),
      ).error,
    ).toContain('base_version 3 is not current');
    expect(
      JSON.parse(
        await edit.invoke({
          target: 'mermaid:m:other:0:0',
          base_version: 1,
          edits: [{ op: 'relabel', path: 'node/B', text: 'x' }],
        }),
      ).error,
    ).toContain('nothing is selected in mermaid:m:other:0:0');
    expect(mockMessages.get('m1').metadata.mermaidVersions).toBeUndefined();
  });

  it('a removed element turns stale in the selection and is never sent again', async () => {
    select([entry('node/R', 'Retry'), entry('node/B', 'Check password')]);
    const req = await turnFor('drop this');
    await tools(req).selection_edit.invoke({
      base_version: 1,
      edits: [{ op: 'remove', path: 'node/R' }],
    });
    const selection = mockSelections.get(`${USER}:${CONVO}`);
    expect(selection.entries.find((one) => one.ref.path === 'node/R').stale).toBe(true);
    const next = await turnFor('and now');
    expect(await tools(next).get_selection.invoke({})).not.toContain('node/R');
  });

  it('S13: a letibot chat edits its diagram and re-anchors the session selection', async () => {
    fetchLetibotSelection.mockResolvedValue({
      ok: true,
      selection: { v: 1, rev: 4, entries: [entry('node/B', 'Check password')] },
    });
    const req = await turnFor('make this red', { endpoint: 'letibot', model: 's@staging' });
    const out = JSON.parse(
      await tools(req).selection_edit.invoke({
        base_version: 1,
        edits: [{ op: 'restyle', path: 'node/B', style: { fill: '#f66' } }],
      }),
    );
    expect(out).toMatchObject({ ok: true, version: 2, also_changed: [] });
    const [stored] = mockMessages.get('m1').metadata.mermaidVersions['0:0'].versions;
    expect(stored).toMatchObject({ by: 'model', from: 1, changed: ['node/B'] });
    /* Re-anchored in the session's store, never this server's. */
    expect(mockSelections.get(`${USER}:${CONVO}`)).toBeUndefined();
    expect(putLetibotSelection).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ model: 's@staging', endpoint: 'letibot' }),
      [expect.objectContaining({ ref: expect.objectContaining({ path: 'node/B', version: 2 }) })],
    );
  });

  it('edits a proposal by replacing its text, as the next version', async () => {
    mockMessages.set('m2', {
      messageId: 'm2',
      conversationId: CONVO,
      user: USER,
      content: [{ type: 'text', text: '```proposal kind=commit id=p1\nFix it\n```' }],
      metadata: {},
    });
    select([
      {
        ref: {
          type: 'proposal',
          container: { message: 'm2', part: 0 },
          version: 1,
          path: 'p1/span/all',
        },
        kind: 'span',
        label: 'commit message p1 v1',
      },
    ]);
    const req = await turnFor('shorter');
    expect(await tools(req).get_selection.invoke({})).toContain('target: proposal:m:m2:0:0/p1');
    const out = JSON.parse(
      await tools(req).selection_edit.invoke({
        base_version: 1,
        edits: [{ op: 'replace', path: 'span/all', text: 'Fix the redirect' }],
      }),
    );
    expect(out).toMatchObject({ ok: true, version: 2 });
    expect(mockMessages.get('m2').metadata.proposals.p1).toEqual({
      kind: 'commit',
      versions: ['Fix the redirect'],
      current: 2,
    });
    expect(
      JSON.parse(
        await tools(req).selection_edit.invoke({
          base_version: 2,
          edits: [{ op: 'restyle', path: 'p1/span/all' }],
        }),
      ).error,
    ).toBe('proposal does not support restyle; it supports replace');
  });
});

describe('Restore and Undo (S12)', () => {
  it('copies an older version forward as the newest, so nothing is lost', async () => {
    select([entry('node/B', 'Check password')]);
    const req = await turnFor('red');
    await tools(req).selection_edit.invoke({
      base_version: 1,
      edits: [{ op: 'restyle', path: 'node/B', style: { fill: 'red' } }],
    });
    const out = await restoreVersion(USER, CONVO, { target: 'mermaid:m:m1:0:0', version: 1 });
    expect(out).toEqual({ target: 'mermaid:m:m1:0:0', version: 3, restoredFrom: 1 });
    const versions = mockMessages.get('m1').metadata.mermaidVersions['0:0'].versions;
    expect(versions).toHaveLength(2);
    expect(versions[1]).toMatchObject({ text: LOGIN, by: 'person', from: 2, restoredFrom: 1 });
    expect(versions[1].changed).toEqual(['node/B']);
    await expect(
      restoreVersion(USER, CONVO, { target: 'mermaid:m:m1:0:0', version: 3 }),
    ).rejects.toThrow('no older version 3 to restore');
  });
});
