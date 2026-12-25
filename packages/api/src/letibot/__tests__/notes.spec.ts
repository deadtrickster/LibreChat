import { noteFences, proseNotes, roomMessages } from '../notes';
import { normaliseLetibotMessage } from '../read';
import { turnReplyText } from '../recover';
import type { LetibotHistoryItem } from '../recover';

const contracts = (text: string) =>
  text
    .split('\n\n')
    .filter((block) => block.startsWith('```letibot-notice\n'))
    .map((block) => JSON.parse(block.split('\n')[1]));

const ROOM_TEXT =
  '#7471 [host] from letibot@box1 (external) to all, evidence 535414944, announce\n' +
  '> stack 10 deployed fleet-wide.\n> Seats: reconnect /mcp.';
const MONITOR = '[monitor] beyond the ask: wrote /home/alex/.cache/spill/scroll-check.js';

describe('noteFences: a stack-11 notice item', () => {
  test('one room message is one line labelled by its room and sender', () => {
    const fences = noteFences(ROOM_TEXT, {
      of: 'room',
      messages: [
        { room: 'host', from: 'letibot@box1', seq: 7471, text: 'stack 10 deployed fleet-wide.' },
      ],
    });
    expect(fences.map((f) => JSON.parse(f.split('\n')[1]))).toEqual([
      {
        version: 1,
        level: 'info',
        code: 'room',
        text: 'stack 10 deployed fleet-wide.',
        model: '',
        since_ms: 0,
        label: '#host · letibot@box1',
      },
    ]);
  });

  test("a held digest is a line per message, and the room's own digest names no sender", () => {
    const fences = noteFences('[meanwhile] 2 room messages while you were idle:', {
      of: 'meanwhile',
      messages: [
        { room: 'project/abc', from: 'sam@box2', seq: 42, text: 'first' },
        { room: 'dm', from: null, seq: 43, text: 'second' },
      ],
    });
    const parsed = fences.map((f) => JSON.parse(f.split('\n')[1]));
    expect(parsed.map((c) => [c.code, c.label, c.text])).toEqual([
      ['room', '#project/abc · sam@box2', 'first'],
      ['room', '#dm', 'second'],
    ]);
  });

  test('a monitor note loses the tag its chip says; another tag is its label', () => {
    const [monitor] = noteFences(MONITOR, { of: 'monitor' });
    expect(JSON.parse(monitor.split('\n')[1])).toMatchObject({
      code: 'monitor',
      text: 'beyond the ask: wrote /home/alex/.cache/spill/scroll-check.js',
    });
    expect(JSON.parse(monitor.split('\n')[1]).label).toBeUndefined();
    const [restart] = noteFences('[restart] The daemon restarted (down 3s).', { of: 'restart' });
    expect(JSON.parse(restart.split('\n')[1])).toMatchObject({
      code: 'daemon',
      label: 'restart',
      text: 'The daemon restarted (down 3s).',
    });
  });

  test('without `of` (an older head-api) the row is the generic note it always was', () => {
    const [note] = noteFences(ROOM_TEXT);
    const contract = JSON.parse(note.split('\n')[1]);
    expect(contract.code).toBe('transcript_note');
    expect(contract.text).toBe(ROOM_TEXT);
    expect(contract.label).toBeUndefined();
  });

  test('messages with a wrong shape are dropped, not trusted', () => {
    expect(
      roomMessages([{ room: 'host', from: 3, seq: 'x', text: 'ok' }, { text: 'no room' }]),
    ).toEqual([{ room: 'host', from: null, seq: 0, text: 'ok' }]);
    expect(roomMessages('nope')).toBeUndefined();
  });

  test("a recovered turn's notice rows read their facts from the history item", () => {
    const items: LetibotHistoryItem[] = [
      { seq: 1, role: 'user', text: 'go', ts: 1, turn_id: 't#1' },
      {
        seq: 2,
        role: 'notice',
        text: ROOM_TEXT,
        ts: 2,
        turn_id: 't#1',
        of: 'room',
        messages: [{ room: 'host', from: 'letibot@box1', seq: 7471, text: 'deployed' }],
      },
      { seq: 3, role: 'assistant', text: 'Nothing pending.', ts: 3, turn_id: 't#1' },
    ];
    const text = turnReplyText(items, 't#1', 1);
    expect(contracts(text).map((c) => c.label)).toEqual(['#host · letibot@box1']);
    expect(text.endsWith('Nothing pending.')).toBe(true);
  });
});

describe('proseNotes: a reply stored before the notes were fences', () => {
  test('a room delivery and a monitor note become notes, the answer stays prose', () => {
    const stored = [
      'Nothing pending on my side.',
      MONITOR,
      '[meanwhile] 1 room message while you were idle:',
      ROOM_TEXT,
      'Standing by.',
    ].join('\n\n');
    const lifted = proseNotes(stored) ?? '';
    const blocks = lifted.split('\n\n');
    expect(blocks[0]).toBe('Nothing pending on my side.');
    expect(blocks[blocks.length - 1]).toBe('Standing by.');
    expect(lifted).not.toContain('[meanwhile]');
    expect(contracts(lifted).map((c) => [c.code, c.label ?? null, c.text])).toEqual([
      ['monitor', null, 'beyond the ask: wrote /home/alex/.cache/spill/scroll-check.js'],
      ['room', '#host · letibot@box1', 'stack 10 deployed fleet-wide.\nSeats: reconnect /mcp.'],
    ]);
  });

  test("a model's own words are never touched", () => {
    expect(proseNotes('Room #7 [host] said hi.\n\nA list:\n- [monitor] is a tag')).toBeNull();
    expect(proseNotes('#12 [host] from sam@box2 (session) to all\nnot quoted')).toBeNull();
  });

  test('the read path lifts a letibot reply only', () => {
    const reply = { messageId: 'm-1', endpoint: 'letibot', text: `Done.\n\n${ROOM_TEXT}` };
    const read = normaliseLetibotMessage(reply, { backend: 'letibot', fences: 'tools' });
    expect(JSON.stringify(read)).toContain('letibot-notice');
    for (const other of [
      { ...reply, endpoint: 'openAI' },
      { ...reply, isCreatedByUser: true },
    ]) {
      expect(normaliseLetibotMessage(other, { backend: 'letibot', fences: 'tools' })).toBe(other);
    }
  });
});

describe('daemon lines', () => {
  test('a stored [restart] paragraph becomes a daemon note tagged restart', () => {
    const lifted =
      proseNotes(
        '[restart] The daemon restarted (down 1s). Nothing was running.\n\nNothing pending.',
      ) ?? '';
    expect(lifted).toContain('"code":"daemon"');
    expect(lifted).toContain('"label":"restart"');
    expect(lifted).toContain('The daemon restarted (down 1s).');
    expect(lifted).not.toContain('[restart]');
    expect(lifted.endsWith('Nothing pending.')).toBe(true);
  });

  test('an unknown bracket word stays prose', () => {
    expect(proseNotes('[x] done\n\nmore')).toBeNull();
  });

  test('a head-api notice row of a daemon kind is a daemon note', () => {
    const [fence] = noteFences('[restart] back after 2s', { of: 'restart' });
    expect(fence).toContain('"code":"daemon"');
    expect(fence).toContain('"label":"restart"');
  });
});
