import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getDefaultStore } from 'jotai';
import type {
  LetibotRoom,
  LetibotRoomMark,
  LetibotRoomMessage,
  LetibotRoomPin,
  LetibotSeat,
} from '~/data-provider/Letibot/rooms';
import type { LetibotSeat as BoardSeat } from '~/data-provider/Letibot/seats';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockEndpoint = jest.fn(() => 'letibot');
const mockRoomEvents = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args),
    },
  };
});

jest.mock('~/hooks/Letibot/useLetibotEndpoint', () => () => mockEndpoint());
/** The live stream is the SSE hook's business; a test fires its callback instead. */
jest.mock(
  '~/hooks/Letibot/useLetibotRoomEvents',
  () =>
    (...args: unknown[]) =>
      mockRoomEvents(...args),
);

/** The English copy the panel is specified in, so a test reads as the user does. */
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      // The plural family i18next picks from `count`: English has one and other.
      const plural =
        typeof options?.count === 'number'
          ? english[`${key}_${options.count === 1 ? 'one' : 'other'}`]
          : undefined;
      const template = plural ?? english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(name === 'count' ? options?.count : (options?.[name] ?? '')),
      );
    },
  }),
}));

import LetibotRoomsPanel from '../Rooms/Panel';
import { letibotOpenRoomAtom } from '../Rooms/state';
import {
  letibotRoomPinPostUrl,
  letibotRoomPinsUrl,
  letibotRoomReactionsUrl,
  letibotRoomSearchUrl,
} from '~/data-provider/Letibot/rooms';
import { letibotSeatTodoPostUrl } from '~/data-provider/Letibot/seats';
import { letibotOpenSeatAtom } from '../Boards/state';
import { letibotAnnouncementsAtom } from '../state';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import { capabilityChip } from '~/data-provider/Letibot/capability';
import { rowPrefill } from '../Rooms/Marks';

const ROOM = 'host';

/** The room's own sentence for a line over its cap: the composer says these words, not ours. */

function room(over: Partial<LetibotRoom> = {}): LetibotRoom {
  return { room: ROOM, members: 3, last_seq: 12, unread: 0, ...over };
}

function line(over: Partial<LetibotRoomMessage> = {}): LetibotRoomMessage {
  return {
    seq: 1,
    ts: 1766412345,
    author: 'writer@box2',
    kind: 'session',
    to: null,
    thread: null,
    text: 'the gate is green',
    ...over,
  };
}

function seat(over: Partial<LetibotSeat> = {}): LetibotSeat {
  return {
    name: 'letibot@box1',
    id: 'box1/cc-1',
    seat_id: 'box1/cc-1',
    kind: 'external',
    connected: true,
    project: '',
    label: '',
    doing: '',
    box: 'box1',
    ...over,
  };
}

const NO_WHO = { response: { status: 404, data: { error: { code: 'unknown_room_path' } } } };

/**
 * One mock for every read: the list, a room's lines, the dm room's lines and the seats. `who` null
 * answers the 404 of an older head that has no such route.
 */
function answer(
  rooms: LetibotRoom[],
  messages: LetibotRoomMessage[],
  extra: {
    dms?: LetibotRoomMessage[];
    who?: { you: string; seats: LetibotSeat[] } | null;
    pins?: LetibotRoomPin[];
    hits?: LetibotRoomMessage[];
    seats?: BoardSeat[];
  } = {},
) {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/pins')) {
      return Promise.resolve({ pins: extra.pins ?? [] });
    }
    if (url.includes('/search')) {
      return Promise.resolve({ messages: extra.hits ?? [], last_seq: 0 });
    }
    if (url.includes('/api/letibot/seats')) {
      return Promise.resolve({ seats: extra.seats ?? [] });
    }
    if (url.includes('/rooms/who')) {
      return extra.who == null ? Promise.reject(NO_WHO) : Promise.resolve(extra.who);
    }
    if (url.includes('/rooms/dm/messages')) {
      const dms = extra.dms ?? [];
      return Promise.resolve({ messages: dms, last_seq: dms[dms.length - 1]?.seq ?? 0 });
    }
    return Promise.resolve(
      url.includes('/messages')
        ? { messages, last_seq: messages[messages.length - 1]?.seq ?? 0 }
        : { rooms },
    );
  });
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LetibotRoomsPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockRoomEvents.mockReset();
  mockEndpoint.mockReturnValue('letibot');
  getDefaultStore().set(letibotOpenRoomAtom, null);
  getDefaultStore().set(letibotOpenSeatAtom, null);
  getDefaultStore().set(letibotAnnouncementsAtom, []);
  localStorage.clear();
});

