import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getDefaultStore } from 'jotai';
import type { LetibotRoom, LetibotRoomMessage, LetibotSeat } from '~/data-provider/Letibot/rooms';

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
  letibotRoomMessagesUrl,
  letibotRoomPostUrl,
  letibotRoomsUrl,
} from '~/data-provider/Letibot/rooms';

const ROOM = 'host';
const PROJECT_ROOM = 'project/a156c9c34c8e';

/** The room's own sentence for a line over its cap: the composer says these words, not ours. */
const TOO_LONG =
  'a message is at most 4000 bytes and this is 4001 - say it shorter, or file the long part as a row and send its id';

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
    /** The marks the head keeps; left out, the head is one that keeps none (404). */
    marks?: Record<string, number>;
  } = {},
) {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/rooms/read')) {
      return extra.marks == null
        ? Promise.reject({ response: { status: 404, data: { error: { code: 'no_read_marks' } } } })
        : Promise.resolve({ marks: extra.marks });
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
  localStorage.clear();
});

test('the list names every room the operator seat reads, with what arrived in each', async () => {
  answer([room({ unread: 2 }), room({ room: PROJECT_ROOM, members: 5, unread: 1 })], []);
  renderPanel();

  const rows = await screen.findAllByTestId('letibot-room-row');
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent(ROOM);
  expect(rows[0]).toHaveTextContent('3 members');
  expect(within(rows[0]).getByTestId('letibot-room-unread')).toHaveTextContent('2');
  expect(rows[1]).toHaveTextContent(PROJECT_ROOM);
  expect(await screen.findByTestId('letibot-rooms-unread')).toHaveTextContent('3');
  expect(mockGet).toHaveBeenCalledWith(letibotRoomsUrl('letibot'));
});

test('one member and one reply are said in the singular', async () => {
  answer(
    [room({ members: 1 })],
    [
      line({ seq: 1, text: 'the gate is green' }),
      line({ seq: 2, text: 'green on box2 too', thread: 1 }),
    ],
  );
  renderPanel();

  const row = await screen.findByTestId('letibot-room-row');
  expect(row).toHaveTextContent('1 member');

  fireEvent.click(within(row).getByRole('button'));
  const rows = await screen.findAllByTestId('letibot-room-message');
  expect(within(rows[0]).getByTestId('letibot-room-thread')).toHaveTextContent('1 reply');
});

test('a room opens on its newest lines, oldest first, with the composer under them', async () => {
  answer([room()], [line({ seq: 11 }), line({ seq: 12, text: 'and the image is built' })]);
  renderPanel();

  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  const rows = await screen.findAllByTestId('letibot-room-message');
  expect(rows.map((row) => row.getAttribute('data-seq'))).toEqual(['11', '12']);
  /* One author within five minutes is one group: one name over both lines. */
  const authors = screen.getAllByTestId('letibot-room-author');
  expect(authors).toHaveLength(1);
  expect(authors[0]).toHaveTextContent(/^writer$/);
  /* The seat's kind is the name's tooltip, never a visible word. */
  expect(screen.getByTestId('letibot-room-messages')).not.toHaveTextContent('session');
  expect(screen.getByTestId('letibot-room-agent-badge')).toHaveTextContent('agent');
  expect(authors[0]).toHaveAttribute('title', 'writer@box2 · session');
  expect(screen.getByTestId('letibot-room-composer')).toBeInTheDocument();
  expect(mockGet).toHaveBeenCalledWith(
    letibotRoomMessagesUrl('letibot', ROOM, { last: 50, thread: null }),
  );
});

test('a reply carries its thread root, and its root opens that thread', async () => {
  answer(
    [room()],
    [
      line({ seq: 9 }),
      line({ seq: 10, thread: 9, author: 'alex@box1', kind: 'operator', text: 'say it again' }),
      line({ seq: 11, thread: 9, text: 'and once more' }),
    ],
  );
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));

  const rows = await screen.findAllByTestId('letibot-room-message');
  expect(rows[1].getAttribute('data-thread')).toBe('9');
  const threadButton = within(rows[0]).getByTestId('letibot-room-thread');
  expect(threadButton).toHaveTextContent('2 replies');

  fireEvent.click(threadButton);
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(
      letibotRoomMessagesUrl('letibot', ROOM, { last: 50, thread: 9 }),
    ),
  );
  expect(screen.getByTestId('letibot-room-composer')).toHaveAttribute('data-room', ROOM);
});

