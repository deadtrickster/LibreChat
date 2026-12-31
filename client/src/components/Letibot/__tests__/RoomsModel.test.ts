import type { LetibotRoom, LetibotRoomMessage, LetibotSeat } from '~/data-provider/Letibot/rooms';
import {
  arrangeRooms,
  atEnd,
  baselineMarks,
  dmPeer,
  dmThreads,
  gatekeeperProject,
  infraKind,
  firstUnreadSeq,
  loadMarks,
  markRead,
  marksQuery,
  samePeer,
  seatBox,
  seatGroups,
  seatSections,
  unreadBadge,
} from '../Rooms/model';

const NOW = 2_000_000_000;

function room(over: Partial<LetibotRoom>): LetibotRoom {
  return { room: 'host', members: 1, last_seq: 1, unread: 0, ...over };
}

function line(over: Partial<LetibotRoomMessage>): LetibotRoomMessage {
  return {
    seq: 1,
    ts: NOW,
    author: 'a@b',
    kind: 'session',
    to: null,
    thread: null,
    text: '',
    ...over,
  };
}

function seat(over: Partial<LetibotSeat>): LetibotSeat {
  return {
    name: 'x@box1',
    id: 'box1/s-x',
    seat_id: 'box1/s-x',
    kind: 'session',
    connected: true,
    project: '',
    label: '',
    doing: '',
    box: 'box1',
    ...over,
  };
}

beforeEach(() => localStorage.clear());

test('a badge is empty at zero, the count up to 99, and 99+ past it', () => {
  expect(unreadBadge(0)).toBe('');
  expect(unreadBadge(-3)).toBe('');
  expect(unreadBadge(7)).toBe('7');
  expect(unreadBadge(99)).toBe('99');
  expect(unreadBadge(100)).toBe('99+');
  expect(unreadBadge(500)).toBe('99+');
});

test('rooms sort by their newest line and the empty, archived or week-old ones are quiet', () => {
  const { active, quiet, newHead } = arrangeRooms(
    [
      room({ room: 'host', last_ts: NOW - 100, last_seq: 50 }),
      room({ room: 'project/a', last_ts: NOW - 10, last_seq: 40 }),
      room({ room: 'project/b', last_ts: NOW - 8 * 86400, last_seq: 30 }),
      room({ room: 'project/c', last_ts: NOW - 8 * 86400, last_seq: 31, unread_since_read: 2 }),
      room({ room: 'project/d', last_ts: NOW - 5, last_seq: 60, archived_ms: 1 }),
      room({ room: 'project/e', last_ts: 0, last_seq: 0 }),
      room({ room: 'dm', last_ts: NOW, last_seq: 99 }),
    ],
    NOW,
  );
  expect(newHead).toBe(true);
  expect(active.map((r) => r.room)).toEqual(['project/a', 'host', 'project/c']);
  expect(quiet.map((r) => r.room)).toEqual(['project/d', 'project/b', 'project/e']);
});

test('an older head without times keeps every room with lines in use', () => {
  const { active, quiet, newHead } = arrangeRooms(
    [room({ room: 'host', last_seq: 5 }), room({ room: 'project/x', last_seq: 0 })],
    NOW,
  );
  expect(newHead).toBe(false);
  expect(active.map((r) => r.room)).toEqual(['host']);
  expect(quiet.map((r) => r.room)).toEqual(['project/x']);
});

test('a peer is one seat whether or not a line spelled its box', () => {
  expect(samePeer('letibot@box1', 'letibot@box1')).toBe(true);
  expect(samePeer('letibot', 'letibot@box1')).toBe(true);
  expect(samePeer('letibot@box2', 'letibot@box1')).toBe(false);
  expect(samePeer('dead@box1', 'letibot@box1')).toBe(false);
  expect(dmPeer(line({ author: 'operator', to: 'a@b' }), 'operator')).toBe('a@b');
  expect(dmPeer(line({ author: 'c@d', to: 'operator' }), 'operator')).toBe('c@d');
});

test('dm threads group both directions and keep the boxed spelling a reply needs', () => {
  const threads = dmThreads(
    [
      line({ seq: 1, author: 'letibot', to: 'operator', text: 'hi' }),
      line({ seq: 2, author: 'operator', to: 'letibot@box1', text: 'yo' }),
      line({ seq: 3, author: 'letibot@box1', to: 'operator', text: 'up' }),
    ],
    'operator',
    { 'dm:letibot@box1': 2 },
  );
  expect(threads).toHaveLength(1);
  expect(threads[0].peer).toBe('letibot@box1');
  expect(threads[0].last.text).toBe('up');
  expect(threads[0].unread).toBe(1);
});