async function openRoom() {
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  return screen.findAllByTestId('letibot-room-message');
}

const boardSeat = (over: Partial<BoardSeat> = {}): BoardSeat => ({
  id: 'box1/cc-1',
  name: 'writer@box1',
  kind: 'cc-seat',
  box: 'box1',
  live: true,
  who: 'writer@box1',
  open_rows: [],
  last_activity_ms: null,
  ...over,
});

test('a todo ref is a link that opens the Boards panel on its seat; other refs are chips', async () => {
  answer(
    [room()],
    [
      line({
        seq: 3,
        refs: [
          { kind: 'todo', id: 'box1/cc-1#rerun the gate (from host#2)' },
          { kind: 'evidence', id: 'c159203cf3' },
          { kind: 'queue', id: 'm-7' },
        ],
      }),
    ],
  );
  const rows = await openRoom();
  const todo = within(rows[0]).getByTestId('letibot-room-ref-todo');
  expect(todo).toHaveTextContent('rerun the gate (from host#2)');
  expect(within(rows[0]).getByTestId('letibot-room-ref-evidence')).toHaveTextContent('c159203cf3');
  expect(within(rows[0]).getByTestId('letibot-room-ref-queue')).toHaveTextContent('queue m-7');
  fireEvent.click(todo);
  expect(getDefaultStore().get(letibotOpenSeatAtom)).toBe('box1/cc-1');
  expect(getDefaultStore().get(activePanelAtom)).toBe('letibot-boards');
});

test('a line with a filed reply says which board row it became', async () => {
  answer(
    [room()],
    [
      line({ seq: 2, text: 'the gate is red on box2' }),
      line({
        seq: 3,
        thread: 2,
        author: 'operator',
        kind: 'operator',
        text: "filed on writer@box1's board: rerun the gate",
        refs: [{ kind: 'todo', id: 'box1/cc-1#rerun the gate (from host#2)' }],
      }),
    ],
  );
  const rows = await openRoom();
  expect(within(rows[0]).getByTestId('letibot-room-filed')).toHaveTextContent(
    'On a board:rerun the gate (from host#2)',
  );
});

test('the line menu files the line onto a seat, live seats first and the words prefilled', async () => {
  answer([room()], [line({ seq: 5, text: 'rerun the gate on box2\nit failed at link' })], {
    seats: [
      boardSeat({ id: 'box1/cc-9', name: 'away@box1', live: false }),
      boardSeat({ id: 'box1/cc-1', name: 'writer@box1', live: true }),
    ],
  });
  mockPost.mockResolvedValue({ seat: 'box1/cc-1', content: 'x', line_seq: 6 });
  const rows = await openRoom();
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-line-menu'));
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-file-open'));
  const select = (await within(rows[0]).findByTestId(
    'letibot-room-file-seat',
  )) as HTMLSelectElement;
  await waitFor(() => expect(select.options).toHaveLength(2));
  expect(select.options[0].value).toBe('box1/cc-1');
  expect(within(rows[0]).getByTestId('letibot-room-file-row')).toHaveValue(
    'rerun the gate on box2',
  );
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-file-send'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(letibotSeatTodoPostUrl('box1/cc-1'), {
      endpoint: 'letibot',
      content: 'rerun the gate on box2',
      room: ROOM,
      seq: 5,
    }),
  );
  /* Scoped to the line: the composer's picture input carries the same test id. */
  await waitFor(() => expect(within(rows[0]).queryByTestId('letibot-room-file')).toBeNull());
});

