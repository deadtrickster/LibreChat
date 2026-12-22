import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getDefaultStore } from 'jotai';
import type { LetibotRoom, LetibotRoomMessage } from '~/data-provider/Letibot/rooms';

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

/** One mock for both reads: the list answers the list, every path with `messages` answers a room. */
function answer(rooms: LetibotRoom[], messages: LetibotRoomMessage[]) {
  mockGet.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/messages')
        ? { messages, last_seq: messages[messages.length - 1]?.seq ?? 0 }
        : { rooms },
    ),
  );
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
  expect(rows[0]).toHaveTextContent('writer@box2');
  expect(rows[0]).toHaveTextContent('session');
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

test('reading older widens the window it was given', async () => {
  const filled = Array.from({ length: 50 }, (_, index) => line({ seq: index + 1 }));
  answer([room()], filled);
  renderPanel();
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));

  fireEvent.click(await screen.findByTestId('letibot-room-older'));
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(
      letibotRoomMessagesUrl('letibot', ROOM, { last: 100, thread: null }),
    ),
  );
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
  expect(mockRoomEvents).toHaveBeenCalledWith('letibot', true, expect.any(Function));
});

test('with no letibot endpoint there is nothing to read and nothing is asked', async () => {
  mockEndpoint.mockReturnValue('');
  renderPanel();
  await waitFor(() => expect(mockRoomEvents).toHaveBeenCalledWith('', true, expect.any(Function)));
  expect(mockGet).not.toHaveBeenCalled();
  expect(screen.getByTestId('letibot-rooms-panel')).toBeInTheDocument();
});
