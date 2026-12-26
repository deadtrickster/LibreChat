import type { AppConfig } from '@librechat/data-schemas';
import { historyItem } from '../recover';
import { readLetibotWakeTurns, wakeTurns } from '../wakes';
import type { LetibotHistoryItem } from '../recover';

const AT = 1_800_000_000_000;
const row = (
  seq: number,
  role: string,
  text: string,
  turn: string,
  extra: Partial<LetibotHistoryItem> = {},
): LetibotHistoryItem => ({ seq, role, text, ts: AT + seq * 1000, turn_id: turn, ...extra });

const RECORD = [
  row(0, 'user', 'touch scroll', 't#0'),
  row(2, 'assistant', 'Touch scroll report.', 't#0'),
  row(3, 'notice', '[restart] daemon restarted', 't#3', { of: 'restart', wake: true }),
  row(4, 'notice', '[meanwhile] 2 room messages while you worked', 't#3', { of: 'meanwhile' }),
  row(6, 'assistant', 'Standing by.', 't#3'),
  row(7, 'notice', '[monitor] beyond the ask: wrote x.js', 't#3', { of: 'monitor' }),
  row(8, 'notice', '#7305 [host] from a@b (s) to all\n> stack 8', 't#8', {
    of: 'room',
    wake: true,
  }),
  row(10, 'assistant', 'Nothing pending.', 't#8'),
];

describe('wakeTurns', () => {
  test('each wake turn is its own reply: its opening note, its rows, its last seq', () => {
    const turns = wakeTurns(RECORD, { afterSeq: 0 });
    expect(turns.map((t) => [t.turnId, t.seq, t.lastSeq])).toEqual([
      ['t#3', 3, 7],
      ['t#8', 8, 10],
    ]);
    expect(turns[0].text.startsWith('```letibot-notice\n')).toBe(true);
    expect(turns[0].text).toContain('Standing by.');
    expect(turns[0].text).toContain('beyond the ask');
    expect(turns[0].text).not.toContain('Nothing pending.');
    expect(turns[1].text).toContain('Nothing pending.');
    expect(turns[1].text).not.toContain('Standing by.');
  });

  test('only wakes after the anchor; with no seq, after the time', () => {
    expect(wakeTurns(RECORD, { afterSeq: 7 }).map((t) => t.seq)).toEqual([8]);
    expect(wakeTurns(RECORD, { afterSeq: 10 })).toEqual([]);
    expect(wakeTurns(RECORD, { since: AT + 5000 }).map((t) => t.seq)).toEqual([8]);
    expect(wakeTurns(RECORD, {})).toEqual([]);
  });

  test('a head that marks no wake has no wake turns', () => {
    const old = RECORD.map(({ wake: _wake, ...item }) => ({ ...item, turn_id: 't#0' }));
    expect(wakeTurns(old, { afterSeq: 0 })).toEqual([]);
  });

  test('historyItem keeps wake only when it is true', () => {
    expect(historyItem({ seq: 1, role: 'notice', wake: true })?.wake).toBe(true);
    expect(historyItem({ seq: 1, role: 'notice', wake: 'yes' })).not.toHaveProperty('wake');
  });
});

describe('readLetibotWakeTurns', () => {
  const appConfig = {
    endpoints: {
      custom: [{ name: 'letibot', apiKey: 'server', baseURL: 'http://head.test/v1', models: {} }],
    },
  } as unknown as AppConfig;
  const request = { appConfig, userId: 'u-1', endpoint: 'letibot', model: 'touch@box' };

  /** head-api with the record in two pages, the newest first, and the session in `state`. */
  function head(state = 'idle') {
    const fetchImpl = jest.fn((url: string) => {
      const older = { items: RECORD.slice(0, 4), before: null, total: 11 };
      const newest = { items: RECORD.slice(4), before: 6, total: 11 };
      const page = /before=/.test(url) ? older : newest;
      const body = url.endsWith('/status') ? { state } : page;
      return Promise.resolve({ status: 200, json: () => Promise.resolve(body) });
    });
    const getUserKeyValues = jest.fn().mockResolvedValue({ apiKey: 'user-token' });
    return {
      fetchImpl,
      deps: { getUserKeyValues, fetchImpl: fetchImpl as unknown as typeof fetch },
    };
  }

  test.each([
    ['a stored wake', { afterSeq: 7 }, [8], 1],
    ['the newest prompt', { prompt: { text: 'touch scroll', createdAt: AT } }, [3, 8], 2],
  ])('pages back to %s and answers the wakes after it', async (_name, anchor, seqs, pages) => {
    const { deps, fetchImpl } = head();
    const result = await readLetibotWakeTurns(deps, { ...request, ...anchor });
    expect(result.ok && result.turns.map((t) => t.seq)).toEqual(seqs);
    const reads = fetchImpl.mock.calls.filter(([url]) => String(url).includes('/history'));
    expect(reads).toHaveLength(pages);
  });

  test("the session's running turn is left out", async () => {
    const { deps } = head('running');
    const result = await readLetibotWakeTurns(deps, { ...request, afterSeq: 0 });
    expect(result.ok && result.turns.map((t) => t.seq)).toEqual([3]);
  });

  test('a chat with no anchor takes nothing', async () => {
    const { deps } = head();
    const result = await readLetibotWakeTurns(deps, request);
    expect(result).toEqual({ ok: true, turns: [] });
  });
});