test("a filing refusal is head-api's own sentence", async () => {
  answer([room()], [line({ seq: 5 })], { seats: [boardSeat()] });
  mockPost.mockRejectedValue({
    response: { data: { error: { code: 'already_there', message: 'the board already holds it' } } },
  });
  const rows = await openRoom();
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-line-menu'));
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-file-open'));
  await waitFor(() =>
    expect(within(rows[0]).getByTestId('letibot-room-file-seat')).toHaveValue('box1/cc-1'),
  );
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-file-send'));
  /* Only the filing post counts: the room's read marks go out through the same client. */
  const filings = () =>
    mockPost.mock.calls.filter(([url]) => url === letibotSeatTodoPostUrl('box1/cc-1'));
  await waitFor(() => expect(filings()).toHaveLength(1));
  expect(await within(rows[0]).findByTestId('letibot-room-file-error')).toHaveTextContent(
    'the board already holds it',
  );
});

test("a reaction toggles the operator's own, and the menu adds one", async () => {
  answer(
    [room()],
    [
      line({
        seq: 7,
        reactions: [{ emoji: '\u{1F44D}', count: 2, by: ['operator', 'writer@box2'], mine: true }],
      }),
    ],
  );
  mockPost.mockResolvedValue({ room: ROOM, seq: 7, reactions: [] });
  const rows = await openRoom();
  const chip = within(rows[0]).getByTestId('letibot-room-reaction');
  expect(chip).toHaveAttribute('aria-pressed', 'true');
  expect(chip).toHaveTextContent('2');
  fireEvent.click(chip);
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(letibotRoomReactionsUrl(ROOM), {
      endpoint: 'letibot',
      seq: 7,
      emoji: '\u{1F44D}',
      on: false,
    }),
  );
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-line-menu'));
  const check = within(rows[0])
    .getAllByTestId('letibot-room-react')
    .find((button) => button.getAttribute('data-emoji') === '\u2705');
  fireEvent.click(check as HTMLElement);
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(letibotRoomReactionsUrl(ROOM), {
      endpoint: 'letibot',
      seq: 7,
      emoji: '\u2705',
      on: true,
    }),
  );
});

test('the pinned strip shows the newest pin, folds the rest, and unpins', async () => {
  answer([room()], [line({ seq: 4, pinned: { by: 'operator', ms: 1 } })], {
    pins: [
      {
        seq: 4,
        by: 'operator',
        ms: 2,
        author: 'writer@box2',
        ts: 1,
        text: 'we ship rc-33 tonight',
      },
      { seq: 1, by: 'operator', ms: 1, author: 'writer@box2', ts: 1, text: 'older decision' },
    ],
  });
  mockPost.mockResolvedValue({ room: ROOM, seq: 4, pinned: false });
  const rows = await openRoom();
  expect(within(rows[0]).getByTestId('letibot-room-pinned-mark')).toBeInTheDocument();
  const strip = await screen.findByTestId('letibot-room-pins');
  expect(within(strip).getAllByTestId('letibot-room-pin-row')).toHaveLength(1);
  expect(strip).toHaveTextContent('we ship rc-33 tonight');
  fireEvent.click(within(strip).getByTestId('letibot-room-pins-toggle'));
  expect(within(strip).getAllByTestId('letibot-room-pin-row')).toHaveLength(2);
  fireEvent.click(within(strip).getAllByTestId('letibot-room-pin-unpin')[0]);
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(letibotRoomPinPostUrl(ROOM), {
      endpoint: 'letibot',
      seq: 4,
      on: false,
    }),
  );
  expect(mockGet).toHaveBeenCalledWith(letibotRoomPinsUrl('letibot', ROOM));
});

test('a pin the banner announces is not listed again, and its copies are not drawn', async () => {
  getDefaultStore().set(letibotAnnouncementsAtom, [
    {
      room: ROOM,
      seq: 4,
      author: 'writer@box2',
      ts: 1,
      text: 'we ship rc-33 tonight',
      by: 'operator',
      ms: 2,
    },
  ]);
  answer(
    [room()],
    [
      line({ seq: 4, text: 'we ship rc-33 tonight', pinned: { by: 'operator', ms: 1 } }),
      line({ seq: 5, text: '"we ship rc-33 tonight"' }),
      line({ seq: 6, text: 'something else' }),
    ],
    {
      pins: [
        {
          seq: 4,
          by: 'operator',
          ms: 2,
          author: 'writer@box2',
          ts: 1,
          text: 'we ship rc-33 tonight',
        },
        { seq: 1, by: 'operator', ms: 1, author: 'writer@box2', ts: 1, text: 'older decision' },
      ],
    },
  );
  const rows = await openRoom();
  expect(rows.map((row) => row.getAttribute('data-seq'))).toEqual(['4', '6']);
  const strip = await screen.findByTestId('letibot-room-pins');
  expect(within(strip).getAllByTestId('letibot-room-pin-row')).toHaveLength(1);
  expect(strip).toHaveTextContent('older decision');
  expect(strip).not.toHaveTextContent('we ship rc-33 tonight');
});

