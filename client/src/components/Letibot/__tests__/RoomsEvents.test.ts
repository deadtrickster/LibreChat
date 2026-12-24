import type { LetibotRoomMessage } from '~/data-provider/Letibot/rooms';
import { roomEventOf } from '~/hooks/Letibot/useLetibotRoomEvents';
import { planRoomEvents, withMark, withPushedLines } from '../Rooms/events';

function line(seq: number, over: Partial<LetibotRoomMessage> = {}): LetibotRoomMessage {
  return {
    seq,
    ts: 1,
    room: 'host',
    say: 'post',
    author: 'a@b',
    kind: 'session',
    to: null,
    thread: null,
    text: `line ${seq}`,
    ...over,
  };
}

const msg = (data: unknown) => roomEventOf('message', JSON.stringify(data));

describe('planRoomEvents', () => {
  test('rows that name their room are filed, marks are applied', () => {
    const plan = planRoomEvents([
      msg(line(3)),
      roomEventOf('mark', JSON.stringify({ room: 'host', seq: 2, pinned: null, reactions: [] })),
    ]);
    expect(plan.refetch).toBe(false);
    expect(plan.lines.map((l) => l.seq)).toEqual([3]);
    expect(plan.marks).toEqual([{ room: 'host', seq: 2, pinned: null, reactions: [] }]);
  });

  test("an older head's row with no room, a frame that does not parse, or no events reads everything again", () => {
    const { room: _room, ...noRoom } = line(3);
    expect(planRoomEvents([msg(line(2)), msg(noRoom)]).refetch).toBe(true);
    expect(planRoomEvents([roomEventOf('message', '{not json')]).refetch).toBe(true);
    expect(planRoomEvents([]).refetch).toBe(true);
    expect(planRoomEvents(undefined).refetch).toBe(true);
  });
});

describe('withPushedLines', () => {
  const window = { messages: [line(1), line(2)], last_seq: 2 };

  test('a new line goes in seq order and raises last_seq; a line already held is kept', () => {
    const next = withPushedLines(window, null, 50, [line(4), line(2, { text: 'again' }), line(3)]);
    expect(next.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(next.messages[1].text).toBe('line 2');
    expect(next.last_seq).toBe(4);
  });

  test('the window keeps its newest lines, and nothing new is the same object', () => {
    expect(withPushedLines(window, null, 2, [line(3)]).messages.map((m) => m.seq)).toEqual([2, 3]);
    expect(withPushedLines(window, null, 50, [line(1)])).toBe(window);
  });

  test('a thread window takes only its root and its replies', () => {
    const thread = { messages: [line(1)], last_seq: 1 };
    const next = withPushedLines(thread, 1, 50, [
      line(5, { thread: 1 }),
      line(6),
      line(7, { thread: 2 }),
    ]);
    expect(next.messages.map((m) => m.seq)).toEqual([1, 5]);
  });
});

describe('withMark', () => {
  test("replaces the line's pin and reactions, and leaves other windows alone", () => {
    const window = {
      messages: [line(1, { pinned: { by: 'operator', ms: 1 } }), line(2)],
      last_seq: 2,
    };
    const reactions = [{ emoji: '+1', count: 1, by: ['operator'], mine: true }];
    const next = withMark(window, { room: 'host', seq: 1, pinned: null, reactions });
    expect(next.messages[0].pinned).toBeUndefined();
    expect(next.messages[0].reactions).toEqual(reactions);
    expect(withMark(window, { room: 'host', seq: 9, pinned: null, reactions })).toBe(window);
  });
});