/** A head that pages: `before` reads the newest `last` lines under it, as head-api does. */
function answerPaged(
  rooms: LetibotRoom[],
  lines: { room: string; all: LetibotRoomMessage[] },
  extra: {
    who?: { you: string; seats: LetibotSeat[] };
    older?: 'empty' | 'ignored' | 'fails';
  } = {},
) {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/rooms/read')) {
      return Promise.reject({
        response: { status: 404, data: { error: { code: 'no_read_marks' } } },
      });
    }
    if (url.includes('/rooms/who')) {
      return extra.who == null ? Promise.reject(NO_WHO) : Promise.resolve(extra.who);
    }
    if (!url.includes('/messages')) {
      return Promise.resolve({ rooms });
    }
    const query = new URL(url, 'http://x').searchParams;
    const room = decodeURIComponent(url.split('/rooms/')[1].split('/messages')[0]);
    const all = room === lines.room ? lines.all : [];
    const last = Number(query.get('last') ?? 200);
    const before = query.get('before');
    const lastSeq = all[all.length - 1]?.seq ?? 0;
    if (before != null && extra.older === 'fails') {
      return Promise.reject({ response: { status: 502, data: {} } });
    }
    if (before != null && extra.older === 'empty') {
      return Promise.resolve({ messages: [], last_seq: lastSeq });
    }
    const under =
      before == null || extra.older === 'ignored'
        ? all
        : all.filter((line) => line.seq < Number(before));
    return Promise.resolve({ messages: under.slice(-last), last_seq: lastSeq });
  });
}

const seqsOnScreen = () =>
  screen.getAllByTestId('letibot-room-message').map((row) => Number(row.getAttribute('data-seq')));

test('reading older pages back under the oldest line and keeps the lines it had', async () => {
  const all = Array.from({ length: 70 }, (_, index) => line({ seq: index + 1 }));
  answerPaged([room()], { room: ROOM, all });
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  await screen.findAllByTestId('letibot-room-message');
  expect(seqsOnScreen()).toEqual(all.slice(20).map((l) => l.seq));

  fireEvent.click(await screen.findByTestId('letibot-room-older'));
  await waitFor(() => expect(seqsOnScreen()).toHaveLength(70));
  expect(seqsOnScreen()).toEqual(all.map((l) => l.seq));
  expect(mockGet).toHaveBeenCalledWith(
    letibotRoomMessagesUrl('letibot', ROOM, { last: 50, thread: null, before: 21 }),
  );
  /* A short page is the start of the room. */
  expect(screen.queryByTestId('letibot-room-older')).toBeNull();
});

/** A dm with letibot@box1 among another seat's dms: 260 lines in the dm room, ours every third. */
function dmRoom(): LetibotRoomMessage[] {
  return Array.from({ length: 260 }, (_, index) => {
    const seq = 10_600 + index;
    if (index % 3 !== 0) {
      return line({ seq, author: 'other@box2', to: 'operator', text: `other ${seq}` });
    }
    return index % 2 === 0
      ? line({ seq, author: 'letibot@box1', to: 'operator', text: `from letibot ${seq}` })
      : line({ seq, author: 'operator', kind: 'operator', to: 'letibot@box1', text: `to ${seq}` });
  });
}

function openDm() {
  getDefaultStore().set(letibotOpenRoomAtom, { room: 'dm', thread: null, peer: 'letibot@box1' });
  renderPanel();
}

const DM_WHO = { you: 'operator', seats: [seat({ name: 'letibot@box1' })] };

