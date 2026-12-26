/**
 * Where each signal goes and what the morning digest says, from data and a clock alone, and one
 * watcher pass against a head given as plain functions.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { LetibotAttentionItem } from '../attention';
import type { LetibotRoomMessage } from '../rooms';
import {
  DEFAULT_SIGNAL_PREFS,
  buildDigest,
  digestDue,
  inQuietHours,
  localClock,
  normalizeSignalPrefs,
  roomDecisions,
  roomSignals,
  routeSignal,
  sessionChanges,
  uniqueAttention,
} from '../signals';
import type { SignalHead, SignalNotice, SignalState } from '../signalTick';
import { EMPTY_SIGNAL_STATE, signalTick } from '../signalTick';

const FIXTURES = path.join(__dirname, 'fixtures');

/** 2026-12-24 at a given UTC hour and minute. */
const at = (hour: number, minute = 0) => Date.UTC(2026, 11, 24, hour, minute);

const item = (over: Partial<LetibotAttentionItem> = {}): LetibotAttentionItem => ({
  kind: 'board',
  id: 'board:cc@x:1',
  since_ms: at(1),
  title: 'Pick the port',
  body: 'which port?',
  answer: 'none',
  ...over,
});

const line = (over: Partial<LetibotRoomMessage> = {}): LetibotRoomMessage => ({
  seq: 1,
  ts: 1,
  author: 'a@box',
  kind: 'session',
  to: null,
  thread: null,
  text: 'hello',
  ...over,
});

describe('prefs', () => {
  it('fills what is missing or broken with the defaults', () => {
    const prefs = normalizeSignalPrefs({
      kinds: { card: 'off', done: 'loud' },
      quiet: { start: '25:00', end: '06:30' },
      digest: { on: false },
      tz: 'Not/AZone',
    });
    expect(prefs.kinds.card).toBe('off');
    expect(prefs.kinds.done).toBe(DEFAULT_SIGNAL_PREFS.kinds.done);
    expect(prefs.quiet).toEqual({ on: true, start: '22:00', end: '06:30' });
    expect(prefs.digest).toEqual({ on: false, at: '07:30' });
    expect(prefs.tz).toBe('UTC');
  });

  it('reads the clock in the reader zone', () => {
    expect(localClock(at(23, 30), 'Europe/Berlin')).toEqual({ day: '2026-12-25', minutes: 30 });
    expect(localClock(at(23, 30), 'UTC')).toEqual({ day: '2026-12-24', minutes: 23 * 60 + 30 });
  });
});

describe('routing', () => {
  const prefs = normalizeSignalPrefs({ tz: 'UTC' });

  it('quiet hours cross midnight and turn realtime into the digest, a blocker rings through', () => {
    expect(inQuietHours(prefs, at(23))).toBe(true);
    expect(inQuietHours(prefs, at(6, 59))).toBe(true);
    expect(inQuietHours(prefs, at(7))).toBe(false);
    expect(routeSignal(prefs, 'mention', at(3))).toBe('digest');
    expect(routeSignal(prefs, 'mention', at(3), { blocker: true })).toBe('push');
    expect(routeSignal(prefs, 'mention', at(12))).toBe('push');
  });

  it('a digest kind waits and an off kind is dropped, whatever the hour', () => {
    expect(routeSignal(prefs, 'done', at(12))).toBe('digest');
    const off = normalizeSignalPrefs({ kinds: { card: 'off' } });
    expect(routeSignal(off, 'card', at(12))).toBe('drop');
    const noQuiet = normalizeSignalPrefs({ quiet: { on: false } });
    expect(routeSignal(noQuiet, 'card', at(3))).toBe('push');
  });

  it('the digest is due once a day, at or after its time', () => {
    expect(digestDue(prefs, at(7, 29), null)).toBe(false);
    expect(digestDue(prefs, at(7, 30), null)).toBe(true);
    expect(digestDue(prefs, at(9), '2026-12-24')).toBe(false);
    expect(digestDue(normalizeSignalPrefs({ digest: { on: false } }), at(9), null)).toBe(false);
  });
});