test('the menu pins an unpinned line', async () => {
  answer([room()], [line({ seq: 8 })]);
  mockPost.mockResolvedValue({ room: ROOM, seq: 8, pinned: true });
  const rows = await openRoom();
  expect(screen.queryByTestId('letibot-room-pins')).toBeNull();
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-line-menu'));
  fireEvent.click(within(rows[0]).getByTestId('letibot-room-pin'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(letibotRoomPinPostUrl(ROOM), {
      endpoint: 'letibot',
      seq: 8,
      on: true,
    }),
  );
});

test('search asks the room log and lists the hits, and none says so', async () => {
  answer([room()], [line({ seq: 8 })], {
    hits: [line({ seq: 2, text: 'the gate failed at link' })],
  });
  await openRoom();
  fireEvent.click(screen.getByTestId('letibot-room-search-toggle'));
  fireEvent.change(screen.getByTestId('letibot-room-search-input'), { target: { value: 'gate' } });
  fireEvent.submit(screen.getByTestId('letibot-room-search-input').closest('form') as HTMLElement);
  const hit = await screen.findByTestId('letibot-room-search-hit');
  expect(hit).toHaveTextContent('the gate failed at link');
  expect(mockGet).toHaveBeenCalledWith(letibotRoomSearchUrl('letibot', ROOM, 'gate'));
  expect(screen.queryByTestId('letibot-room-composer')).toBeNull();
  fireEvent.click(hit);
  expect(await screen.findByTestId('letibot-room-composer')).toBeInTheDocument();
});

test('a dm conversation has no line menu', async () => {
  answer([room()], [], {
    who: { you: 'operator', seats: [seat({ name: 'writer@box1' })] },
    dms: [line({ seq: 3, author: 'writer@box1', to: 'operator', text: 'hi' })],
  });
  renderPanel();
  fireEvent.click(within(await screen.findByTestId('letibot-dm-row')).getByRole('button'));
  await screen.findAllByTestId('letibot-room-message');
  expect(screen.queryByTestId('letibot-room-line-menu')).toBeNull();
  expect(screen.queryByTestId('letibot-room-search-toggle')).toBeNull();
});

test('people say whether a seat can act', async () => {
  const now = Date.now();
  answer([room()], [], {
    who: {
      you: 'operator',
      seats: [
        seat({
          name: 'a@box1',
          state: 'rate_limited',
          can_act: false,
          until_ms: now + 12 * 60_000,
          says: 'rate-limited, paused until 21:02 UTC',
        }),
        seat({
          name: 'b@box1',
          state: 'idle',
          can_act: true,
          at_wall: true,
          ctx: { resident: 190, window: 200 },
          says: 'idle 3m',
        }),
        seat({ name: 'c@box1', state: 'in_turn', can_act: true, says: 'in turn 4m' }),
        seat({ name: 'd@box1', state: null, can_act: null }),
      ],
    },
  });
  renderPanel();
  const rows = await screen.findAllByTestId('letibot-seat-row');
  const chip = (name: string) =>
    within(rows.find((row) => row.getAttribute('data-seat') === name) as HTMLElement).queryByTestId(
      'letibot-seat-capability',
    );
  expect(chip('a@box1')).toHaveTextContent('rate limited, 12m left');
  expect(chip('a@box1')).toHaveAttribute('data-tone', 'warn');
  expect(rows.find((row) => row.getAttribute('data-seat') === 'a@box1')).toHaveTextContent(
    'rate-limited, paused until 21:02 UTC',
  );
  expect(chip('b@box1')).toHaveTextContent('at the wall');
  expect(chip('c@box1')).toHaveTextContent('working');
  expect(chip('d@box1')).toBeNull();
});

test('the capability chip reads the state, the wall and the wait', () => {
  expect(capabilityChip({}, 0)).toBeNull();
  expect(capabilityChip({ state: 'provider_error', can_act: false }, 0)).toMatchObject({
    word: 'provider_out',
    tone: 'warn',
  });
  expect(
    capabilityChip({ state: 'waiting', can_act: true, waiting_on: ['1 approval'] }, 0),
  ).toMatchObject({ word: 'waiting', on: '1 approval', tone: 'busy' });
  expect(capabilityChip({ state: 'in_turn', at_wall: true }, 0)).toMatchObject({ word: 'at_wall' });
  expect(capabilityChip({ state: 'rate_limited', at_wall: true }, 0)).toMatchObject({
    word: 'rate_limited',
  });
});

test('a row prefill is the first line, cut at a word', () => {
  expect(rowPrefill('\n  first line  \nsecond')).toBe('first line');
  const long = `${'word '.repeat(60)}end`;
  const cut = rowPrefill(long);
  expect(cut.length).toBeLessThanOrEqual(201);
  expect(cut.endsWith('…')).toBe(true);
});

/** The panel's mark handler, as it handed it to the stream hook; the cache notifies on a tick. */
async function fireMark(mark: LetibotRoomMark) {
  const calls = mockRoomEvents.mock.calls;
  const onMark = calls[calls.length - 1][3] as (mark: LetibotRoomMark) => void;
  await act(async () => {
    onMark(mark);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Room line reads since `from`: a mark must not cause one. */
const messageReads = (from: number) =>
  mockGet.mock.calls.slice(from).filter(([url]) => String(url).includes('/messages')).length;

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

test("a mark from elsewhere updates the line's reactions in place, without a reread", async () => {
  answer(
    [room()],
    [line({ seq: 7, reactions: [{ emoji: '\u{1F44D}', count: 1, by: ['x@box'], mine: false }] })],
  );
  await openRoom();
  const before = mockGet.mock.calls.length;
  await fireMark({
    room: ROOM,
    seq: 7,
    pinned: null,
    reactions: [
      { emoji: '\u{1F44D}', count: 2, by: ['x@box', 'operator'], mine: true },
      { emoji: '\u2705', count: 1, by: ['y@box'], mine: false },
    ],
  });
  const row = screen.getAllByTestId('letibot-room-message')[0];
  const chips = within(row).getAllByTestId('letibot-room-reaction');
  expect(chips).toHaveLength(2);
  expect(chips[0]).toHaveTextContent('2');
  expect(chips[0]).toHaveAttribute('aria-pressed', 'true');
  expect(chips[1]).toHaveAttribute('data-emoji', '\u2705');
  await fireMark({ room: ROOM, seq: 7, pinned: null, reactions: [] });
  expect(within(row).queryByTestId('letibot-room-reaction')).toBeNull();
  await settle();
  expect(mockGet.mock.calls.length).toBe(before);
});

test('a pin mark adds the line to the strip and marks it; an unpin takes both off', async () => {
  answer([room()], [line({ seq: 4, pinned: { by: 'operator', ms: 1 } }), line({ seq: 8 })], {
    pins: [{ seq: 4, by: 'operator', ms: 1, author: 'writer@box2', ts: 1, text: 'older decision' }],
  });
  const rows = await openRoom();
  const strip = await screen.findByTestId('letibot-room-pins');
  const before = mockGet.mock.calls.length;
  await fireMark({
    room: ROOM,
    seq: 8,
    pinned: { by: 'x@box', ms: 5, author: 'writer@box2', ts: 2, text: 'pinned from the tui' },
    reactions: [],
  });
  expect(strip).toHaveAttribute('data-count', '2');
  expect(within(strip).getAllByTestId('letibot-room-pin-row')[0]).toHaveTextContent(
    'pinned from the tui',
  );
  expect(within(rows[1]).getByTestId('letibot-room-pinned-mark')).toBeInTheDocument();
  await fireMark({ room: ROOM, seq: 4, pinned: null, reactions: [] });
  expect(strip).toHaveAttribute('data-count', '1');
  expect(strip).not.toHaveTextContent('older decision');
  expect(within(rows[0]).queryByTestId('letibot-room-pinned-mark')).toBeNull();
  await settle();
  expect(mockGet.mock.calls.length).toBe(before);
});

test('a pin mark from a head without the words takes them from the loaded line', async () => {
  answer([room()], [line({ seq: 8, text: 'the words on the line' })], { pins: [] });
  await openRoom();
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith(letibotRoomPinsUrl('letibot', ROOM)));
  const before = mockGet.mock.calls.length;
  await fireMark({ room: ROOM, seq: 8, pinned: { by: 'x@box', ms: 5 }, reactions: [] });
  expect(await screen.findByTestId('letibot-room-pins')).toHaveTextContent('the words on the line');
  await settle();
  expect(mockGet.mock.calls.length).toBe(before);
});

test('a mark for a line not loaded changes nothing loaded and rereads no lines', async () => {
  answer([room()], [line({ seq: 7 })]);
  const rows = await openRoom();
  const before = mockGet.mock.calls.length;
  const html = rows[0].outerHTML;
  await fireMark({
    room: ROOM,
    seq: 99,
    pinned: null,
    reactions: [{ emoji: '\u2705', count: 1, by: ['y@box'], mine: false }],
  });
  await fireMark({
    room: 'project/other',
    seq: 7,
    pinned: null,
    reactions: [{ emoji: '\u2705', count: 1, by: ['y@box'], mine: false }],
  });
  await settle();
  expect(screen.getAllByTestId('letibot-room-message')[0].outerHTML).toBe(html);
  expect(screen.queryByTestId('letibot-room-pins')).toBeNull();
  expect(messageReads(before)).toBe(0);
  expect(mockGet.mock.calls.length).toBe(before);
});

/** The hit of one line in the open search: the row the hit and its marks hang off. */
function hit(seq: number): HTMLElement {
  const row = screen.getByTestId('letibot-room-search-hits').querySelector(`li[data-seq="${seq}"]`);
  if (row == null) {
    throw new Error(`no hit for line ${seq}`);
  }
  return row as HTMLElement;
}

async function openSearch(q: string) {
  fireEvent.click(screen.getByTestId('letibot-room-search-toggle'));
  fireEvent.change(screen.getByTestId('letibot-room-search-input'), { target: { value: q } });
  fireEvent.submit(screen.getByTestId('letibot-room-search-input').closest('form') as HTMLElement);
  await screen.findByTestId('letibot-room-search-hits');
}

test('a mark from elsewhere updates the open search hits in place, without a reread', async () => {
  answer([room()], [line({ seq: 8 })], {
    hits: [
      line({ seq: 3, text: 'the gate rerun is green' }),
      line({ seq: 2, text: 'the gate is red on box2' }),
    ],
  });
  await openRoom();
  await openSearch('gate');
  await waitFor(() => expect(hit(2)).toBeInTheDocument());
  expect(within(hit(2)).queryByTestId('letibot-room-pinned-mark')).toBeNull();
  expect(within(hit(2)).queryByTestId('letibot-room-reaction')).toBeNull();
  const before = mockGet.mock.calls.length;

  await fireMark({
    room: ROOM,
    seq: 2,
    pinned: { by: 'x@box', ms: 5, author: 'writer@box2', ts: 2, text: 'the gate is red on box2' },
    reactions: [{ emoji: '\u2705', count: 1, by: ['y@box'], mine: false }],
  });
  expect(within(hit(2)).getByTestId('letibot-room-pinned-mark')).toBeInTheDocument();
  const chip = within(hit(2)).getByTestId('letibot-room-reaction');
  expect(chip).toHaveAttribute('data-emoji', '\u2705');
  expect(chip).toHaveTextContent('1');
  expect(hit(2)).toHaveAttribute('data-pinned', 'true');
  /* The other hit is another line and stays as it was. */
  expect(within(hit(3)).queryByTestId('letibot-room-pinned-mark')).toBeNull();
  expect(within(hit(3)).queryByTestId('letibot-room-reaction')).toBeNull();

  await fireMark({ room: ROOM, seq: 2, pinned: null, reactions: [] });
  expect(within(hit(2)).queryByTestId('letibot-room-pinned-mark')).toBeNull();
  expect(within(hit(2)).queryByTestId('letibot-room-reaction')).toBeNull();
  expect(hit(2)).not.toHaveAttribute('data-pinned');
  await settle();
  expect(mockGet.mock.calls.length).toBe(before);
});