test('a dm with more than one page reads its earlier lines and loses none of the ones shown', async () => {
  const all = dmRoom();
  const ours = all.filter((l) => l.text.includes('letibot') || l.text.startsWith('to '));
  answerPaged([room()], { room: 'dm', all }, { who: DM_WHO });
  openDm();

  await screen.findAllByTestId('letibot-room-message');
  const first = seqsOnScreen();
  expect(first).toEqual(ours.filter((l) => l.seq >= 10_660).map((l) => l.seq));

  fireEvent.click(await screen.findByTestId('letibot-room-older'));
  await waitFor(() => expect(seqsOnScreen().length).toBeGreaterThan(first.length));
  expect(seqsOnScreen()).toEqual(ours.map((l) => l.seq));
  expect(screen.queryByTestId('letibot-room-empty')).toBeNull();
  expect(mockGet).toHaveBeenCalledWith(
    letibotRoomMessagesUrl('letibot', 'dm', { last: 200, thread: null, before: 10_660 }),
  );
  /* Nothing ever asks for a window wider than the room hands out. */
  const windows = (mockGet.mock.calls as [string][])
    .map(([url]) => new URL(url, 'http://x').searchParams.get('last'))
    .filter((last): last is string => last != null)
    .map(Number);
  expect(Math.max(...windows)).toBe(200);
});

test('an empty older page keeps every line and only takes the button away', async () => {
  const all = dmRoom();
  answerPaged([room()], { room: 'dm', all }, { who: DM_WHO, older: 'empty' });
  openDm();

  await screen.findAllByTestId('letibot-room-message');
  const first = seqsOnScreen();
  fireEvent.click(await screen.findByTestId('letibot-room-older'));
  await waitFor(() => expect(screen.queryByTestId('letibot-room-older')).toBeNull());
  expect(seqsOnScreen()).toEqual(first);
  expect(screen.queryByTestId('letibot-room-empty')).toBeNull();
});

test('a head that ignores `before` repeats nothing and ends the history', async () => {
  const all = dmRoom();
  answerPaged([room()], { room: 'dm', all }, { who: DM_WHO, older: 'ignored' });
  openDm();

  await screen.findAllByTestId('letibot-room-message');
  const first = seqsOnScreen();
  fireEvent.click(await screen.findByTestId('letibot-room-older'));
  await waitFor(() => expect(screen.queryByTestId('letibot-room-older')).toBeNull());
  expect(seqsOnScreen()).toEqual(first);
});

test('an older page that fails keeps the lines and says so beside the button', async () => {
  const all = dmRoom();
  answerPaged([room()], { room: 'dm', all }, { who: DM_WHO, older: 'fails' });
  openDm();

  await screen.findAllByTestId('letibot-room-message');
  const first = seqsOnScreen();
  fireEvent.click(await screen.findByTestId('letibot-room-older'));
  expect(await screen.findByTestId('letibot-room-older-failed')).toHaveTextContent(
    'Older lines could not be read.',
  );
  expect(seqsOnScreen()).toEqual(first);
  expect(screen.getByTestId('letibot-room-older')).toBeEnabled();
});

test('a room with no lines yet says so, and offers the composer anyway', async () => {
  answer([room()], []);
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));

  expect(await screen.findByTestId('letibot-room-empty')).toHaveTextContent(
    'Nothing has been said here yet.',
  );
  expect(screen.getByTestId('letibot-room-input')).toBeInTheDocument();
});

test('the composer says the line as the operator and clears the field it said it from', async () => {
  answer([room()], [line({ seq: 12 })]);
  mockPost.mockResolvedValue({ seq: 13 });
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));

  const field = await screen.findByTestId('letibot-room-input');
  fireEvent.change(field, { target: { value: 'shipping it' } });
  fireEvent.click(screen.getByTestId('letibot-room-send'));

  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(letibotRoomPostUrl(ROOM), {
      endpoint: 'letibot',
      text: 'shipping it',
    }),
  );
  await waitFor(() =>
    expect((screen.getByTestId('letibot-room-input') as HTMLTextAreaElement).value).toBe(''),
  );
});

test('a refusal the room made is shown under the composer, in the room’s own words', async () => {
  answer([room()], []);
  mockPost.mockRejectedValue({
    response: { status: 400, data: { error: { code: 'chat_too_long', message: TOO_LONG } } },
  });
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));

  fireEvent.change(await screen.findByTestId('letibot-room-input'), {
    target: { value: 'a line the room will not take' },
  });
  fireEvent.click(screen.getByTestId('letibot-room-send'));

  expect(await screen.findByTestId('letibot-room-error')).toHaveTextContent(TOO_LONG);
});

test("a line over the room's cap is refused before anything is sent", async () => {
  answer([room()], []);
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));

  fireEvent.change(await screen.findByTestId('letibot-room-input'), {
    target: { value: 'x'.repeat(4001) },
  });
  expect(await screen.findByTestId('letibot-room-refusal')).toHaveTextContent(TOO_LONG);
  expect(screen.getByTestId('letibot-room-send')).toBeDisabled();
  expect(mockPost).not.toHaveBeenCalled();
});