test('the head box comes first and open, other boxes after it, the operator is no seat', () => {
  const groups = seatGroups(
    [
      seat({ name: 's-z@box1', id: 'box1/s-z' }),
      seat({ name: 'letibot@box1', id: 'box1/cc-1', kind: 'external' }),
      seat({ name: 'cc@box0', id: 'box0/cc-9', kind: 'external', box: 'box0' }),
      seat({ name: 'operator', id: 'operator', kind: 'operator', box: 'box1' }),
    ],
    'operator',
  );
  expect(groups.map((g) => [g.box, g.home, g.entries.map((e) => e.seat.name)])).toEqual([
    ['box1', true, ['letibot@box1', 's-z@box1']],
    ['box0', false, ['cc@box0']],
  ]);
});

test('people are operator seats, plumbing folds away, and agents keep their boxes', () => {
  const sections = seatSections(
    [
      seat({ name: 'operator', id: 'operator', kind: 'operator', box: 'box1' }),
      seat({ name: 'sam', id: 'sam', kind: 'operator', box: '' }),
      seat({ name: 'cc@box1', id: 'cc@box1', seat_id: 'box1/cc-7', kind: 'external' }),
      seat({ name: 'fix-a@box1', id: 's-1', seat_id: 'box1/s-1', label: 'fix-a' }),
      seat({ name: '…c0de@box1', id: 's-room-box1-c0de', seat_id: 'box1/s-room-box1-c0de' }),
      seat({
        name: 's-room-box2-9f@box2',
        id: 'box2/s-room-box2-9f',
        seat_id: 'box2/s-room-box2-9f',
        kind: 'external',
        box: 'box2',
      }),
      seat({ name: '4242-project-ab12-digest@box1', id: 's-2', label: '4242-project-ab12-digest' }),
      seat({
        name: '…8811@box1',
        id: 's-3',
        seat_id: 'box1/s-3',
        label: '4242-project-ab12-digest',
      }),
      seat({ name: 'agent@box3', id: 's-4', seat_id: '', box: '' }),
      seat({ name: 'nobody', id: 's-5', seat_id: '', box: '' }),
    ],
    'operator',
  );
  expect(sections.people.map((s) => s.name)).toEqual(['sam']);
  expect(sections.infra.map((s) => s.name)).toEqual([
    '…c0de@box1',
    's-room-box2-9f@box2',
    ...['4242-project-ab12-digest@box1', '…8811@box1'].sort((a, b) => a.localeCompare(b)),
  ]);
  expect(sections.agents.map((g) => [g.box, g.home, g.entries.map((e) => e.seat.name)])).toEqual([
    ['box1', true, ['cc@box1', 'fix-a@box1']],
    ['box3', false, ['agent@box3']],
    ['', false, ['nobody']],
  ]);
});

test('a seat the head calls its own machinery is plumbing even when its id spells nothing', () => {
  const row = seat({ name: 'helper@box1', id: 'box1/s-work-7', infra: true });
  const sections = seatSections([row], 'operator');
  expect(sections.infra.map((s) => s.name)).toEqual(['helper@box1']);
  expect(sections.agents).toEqual([]);
});

test('asking for everything is the roster: the machinery takes its box and folds no more', () => {
  const helper = seat({ name: 'helper@box1', id: 'box1/s-work-7', infra: true });
  const agent = seat({ name: 'cc@box1', id: 'box1/cc-1', kind: 'external' });
  const shown = seatSections([helper, agent], 'operator', true);
  expect(shown.infra).toEqual([]);
  expect(shown.agents[0].entries.map((e) => e.seat.name)).toEqual(['cc@box1', 'helper@box1']);
});

test('a day-silent seat is out of the list, and back when the browser asks for everything', () => {
  const silent = seat({ name: 'old@box1', id: 'box1/s-old', gone: true });
  const live = seat({ name: 'now@box1', id: 'box1/s-now' });
  const folded = seatSections([silent, live], 'operator');
  expect(folded.agents[0].entries.map((e) => e.seat.name)).toEqual(['now@box1']);
  expect(folded.folded).toBe(1);
  expect(folded.foldable).toBe(true);
  const shown = seatSections([silent, live], 'operator', true);
  expect(shown.agents[0].entries.map((e) => e.seat.name)).toEqual(['now@box1', 'old@box1']);
  expect(shown.folded).toBe(0);
});

