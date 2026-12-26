/**
 * `selection_edit` on a picture region (S4, S5): one replace goes to the image type's apply as
 * the person, the selection moves onto the new version marked edited, and an unreachable editor
 * or a foreign op comes back as the tool's error.
 */
jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('~/models', () => ({ getMessages: jest.fn(async () => []), saveMessage: jest.fn() }));

const mockSelections = new Map();
jest.mock('~/server/services/Selection/index', () => ({
  checkWrite: jest.fn((body) => body.entries),
  getSelection: jest.fn(async (user, convo) => mockSelections.get(`${user}:${convo}`)),
  putSelection: jest.fn(async (user, convo, body) => {
    const prev = mockSelections.get(`${user}:${convo}`);
    const next = { v: 1, rev: prev.rev + 1, entries: body.entries };
    mockSelections.set(`${user}:${convo}`, next);
    return next;
  }),
}));

jest.mock('~/server/services/Collab', () => ({
  enabled: jest.fn(() => false),
  publish: jest.fn(),
}));

jest.mock('~/server/services/Selection/image', () => {
  class ImageSelectionError extends Error {
    constructor(message, status = 400) {
      super(message);
      this.status = status;
    }
  }
  class ImageEditorError extends Error {
    constructor(message) {
      super(message);
      this.status = 502;
    }
  }
  return {
    ImageSelectionError,
    ImageEditorError,
    applyReplace: jest.fn(),
    createImageEditor: jest.fn((options) => ({ options })),
  };
});

const Collab = require('~/server/services/Collab');
const Image = require('~/server/services/Selection/image');
const { applySelectionEdit } = require('./edit');

const USER = 'user-1';
const CONVO = 'convo-1';
const SHA = 'a'.repeat(64);
const ref = {
  type: 'image',
  container: { artifact: 'image:file-street' },
  version: 1,
  path: `region/${SHA}`,
};
const KEY = 'image:a:image:file-street';

function turn() {
  mockSelections.set(`${USER}:${CONVO}`, {
    v: 1,
    rev: 3,
    entries: [{ ref, kind: 'region', label: 'region 8%' }],
  });
  return {
    userId: USER,
    user: { id: USER, role: 'USER' },
    conversationId: CONVO,
    entries: [{ ref, kind: 'region', label: 'region 8%' }],
  };
}

const replace = (text = 'replace with a bicycle') => ({
  base_version: 1,
  edits: [{ op: 'replace', path: ref.path, text }],
});

beforeEach(() => jest.clearAllMocks());

test('a replace goes to the image apply as the person and lands as the next version', async () => {
  Image.applyReplace.mockResolvedValue({
    key: 'image:file-street',
    version: { version: 2 },
    changed: [ref.path],
  });
  const t = turn();
  const result = await applySelectionEdit(t, replace());
  expect(Image.applyReplace).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: USER,
      conversationId: CONVO,
      ref,
      base_version: 1,
      instruction: 'replace with a bicycle',
    }),
  );
  expect(Image.createImageEditor).toHaveBeenCalledWith({ user: { id: USER, role: 'USER' } });
  expect(result).toEqual({
    ok: true,
    target: KEY,
    type: 'image',
    picture: 'image:file-street',
    from: 1,
    version: 2,
    note: 'v2 is shown to the person under this reply, beside v1',
    changed: [ref.path],
    also_changed: [],
    selection: [ref.path],
  });
  const stored = mockSelections.get(`${USER}:${CONVO}`).entries[0];
  expect(stored).toMatchObject({ ref: { ...ref, version: 2 }, edited: true });
  expect(t.entries[0].ref.version).toBe(2);
  expect(Collab.publish.mock.calls.map(([, event]) => event.type)).toEqual([
    'image_version',
    'selection',
  ]);
});

test('an op a picture does not take, a second edit, or no text is refused by name', async () => {
  await expect(
    applySelectionEdit(turn(), {
      base_version: 1,
      edits: [{ op: 'relabel', path: ref.path, text: 'x' }],
    }),
  ).rejects.toThrow('image does not support relabel; it supports replace');
  await expect(
    applySelectionEdit(turn(), {
      base_version: 1,
      edits: [replace().edits[0], replace().edits[0]],
    }),
  ).rejects.toThrow('a picture takes one replace per call');
  await expect(
    applySelectionEdit(turn(), { base_version: 1, edits: [{ op: 'replace', path: ref.path }] }),
  ).rejects.toThrow('replace on a picture needs text');
  await expect(
    applySelectionEdit(turn(), {
      base_version: 1,
      edits: [{ op: 'replace', path: `region/${'b'.repeat(64)}`, text: 'x' }],
    }),
  ).rejects.toThrow('is not selected');
  expect(Image.applyReplace).not.toHaveBeenCalled();
});

test("an unreachable editor is the tool's error, and the selection stays as it was", async () => {
  Image.applyReplace.mockRejectedValue(
    new Image.ImageEditorError('the image editor is unreachable'),
  );
  await expect(applySelectionEdit(turn(), replace())).rejects.toMatchObject({
    message: 'the image editor is unreachable',
    status: 502,
  });
  expect(mockSelections.get(`${USER}:${CONVO}`).rev).toBe(3);
});

test('propose, or a chat that asks first, offers the edit and leaves the picture and selection', async () => {
  Image.applyReplace.mockResolvedValue({
    key: 'image:file-street',
    proposal: { id: 'p1', base_version: 1, state: 'proposed' },
    changed: [ref.path],
  });
  const result = await applySelectionEdit(turn(), { ...replace(), propose: true });
  expect(Image.applyReplace).toHaveBeenLastCalledWith(expect.objectContaining({ propose: true }));
  expect(result).toEqual({
    ok: true,
    target: KEY,
    type: 'image',
    picture: 'image:file-street',
    from: 1,
    proposal: 'p1',
    state: 'proposed',
    note: 'offered to the person as proposal p1, shown under this reply; the picture stays at v1 until they accept it',
  });
  expect(mockSelections.get(`${USER}:${CONVO}`).entries[0].ref.version).toBe(1);

  const asking = { ...turn(), askEdits: true };
  await applySelectionEdit(asking, replace());
  expect(Image.applyReplace).toHaveBeenLastCalledWith(expect.objectContaining({ propose: true }));
  Image.applyReplace.mockResolvedValue({
    key: 'image:file-street',
    version: { version: 2 },
    changed: [ref.path],
  });
  await applySelectionEdit(turn(), replace());
  expect(Image.applyReplace).toHaveBeenLastCalledWith(expect.objectContaining({ propose: false }));
});