test("a key that is not the owner's is told the rooms are not its to read", async () => {
  mockGet.mockRejectedValue({
    response: {
      status: 403,
      data: { error: { code: 'not_owner', message: 'this token is not marked owner' } },
    },
  });
  renderPanel();

  expect(await screen.findByText("Only the owner's key reads the box's rooms")).toBeInTheDocument();
  expect(await screen.findByTestId('letibot-rooms-refusal')).toHaveTextContent(
    'this token is not marked owner',
  );
});

test('a line said while the panel is open brings the list and the room back', async () => {
  answer([room({ unread: 1 })], [line({ seq: 1 })]);
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  await screen.findAllByTestId('letibot-room-message');

  const calls = mockGet.mock.calls.length;
  const onEvent = mockRoomEvents.mock.calls[0]?.[2] as () => void;
  onEvent();

  await waitFor(() => expect(mockGet.mock.calls.length).toBeGreaterThan(calls));
  expect(mockRoomEvents).toHaveBeenCalledWith(
    'letibot',
    true,
    expect.any(Function),
    expect.any(Function),
  );
});

/** jsdom lays nothing out: the scroller is given the numbers a tall room would have. */
function tallScroller(scroller: HTMLElement) {
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1000 });
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 200 });
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 0 });
}

test('a line from someone else while the reader is scrolled up is a pill, not a jump', async () => {
  answer([room()], [line({ seq: 1 })]);
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  await screen.findAllByTestId('letibot-room-message');
  const scroller = screen.getByTestId('letibot-room-messages').parentElement as HTMLElement;
  tallScroller(scroller);
  fireEvent.scroll(scroller);

  answer([room()], [line({ seq: 1 }), line({ seq: 2, text: 'one more' })]);
  (mockRoomEvents.mock.calls[0]?.[2] as () => void)();
  const pill = await screen.findByTestId('letibot-room-new-lines');
  expect(pill).toHaveTextContent('New messages');
  expect(scroller.scrollTop).toBe(0);

  fireEvent.click(pill);
  expect(scroller.scrollTop).toBe(1000);
  expect(screen.queryByTestId('letibot-room-new-lines')).not.toBeInTheDocument();
});

test('the reader’s own line, or any line while at the newest, is followed with no pill', async () => {
  answer([room()], [line({ seq: 1 })]);
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  await screen.findAllByTestId('letibot-room-message');
  const scroller = screen.getByTestId('letibot-room-messages').parentElement as HTMLElement;
  tallScroller(scroller);
  fireEvent.scroll(scroller);

  answer([room()], [line({ seq: 1 }), line({ seq: 2, author: 'operator', kind: 'operator' })]);
  (mockRoomEvents.mock.calls[0]?.[2] as () => void)();
  await waitFor(() => expect(screen.getAllByTestId('letibot-room-message')).toHaveLength(2));
  expect(scroller.scrollTop).toBe(1000);
  expect(screen.queryByTestId('letibot-room-new-lines')).not.toBeInTheDocument();
});

test('with no letibot endpoint there is nothing to read and nothing is asked', async () => {
  mockEndpoint.mockReturnValue('');
  renderPanel();
  await waitFor(() =>
    expect(mockRoomEvents).toHaveBeenCalledWith(
      '',
      true,
      expect.any(Function),
      expect.any(Function),
    ),
  );
  expect(mockGet).not.toHaveBeenCalled();
  expect(screen.getByTestId('letibot-rooms-panel')).toBeInTheDocument();
});