describe('what the head said', () => {
  it('a working session that goes idle finished, one that stops failed', () => {
    const changes = sessionChanges({ a: 'running', b: 'asking', c: 'idle' }, [
      { id: 'a', title: 'fix', state: 'idle' },
      { id: 'b', model_id: 'b@box', state: 'stopped' },
      { id: 'c', state: 'stopped' },
    ]);
    expect(changes).toEqual([
      { kind: 'done', id: 'a', name: 'fix' },
      { kind: 'failed', id: 'b', name: 'b@box' },
    ]);
  });

  it('a line to or naming the operator is a mention, a harness one a reminder, a blocker the list one', () => {
    const lines = [
      line({ seq: 1, to: 'operator', text: 'need you' }),
      line({ seq: 2, text: 'cc @operator please', say: 'blocker' }),
      line({ seq: 3, text: 'email@operator.com is not a mention' }),
      line({ seq: 4, author: 'operator', to: 'operator', text: 'mine' }),
      line({ seq: 5, kind: 'harness', to: 'operator', text: 'timer up' }),
      line({ seq: 6, say: 'decision', text: 'ship it' }),
    ];
    expect(roomSignals('host', lines).map((s) => [s.seq, s.kind])).toEqual([
      [1, 'mention'],
      [5, 'reminder'],
    ]);
    expect(roomDecisions('host', lines).map((d) => d.text)).toEqual(['ship it']);
  });
});

describe('the digest', () => {
  it('says what waits, failed, finished and was decided, from data alone', () => {
    const digest = buildDigest({
      sinceMs: 0,
      nowMs: at(7, 30),
      waiting: [item({ since_ms: at(1, 30) })],
      entries: [
        { kind: 'done', title: 'fix finished', body: '', at: 1 },
        { kind: 'failed', title: 'gate stopped', body: 'stopped while working', at: 2 },
        { kind: 'mention', title: 'a in host', body: 'look', at: 3 },
      ],
      decisions: [{ room: 'host', seq: 4, author: 'a@box', text: 'ship it', ts: 1 }],
    });
    expect(digest.title).toBe('Morning digest: 1 waiting, 1 failed, 1 finished, 1 decided');
    expect(digest.text).toContain('**Waiting on you (1)**\n- which port? (6h)');
    expect(digest.text).toContain('- gate stopped - stopped while working');
    expect(digest.text).toContain('- a@box in host: ship it');
    expect(digest.text).toContain('**Also (1)**');
    expect(digest.counts).toEqual({ waiting: 1, done: 1, failed: 1, decisions: 1, other: 1 });
  });

  it('matches the golden: one item per question, repeats counted, DMs as a count', () => {
    const input = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'digest-wall.json'), 'utf8'));
    const digest = buildDigest(input);
    const golden = path.join(FIXTURES, 'digest-wall.golden.json');
    if (process.env.UPDATE_GOLDEN === '1') {
      fs.writeFileSync(golden, `${JSON.stringify(digest, null, 1)}\n`);
    }
    expect(digest).toEqual(JSON.parse(fs.readFileSync(golden, 'utf8')));
    const questions = digest.waiting.map((w) => w.question);
    expect(new Set(questions).size).toBe(questions.length);
    expect(digest.text).not.toContain('Board question from');
    expect(digest.text).not.toContain('a long direct message');
  });

  it('keeps the card of a question its board row also lists, wherever the card comes', () => {
    const board = item({ id: 'board:s:1', seat_id: 's', title: 'Long row — detail', body: 'q?' });
    const card = item({
      kind: 'card',
      id: 'card:seat-ask:s:1',
      body: 'q?',
      card: { seat_id: 's', board_row: 'Long row' },
    });
    expect(uniqueAttention([board, card]).map((i) => i.id)).toEqual(['card:seat-ask:s:1']);
    expect(uniqueAttention([card, board]).map((i) => i.id)).toEqual(['card:seat-ask:s:1']);
    const other = item({ id: 'board:t:1', seat_id: 't', body: 'q?' });
    expect(uniqueAttention([board, other])).toHaveLength(2);
  });

  it('says so when nothing happened', () => {
    const digest = buildDigest({ sinceMs: 0, nowMs: 1, waiting: [], entries: [], decisions: [] });
    expect(digest.title).toBe('Morning digest: all quiet');
  });
});

