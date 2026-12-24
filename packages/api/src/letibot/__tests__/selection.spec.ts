import fixture from './fixtures/selection-fences.json';
import type { SelectionEntry } from 'librechat-data-provider';
import {
  diagramFences,
  fenceDigest,
  fenceIndex,
  fetchLetibotSelection,
  putLetibotSelection,
  selectionToLetichat,
} from '../selection';

jest.mock('~/app/config', () => ({
  getCustomEndpointConfig: () => ({
    name: 'letibot',
    baseURL: 'http://head.test/v1',
    apiKey: 'user_provided',
  }),
}));

const MERMAID = 'graph TD\n  A[Start] --> B{ok?}';
const SHA = fenceDigest(MERMAID);

const entry = (container: unknown, path = 'node/A'): SelectionEntry =>
  ({
    ref: { type: 'mermaid', container, version: 1, path },
    kind: 'node',
    label: path,
  }) as SelectionEntry;

const messages = [
  { messageId: 'u1', text: 'draw it' },
  { messageId: 'a1', text: `Here:\n\n\`\`\`mermaid\n${MERMAID}\n\`\`\`\n` },
  {
    messageId: 'a2',
    content: [
      { type: 'think', think: 'x' },
      { type: 'text', text: `again\n\`\`\`mermaid\n${MERMAID}\n\`\`\`` },
    ],
  },
];

describe('diagram fences', () => {
  it('finds the shared test vector: closed diagram fences only, digest of the trimmed body', () => {
    const found = diagramFences(fixture.text).map(({ block, kind, sha }) => ({ block, kind, sha }));
    expect(found).toEqual(fixture.fences);
  });

  it('digests the trimmed body', () => {
    expect(fenceDigest(`\n  ${MERMAID}\n\n`)).toBe(SHA);
  });
});

describe('container mapping', () => {
  const index = fenceIndex(messages);

  it('places a digest at the newest message holding it, in the part that holds it', () => {
    expect(index.place(SHA)).toEqual({ message: 'a2', part: 1, block: 0 });
    expect(index.digest({ message: 'a1', part: 0, block: 0 })).toBe(SHA);
    expect(index.digest({ message: 'a1', part: 0, block: 1 })).toBeNull();
  });

  it('shows what this chat holds and hides what it cannot', () => {
    const { selection, hidden } = selectionToLetichat(
      {
        v: 1,
        rev: 7,
        attached: true,
        entries: [
          entry({ message: 'it-9', part: 0, block: 0, fence: SHA }),
          entry({ message: 'it-tool', part: 0, block: 0 }, 'cell/2'),
          entry({ message: 'a1', part: 0, block: 0 }, 'node/B'),
        ],
      },
      index,
    );
    expect(selection).toEqual({
      v: 1,
      rev: 7,
      entries: [
        entry({ message: 'a2', part: 1, block: 0 }),
        entry({ message: 'a1', part: 0, block: 0 }, 'node/B'),
      ],
    });
    expect(hidden).toEqual([entry({ message: 'it-tool', part: 0, block: 0 }, 'cell/2')]);
  });

  it('keeps a picture or a CAD model as written: they name themselves, not a message', () => {
    const picture = entry({ artifact: 'image:m-1' } as never, 'region/abc');
    const model = entry({ cad: 'm7f' } as never, 'body/plate/face/2');
    const { selection, hidden } = selectionToLetichat(
      { v: 1, rev: 2, entries: [picture, model] },
      index,
    );
    expect(selection.entries).toEqual([picture, model]);
    expect(hidden).toEqual([]);
  });
});