test('a newer head names rooms by project, newest first, the hash only in the tooltip, quiet ones folded', async () => {
  const now = Math.floor(Date.now() / 1000);
  answer(
    [
      room({ room: 'host', last_seq: 90, last_ts: now - 60, unread: 500 }),
      room({
        room: PROJECT_ROOM,
        project: 'a156c9c34c8e',
        label: 'tasmota-mcp',
        last_seq: 95,
        last_ts: now - 30,
        unread: 61,
      }),
      room({
        room: 'project/238970961014',
        label: 'wt-rag',
        last_seq: 3,
        last_ts: now - 30 * 86400,
      }),
      room({ room: 'project/24477c615163', last_seq: 0, last_ts: 0 }),
    ],
    [],
  );
  renderPanel();

  const names = await screen.findAllByTestId('letibot-room-name');
  expect(names.map((n) => n.textContent)).toEqual(['tasmota-mcp', 'host']);
  const rows = screen.getAllByTestId('letibot-room-row');
  expect(rows[0]).not.toHaveTextContent('a156c9c34c8e');
  expect(within(rows[0]).getByTestId('letibot-room-name')).toHaveAttribute(
    'title',
    `${PROJECT_ROOM} · a156c9c34c8e`,
  );
  /* The head's own count is the operator principal's, not this person's: never shown. */
  expect(screen.queryByTestId('letibot-room-unread')).toBeNull();
  const quiet = screen.getByTestId('letibot-rooms-quiet');
  expect(quiet).toHaveTextContent('2 quiet rooms');
  fireEvent.click(within(quiet).getByRole('button', { name: /2 quiet rooms/ }));
  expect(screen.getAllByTestId('letibot-room-name').map((n) => n.textContent)).toEqual([
    'tasmota-mcp',
    'host',
    'wt-rag',
    'project/24477c615163',
  ]);
});

test('unread counts since this browser read the room, and a count past 99 reads 99+', async () => {
  const now = Math.floor(Date.now() / 1000);
  localStorage.setItem('letibot-rooms-read:letibot', JSON.stringify({ host: 40 }));
  answer(
    [room({ last_seq: 300, last_ts: now, unread: 500, unread_since_read: 100 })],
    [line({ seq: 300 })],
  );
  renderPanel();

  const row = await screen.findByTestId('letibot-room-row');
  expect(within(row).getByTestId('letibot-room-unread')).toHaveTextContent('99+');
  expect(screen.getByTestId('letibot-rooms-unread')).toHaveTextContent('99+');
  expect(mockGet).toHaveBeenCalledWith(letibotRoomsUrl('letibot', 'host:40'));

  /* Reading the room moves its mark to the room's newest line, and the next list asks from there. */
  fireEvent.click(within(row).getByRole('button'));
  await screen.findAllByTestId('letibot-room-message');
  fireEvent.click(screen.getByTestId('letibot-room-back'));
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith(letibotRoomsUrl('letibot', 'host:300')));
});