describe('one watcher pass', () => {
  function headOf(
    over: Partial<{
      items: LetibotAttentionItem[];
      sessions: unknown;
      lines: Record<string, LetibotRoomMessage[]>;
      rooms: Array<{ room: string; last_seq: number }>;
    }> = {},
  ): SignalHead {
    return {
      attention: async () => ({
        ok: true,
        items: over.items ?? [],
        errors: [],
        box: 'b',
        asOfMs: 0,
      }),
      sessions: async () => (over.sessions as never) ?? [],
      rooms: async () => over.rooms ?? [],
      read: async (room, since) => (over.lines?.[room] ?? []).filter((m) => m.seq > since),
    };
  }

  it('the first pass learns where things stand and announces nothing', async () => {
    const push = jest.fn();
    const result = await signalTick({
      state: EMPTY_SIGNAL_STATE,
      prefs: normalizeSignalPrefs({}),
      nowMs: at(12),
      head: headOf({
        items: [item()],
        sessions: [{ id: 's', state: 'running' }],
        rooms: [{ room: 'host', last_seq: 4 }],
      }),
      push,
    });
    expect(push).not.toHaveBeenCalled();
    expect(result.state).toMatchObject({
      primed: true,
      seen: ['board:cc@x:1'],
      sessions: { s: 'running' },
      rooms: { host: 4, dm: 0 },
      lastDigestDay: '2026-12-24',
    });
    expect(result.digest).toBeNull();
  });

  it('pushes what is new and realtime, keeps the rest, and writes the digest when due', async () => {
    const pushed: SignalNotice[] = [];
    const state: SignalState = {
      ...EMPTY_SIGNAL_STATE,
      primed: true,
      seen: ['board:cc@x:1'],
      sessions: { s: 'running' },
      rooms: { host: 4, dm: 0 },
      lastDigestDay: '2026-12-24',
    };
    const card = item({
      kind: 'card',
      id: 'card:q-7',
      title: 'Permission',
      from: 'fix',
      card: { req_id: 'q-7' },
    });
    const first = await signalTick({
      state,
      prefs: normalizeSignalPrefs({}),
      nowMs: at(12),
      head: headOf({
        items: [item(), card],
        sessions: [{ id: 's', title: 'fix', state: 'idle' }],
        rooms: [{ room: 'host', last_seq: 6 }],
        lines: {
          host: [
            line({ seq: 5, to: 'operator', text: 'look' }),
            line({ seq: 6, say: 'decision', text: 'ship it' }),
          ],
        },
      }),
      push: async (n) => {
        pushed.push(n);
      },
    });
    expect(pushed.map((n) => [n.kind, n.tag])).toEqual([
      ['card', 'card:q-7'],
      ['mention', 'room:host:5'],
    ]);
    expect(first.state.queue.map((e) => e.kind)).toEqual(['done']);
    expect(first.state.decisions.map((d) => d.text)).toEqual(['ship it']);
    expect(first.state.rooms.host).toBe(6);
    expect(first.digest).toBeNull();

    const morning = await signalTick({
      state: first.state,
      prefs: normalizeSignalPrefs({}),
      nowMs: Date.UTC(2026, 11, 25, 7, 31),
      head: headOf({ items: [card] }),
      push: async () => undefined,
    });
    expect(morning.digest?.counts).toMatchObject({ waiting: 1, done: 1, decisions: 1 });
    expect(morning.state.queue).toEqual([]);
    expect(morning.state.decisions).toEqual([]);
    expect(morning.state.lastDigestDay).toBe('2026-12-25');
  });

  it('a blocker on the list rings through quiet hours, a board question waits for the digest', async () => {
    const pushed: SignalNotice[] = [];
    const result = await signalTick({
      state: { ...EMPTY_SIGNAL_STATE, primed: true, lastDigestDay: '2026-12-24' },
      prefs: normalizeSignalPrefs({}),
      nowMs: at(3),
      head: headOf({
        items: [
          item(),
          item({ kind: 'blocker', id: 'blocker:host:5', title: 'a is blocked', answer: 'room' }),
        ],
      }),
      push: async (n) => {
        pushed.push(n);
      },
    });
    expect(pushed.map((n) => [n.kind, n.tag])).toEqual([['mention', 'attention:blocker:host:5']]);
    expect(result.state.queue.map((e) => e.kind)).toEqual(['ask']);
  });

  it('a head that does not answer keeps what the pass knew', async () => {
    const state: SignalState = { ...EMPTY_SIGNAL_STATE, primed: true, sessions: { s: 'running' } };
    const result = await signalTick({
      state,
      prefs: normalizeSignalPrefs({}),
      nowMs: at(12),
      head: {
        attention: async () => ({ ok: false, status: 502, code: 'head_unreachable', message: '' }),
        sessions: async () => null,
        rooms: async () => null,
        read: async () => null,
      },
      push: async () => undefined,
    });
    expect(result.state.sessions).toEqual({ s: 'running' });
  });
});