describe('head-api calls', () => {
  const request = {
    userId: 'u',
    endpoint: 'letibot',
    model: 'e2e-session@staging',
    messages,
  };
  const deps = (answers: { status: number; data: unknown }[]) => {
    const fetchImpl = jest.fn(async (_url: string, _init?: RequestInit) => {
      const next = answers.shift();
      if (!next) {
        throw new Error('no more answers');
      }
      return { status: next.status, json: async () => next.data } as Response;
    });
    return {
      fetchImpl,
      deps: {
        getUserKeyValues: async () => ({ apiKey: 'key-1' }),
        fetchImpl: fetchImpl as unknown as typeof fetch,
      },
    };
  };
  const URL = 'http://head.test/v1/sessions/e2e-session%40staging/selection';
  const tool = entry({ message: 'it-tool', part: 0, block: 0 }, 'cell/2');

  it('reads with the user key and maps containers', async () => {
    const { fetchImpl, deps: d } = deps([
      {
        status: 200,
        data: { v: 1, rev: 2, entries: [entry({ message: 'x', part: 0, block: 0, fence: SHA })] },
      },
    ]);
    const result = await fetchLetibotSelection(d, request);
    expect(result).toEqual({
      ok: true,
      selection: { v: 1, rev: 2, entries: [entry({ message: 'a2', part: 1, block: 0 })] },
    });
    expect(fetchImpl.mock.calls[0][0]).toBe(URL);
    expect((fetchImpl.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      authorization: 'Bearer key-1',
    });
  });

  it('keeps entries another head holds, writes at the read rev, and re-reads on a stale rev', async () => {
    const { fetchImpl, deps: d } = deps([
      { status: 200, data: { v: 1, rev: 3, entries: [tool] } },
      { status: 409, data: { error: 'stale_rev', v: 1, rev: 4, entries: [tool] } },
      { status: 200, data: { v: 1, rev: 4, entries: [tool] } },
      {
        status: 200,
        data: {
          v: 1,
          rev: 5,
          entries: [tool, entry({ message: 'it-1', part: 0, block: 0, fence: SHA })],
        },
      },
    ]);
    const result = await putLetibotSelection(d, request, [
      entry({ message: 'a1', part: 0, block: 0 }),
    ]);
    expect(result).toEqual({
      ok: true,
      selection: { v: 1, rev: 5, entries: [entry({ message: 'a2', part: 1, block: 0 })] },
    });
    const puts = fetchImpl.mock.calls.filter((c) => (c[1] as RequestInit).method === 'PUT');
    expect(puts).toHaveLength(2);
    expect(JSON.parse((puts[1][1] as RequestInit).body as string)).toEqual({
      rev: 4,
      entries: [tool, entry({ fence: SHA })],
    });
  });

  it('gives up after three stale revs', async () => {
    const stale = { status: 409, data: { error: 'stale_rev' } };
    const read = { status: 200, data: { v: 1, rev: 1, entries: [] } };
    const { deps: d } = deps([read, stale, read, stale, read, stale]);
    const result = await putLetibotSelection(d, request, []);
    expect(result).toMatchObject({ ok: false, status: 409, error: 'stale_rev' });
  });

  it.each([404, 501])('reads %i as a head-api that keeps no selection', async (status) => {
    const { deps: d } = deps([{ status, data: { error: 'selection_unsupported' } }]);
    expect(await fetchLetibotSelection(d, request)).toMatchObject({
      ok: false,
      unsupported: true,
      status,
    });
  });

  it('passes an unknown fence through with its digest', async () => {
    const { deps: d } = deps([
      { status: 200, data: { v: 1, rev: 1, entries: [] } },
      { status: 422, data: { error: 'unknown_fence', fence: SHA } },
    ]);
    expect(
      await putLetibotSelection(d, request, [entry({ message: 'a1', part: 0, block: 0 })]),
    ).toEqual({
      ok: false,
      status: 422,
      error: 'unknown_fence',
      fence: SHA,
    });
  });

  it('reads an unreachable head-api as unsupported', async () => {
    const { deps: d } = deps([]);
    expect(await fetchLetibotSelection(d, request)).toMatchObject({
      ok: false,
      unsupported: true,
      status: 502,
    });
  });
});