test('the agents a dm reaches are listed by box, and one tap opens a dm that says to that seat', async () => {
  answer([room()], [], {
    who: {
      you: 'operator',
      seats: [
        seat({ name: 's-a1@box1', id: 'box1/s-a1', kind: 'session', label: 'rooms fix' }),
        seat({ name: 'letibot@box1', doing: 'coordinating' }),
        seat({ name: 'dead@box1', id: 'box1/cc-2' }),
        seat({ name: 'cc@box2', id: 'box2/cc-3', box: 'box2' }),
        seat({ name: 'operator', id: 'operator', kind: 'operator', box: 'box1' }),
      ],
    },
  });
  mockPost.mockResolvedValue({ seq: 7 });
  renderPanel();

  const seats = await screen.findAllByTestId('letibot-seat-row');
  expect(seats.map((row) => row.getAttribute('data-seat'))).toEqual([
    'dead@box1',
    'letibot@box1',
    's-a1@box1',
  ]);
  expect(seats[1]).toHaveTextContent('coordinating');
  expect(seats[2]).toHaveTextContent('rooms fix');
  expect(screen.getByTestId('letibot-agents-box')).toHaveTextContent('box2 - 1 seat');
  expect(screen.queryByTestId('letibot-people')).toBeNull();

  fireEvent.click(within(seats[1]).getByTestId('letibot-seat-message'));
  expect(await screen.findByTestId('letibot-room-empty')).toHaveTextContent('letibot@box1');
  fireEvent.change(screen.getByTestId('letibot-room-input'), { target: { value: 'status?' } });
  fireEvent.click(screen.getByTestId('letibot-room-send'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(letibotRoomPostUrl('dm'), {
      endpoint: 'letibot',
      text: 'status?',
      to: 'letibot@box1',
    }),
  );
});

test('dms are their own section, one row per seat, with what arrived since it was read', async () => {
  localStorage.setItem('letibot-rooms-read:letibot', JSON.stringify({ 'dm:': 5 }));
  answer([room()], [], {
    who: { you: 'operator', seats: [] },
    dms: [
      line({ seq: 4, author: 'letibot@box1', to: 'operator', text: 'old news' }),
      line({ seq: 6, author: 'operator', to: 'letibot@box1', kind: 'operator', text: 'and?' }),
      line({ seq: 7, author: 'letibot@box1', to: 'operator', text: 'green' }),
      line({ seq: 8, author: 's-b@box2', to: 'operator', text: 'need a hand' }),
    ],
  });
  renderPanel();

  const dms = await screen.findAllByTestId('letibot-dm-row');
  expect(dms.map((row) => row.getAttribute('data-peer'))).toEqual(['s-b@box2', 'letibot@box1']);
  expect(dms[1]).toHaveTextContent('green');
  expect(within(dms[1]).getByTestId('letibot-dm-unread')).toHaveTextContent('1');

  fireEvent.click(within(dms[1]).getByRole('button'));
  const lines = await screen.findAllByTestId('letibot-room-message');
  expect(lines.map((row) => row.getAttribute('data-seq'))).toEqual(['4', '6', '7']);
});

test('people are their own section, plumbing folds under agents with readable names', async () => {
  answer([room()], [], {
    who: {
      you: 'operator',
      seats: [
        seat({ name: 'operator', id: 'operator', kind: 'operator', box: 'box1' }),
        seat({ name: 'sam', id: 'sam', kind: 'operator', box: '' }),
        seat({ name: 'letibot@box1', id: 'cc@box1', seat_id: 'box1/cc-1' }),
        seat({
          name: '…c0de@box1',
          id: 's-room-box1-c0de',
          seat_id: 'box1/s-room-box1-c0de',
          kind: 'session',
        }),
        seat({
          name: '4242-project-ab12-digest@box1',
          id: 's-2',
          seat_id: 'box1/s-2',
          kind: 'session',
          label: '4242-project-ab12-digest',
        }),
        seat({ name: 'lost', id: 's-9', seat_id: '', box: '' }),
      ],
    },
  });
  renderPanel();

  const people = await screen.findByTestId('letibot-people');
  expect(
    within(people)
      .getAllByTestId('letibot-seat-row')
      .map((r) => r.getAttribute('data-seat')),
  ).toEqual(['sam']);
  const agents = screen.getByTestId('letibot-agents');
  expect(screen.getByTestId('letibot-agents-heading')).toHaveTextContent('Agents');
  expect(
    within(agents)
      .getAllByTestId('letibot-seat-row')
      .map((r) => r.getAttribute('data-seat')),
  ).toEqual(['letibot@box1']);
  expect(screen.getByTestId('letibot-agents-box')).toHaveTextContent('unknown box - 1 seat');
  const infra = screen.getByTestId('letibot-agents-infra');
  expect(infra).toHaveTextContent('Infrastructure - 2 seats');
  fireEvent.click(within(infra).getByRole('button', { expanded: false }));
  const rows = within(infra).getAllByTestId('letibot-seat-row');
  expect(rows.map((r) => r.getAttribute('data-seat'))).toEqual([
    '…c0de@box1',
    '4242-project-ab12-digest@box1',
  ]);
  expect(rows[0]).toHaveTextContent('room coordinator on box1');
  expect(rows[1]).toHaveTextContent('project digest #4242 on box1');
  /* Nobody messages plumbing. */
  expect(within(infra).queryByTestId('letibot-seat-message')).toBeNull();
});

test('an older head without a seat list keeps the rooms and drops the people', async () => {
  answer([room()], [], { who: null });
  renderPanel();
  await screen.findByTestId('letibot-room-row');
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith(expect.stringContaining('/rooms/who')));
  expect(screen.queryByTestId('letibot-people')).toBeNull();
  expect(screen.queryByTestId('letibot-agents')).toBeNull();
});