test('a package folds under the seat that started it, and a parent carries the count', () => {
  const parent = seat({ name: 'cc@box1', id: 'box1/cc-1', kind: 'external', children_count: 2 });
  const one = seat({ name: 'pkg-a@box1', id: 'box1/s-a', parent: 'box1/cc-1' });
  const two = seat({ name: 'pkg-b@box1', id: 'box1/s-b', parent: 'box1/cc-1' });
  const sections = seatSections([parent, one, two], 'operator');
  const [entry] = sections.agents[0].entries;
  expect(entry.seat.name).toBe('cc@box1');
  expect(entry.children.map((s) => s.name)).toEqual(['pkg-a@box1', 'pkg-b@box1']);
  expect(sections.folded).toBe(2);
});

test('a package whose parent is not listed keeps its own line: a fold swallows nothing', () => {
  const orphan = seat({ name: 'pkg-a@box1', id: 'box1/s-a', parent: 'box1/cc-gone' });
  const sections = seatSections([orphan], 'operator');
  expect(sections.agents[0].entries.map((e) => [e.seat.name, e.children.length])).toEqual([
    ['pkg-a@box1', 0],
  ]);
  expect(sections.folded).toBe(0);
});

test('an older head sent no verdicts: its list is the list it sent, and there is nothing to offer', () => {
  const sections = seatSections(
    [seat({ name: 'a@box1', id: 'box1/s-a' }), seat({ name: 'b@box1', id: 'box1/s-b' })],
    'operator',
  );
  expect(sections.foldable).toBe(false);
  expect(sections.folded).toBe(0);
  expect(sections.agents[0].entries).toHaveLength(2);
});

test('a seat with no box takes the host of its seat id, else the box of its handle', () => {
  expect(seatBox(seat({ box: '', seat_id: 'box4/s-1' }))).toBe('box4');
  expect(seatBox(seat({ box: '', seat_id: '', id: 'box5/s-1' }))).toBe('box5');
  expect(seatBox(seat({ box: '', seat_id: '', id: 's-1', name: 'w@box6' }))).toBe('box6');
  expect(seatBox(seat({ box: '', seat_id: '', id: 's-1', name: 'w' }))).toBe('');
});

test('marks only move forward, start at a room’s newest line, and leave dms out of the query', () => {
  baselineMarks('e', [
    room({ room: 'host', last_seq: 10 }),
    room({ room: 'project/a/b', last_seq: 4 }),
  ]);
  markRead('e', 'host', 12);
  markRead('e', 'host', 11);
  markRead('e', 'dm:x@y', 3);
  baselineMarks('e', [room({ room: 'host', last_seq: 40 })]);
  expect(loadMarks('e')).toEqual({ host: 12, 'project/a/b': 4, 'dm:x@y': 3 });
  expect(marksQuery(loadMarks('e'))).toBe('host:12,project%2Fa%2Fb:4');
});

test('a room new to this browser starts where the operator left it', () => {
  baselineMarks('fresh', [
    room({ room: 'host', last_seq: 50, unread: 3 }),
    room({ room: 'project/x', last_seq: 4, unread: 900 }),
  ]);
  expect(loadMarks('fresh')).toEqual({ host: 47, 'project/x': 0 });
});

test('a review queue seat is plumbing, named by its project key', () => {
  const gate = seat({
    name: 's-gatekeeper-0a1b2c3d4e5f@box1',
    id: 'box1/s-gatekeeper-0a1b2c3d4e5f',
    seat_id: 'box1/s-gatekeeper-0a1b2c3d4e5f',
  });
  expect(infraKind(gate)).toBe('gatekeeper');
  expect(gatekeeperProject(gate)).toBe('0a1b2c3d');
  expect(seatSections([gate], 'operator').infra).toEqual([gate]);
});

test('a room opens on the first line from someone else after the mark, else on its newest', () => {
  const row = (seq: number, author = 'writer@box2') =>
    ({ seq, ts: 1, author, kind: 'session', to: null, thread: null, text: '' }) as const;
  const rows = [row(1), row(2, 'operator'), row(3), row(4)];
  expect(firstUnreadSeq(rows, 1)).toBe(3);
  expect(firstUnreadSeq(rows, 4)).toBeNull();
  expect(firstUnreadSeq(rows, null)).toBeNull();
  expect(atEnd({ scrollHeight: 1000, scrollTop: 790, clientHeight: 200 })).toBe(true);
  expect(atEnd({ scrollHeight: 1000, scrollTop: 0, clientHeight: 200 })).toBe(false);
});