test('a pushed line that names its room is filed into the open room without reading the room again', async () => {
  answer([room()], [line({ seq: 1 })]);
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  await screen.findAllByTestId('letibot-room-message');

  const reads = () =>
    mockGet.mock.calls.filter(([url]) => String(url).includes(`/rooms/${ROOM}/messages`)).length;
  const before = reads();
  const onEvent = mockRoomEvents.mock.calls[mockRoomEvents.mock.calls.length - 1]?.[2] as (
    events: unknown[],
  ) => void;
  onEvent([
    { event: 'message', data: { ...line({ seq: 2, text: 'pushed in' }), room: ROOM } },
    { event: 'message', data: { ...line({ seq: 3, text: 'not this room' }), room: 'project/x' } },
  ]);

  expect(await screen.findByText('pushed in')).toBeInTheDocument();
  expect(screen.queryByText('not this room')).toBeNull();
  expect(screen.getAllByTestId('letibot-room-message')).toHaveLength(2);
  expect(reads()).toBe(before);
});

test('the head keeps the marks: the list counts from them, a view acks, old browser marks move over once', async () => {
  const now = Math.floor(Date.now() / 1000);
  localStorage.setItem('letibot-rooms-read:letibot', JSON.stringify({ host: 41, 'dm:': 2 }));
  answer(
    [room({ last_seq: 300, last_ts: now, unread: 500, unread_since_read: 3, read_seq: 297 })],
    [line({ seq: 300 })],
    { marks: { host: 297 } },
  );
  mockPost.mockImplementation((_url: string, body: { marks?: Record<string, number> }) =>
    Promise.resolve({ marks: { host: 297, ...(body?.marks ?? {}) } }),
  );
  renderPanel();

  const row = await screen.findByTestId('letibot-room-row');
  expect(within(row).getByTestId('letibot-room-unread')).toHaveTextContent('3');
  /* The head counts from what it keeps, so the list asks with no marks of this browser's. */
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith(letibotRoomsUrl('letibot')));
  /* This browser's marks are sent once; the head keeps the later of each. */
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/rooms/read'), {
      endpoint: 'letibot',
      marks: { host: 41, 'dm:': 2 },
    }),
  );
  expect(localStorage.getItem('letibot-rooms-read-migrated:letibot')).toBe('1');

  mockPost.mockClear();
  fireEvent.click(within(row).getByRole('button'));
  await screen.findAllByTestId('letibot-room-message');
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/rooms/read'), {
      endpoint: 'letibot',
      marks: { host: 300 },
    }),
  );
});

test('a session seat whose handle is its id reads by its title, else as untitled on its box', async () => {
  answer([room()], [], {
    who: {
      you: 'operator',
      seats: [
        seat({ name: 's-8c1d@box1', id: 'box1/s-8c1d', kind: 'session', label: '' }),
        seat({ name: 's-a1b2@box1', id: 'box1/s-a1b2', kind: 'session', label: 'rooms fix' }),
      ],
    },
  });
  renderPanel();

  const seats = await screen.findAllByTestId('letibot-seat-row');
  const byName = (name: string) => seats.find((r) => r.getAttribute('data-seat') === name)!;
  expect(byName('s-8c1d@box1')).toHaveTextContent('Untitled session on box1');
  expect(byName('s-8c1d@box1')).not.toHaveTextContent('s-8c1d@box1');
  expect(byName('s-a1b2@box1')).toHaveTextContent('rooms fix');
  expect(within(byName('s-a1b2@box1')).getByTestId('letibot-seat-message')).toBeInTheDocument();
});

test('the operator reads their own lines as You', async () => {
  answer([room()], [line({ seq: 5, author: 'operator', kind: 'operator', text: 'mine' })]);
  renderPanel();

  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  const author = await screen.findByTestId('letibot-room-author');
  expect(author).toHaveTextContent(/^You$/);
});

test('a line is markdown with emoji and mentions, and a click shows its details', async () => {
  answer(
    [room()],
    [
      line({
        seq: 3,
        text: 'steps:\n\n1. build\n2. `gate`\n\nthanks @operator :heart:',
        say: 'ask',
        refs: [{ kind: 'evidence', id: '24f7b60c0' }],
      }),
    ],
    { who: { you: 'operator', seats: [] } },
  );
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));

  const text = await screen.findByTestId('letibot-room-text');
  expect(text.querySelectorAll('ol li')).toHaveLength(2);
  expect(text.querySelector('code')).toHaveTextContent('gate');
  expect(text).toHaveTextContent('❤️');
  expect(text).not.toHaveTextContent(':heart:');
  const mention = text.querySelector('[data-mention="operator"]');
  expect(mention).toHaveAttribute('data-me', 'true');

  expect(screen.queryByTestId('letibot-room-details')).toBeNull();
  fireEvent.click(text.querySelector('li') as HTMLElement);
  const details = screen.getByTestId('letibot-room-details');
  expect(details).toHaveTextContent('#3');
  expect(details).toHaveTextContent('ask');
  expect(details).toHaveTextContent('evidence 24f7b60c0');
});

test('a dm names its peer with presence and never says who a line is to', async () => {
  answer([room()], [], {
    who: {
      you: 'operator',
      seats: [seat({ name: 'letibot@box1', state: 'rate_limited', can_act: false })],
    },
    dms: [
      line({ seq: 4, author: 'letibot@box1', to: 'operator', text: 'on it' }),
      line({ seq: 5, author: 'operator', kind: 'operator', to: 'letibot@box1', text: 'thanks' }),
    ],
  });
  getDefaultStore().set(letibotOpenRoomAtom, { room: 'dm', thread: null, peer: 'letibot@box1' });
  renderPanel();

  const header = await screen.findByTestId('letibot-room-header');
  /* Presence arrives with `who`, after the header is drawn. */
  await waitFor(() => expect(header).toHaveAttribute('data-presence', 'held'));
  expect(header).toHaveTextContent('letibot');
  expect(header).toHaveTextContent('held');
  expect(within(header).getByTestId('letibot-room-agent-badge')).toBeInTheDocument();
  await screen.findAllByTestId('letibot-room-message');
  expect(screen.queryByTestId('letibot-room-to')).toBeNull();
  const groups = screen.getAllByTestId('letibot-room-group');
  expect(groups.map((g) => g.getAttribute('data-own'))).toEqual([null, 'true']);
  expect(screen.getByTestId('letibot-room-input')).toHaveAttribute(
    'placeholder',
    'Message letibot',
  );
});

test('a group room shows members, a facepile, day separators and a reply quote', async () => {
  const day1 = new Date(2026, 11, 22, 11, 4).getTime() / 1000;
  const day2 = new Date(2026, 11, 23, 22, 1).getTime() / 1000;
  answer(
    [room({ members: 5 })],
    [
      line({ seq: 1, ts: day1, author: 'alex', kind: 'operator', text: 'who is cooking' }),
      line({ seq: 2, ts: day2, author: 'sam', kind: 'operator', text: 'me', thread: 1 }),
      line({ seq: 3, ts: day2 + 30, author: 'helper@box1', to: 'alex', text: 'for alex' }),
    ],
    { who: { you: 'operator', seats: [] } },
  );
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));

  await screen.findAllByTestId('letibot-room-message');
  expect(screen.getByTestId('letibot-room-header-detail')).toHaveTextContent('5 members');
  expect(
    within(screen.getByTestId('letibot-room-facepile')).getAllByTestId('letibot-room-avatar'),
  ).toHaveLength(3);
  expect(screen.getAllByTestId('letibot-room-day').map((d) => d.getAttribute('data-day'))).toEqual([
    '2026-12-22',
    '2026-12-23',
  ]);
  expect(screen.getByTestId('letibot-room-reply-to')).toHaveTextContent('alex: who is cooking');
  expect(screen.getByTestId('letibot-room-to')).toHaveTextContent('to alex');
  /* People carry no badge; the agent does. */
  expect(screen.getAllByTestId('letibot-room-agent-badge')).toHaveLength(1);
  const times = screen
    .getAllByTestId('letibot-room-group')
    .map((g) => g.querySelector('time')?.textContent);
  expect(times).toEqual(['11:04', '22:01', '22:01']);
});

test('typing a shortcode offers its emoji and Enter takes it', async () => {
  answer([room()], [], { who: { you: 'operator', seats: [] } });
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  const input = await screen.findByTestId('letibot-room-input');
  fireEvent.change(input, { target: { value: 'love :hea', selectionStart: 9 } });
  const options = await screen.findAllByTestId('letibot-room-emoji-option');
  expect(options[0]).toHaveAttribute('data-code', 'heart');
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(input).toHaveValue('love ❤️ ');
  expect(screen.queryByTestId('letibot-room-emoji')).toBeNull();
  expect(mockPost).not.toHaveBeenCalled();
});
