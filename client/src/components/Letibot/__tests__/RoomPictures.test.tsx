import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getDefaultStore } from 'jotai';
import type {
  LetibotRoom,
  LetibotRoomAttachment,
  LetibotRoomMessage,
} from '~/data-provider/Letibot/rooms';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockUpload = jest.fn();
const mockBytes = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args),
      postMultiPart: (...args: unknown[]) => mockUpload(...args),
      getResponse: (...args: unknown[]) => mockBytes(...args),
    },
  };
});

jest.mock('~/hooks/Letibot/useLetibotEndpoint', () => () => 'letibot');
jest.mock('~/hooks/Letibot/useLetibotRoomEvents', () => () => undefined);

/** The viewer is the app's own; here it says which picture it opened on. */
jest.mock('@librechat/chat/components', () => {
  const actual = jest.requireActual('@librechat/chat/components');
  return {
    ...actual,
    DialogImage: ({
      isOpen,
      items,
      index,
    }: {
      isOpen: boolean;
      items: { alt?: string }[];
      index: number;
    }) =>
      isOpen ? (
        <div role="dialog" data-testid="viewer" data-index={index}>
          {items.map((item) => item.alt).join(',')}
        </div>
      ) : null,
  };
});

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      const template = english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    },
  }),
}));

import LetibotRoomsPanel from '../Rooms/Panel';
import { letibotOpenRoomAtom } from '../Rooms/state';
import { letibotRoomBlobsUrl, letibotRoomPostUrl } from '~/data-provider/Letibot/rooms';

const ROOM = 'host';
const ID_A = 'a'.repeat(64);
const ID_B = 'b'.repeat(64);

function picture(id: string, name: string): LetibotRoomAttachment {
  return { id, mime: 'image/png', name, bytes: 120, w: 640, h: 480 };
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

function answer(messages: LetibotRoomMessage[]) {
  const rooms: LetibotRoom[] = [{ room: ROOM, members: 3, last_seq: 1, unread: 0 }];
  mockGet.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/messages')
        ? { messages, last_seq: messages[messages.length - 1]?.seq ?? 0 }
        : { rooms },
    ),
  );
}

function png(name: string, size = 120): File {
  return new File([new Uint8Array(size)], name, { type: 'image/png' });
}

async function openRoom() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LetibotRoomsPanel />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(ROOM) }));
  return screen.findByTestId('letibot-room-composer');
}

let urls = 0;
beforeAll(() => {
  Object.assign(URL, {
    createObjectURL: jest.fn(() => `blob:preview-${urls++}`),
    revokeObjectURL: jest.fn(),
  });
});

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockUpload.mockReset();
  mockBytes.mockReset();
  mockBytes.mockResolvedValue({ data: new Blob([new Uint8Array(4)], { type: 'image/png' }) });
  getDefaultStore().set(letibotOpenRoomAtom, null);
  localStorage.clear();
});

test('picked pictures are shown and uploaded at once, and the line names them when it is said', async () => {
  answer([line()]);
  mockUpload
    .mockResolvedValueOnce(picture(ID_A, 'one.png'))
    .mockResolvedValueOnce(picture(ID_B, 'two.png'));
  mockPost.mockResolvedValue({ seq: 2 });
  const composer = await openRoom();

  fireEvent.change(within(composer).getByTestId('letibot-room-file'), {
    target: { files: [png('one.png'), png('two.png')] },
  });
  const pending = within(composer).getAllByTestId('letibot-room-pending-picture');
  expect(pending).toHaveLength(2);
  expect(within(pending[0]).getByRole('img')).toHaveAttribute('alt', 'one.png');
  await waitFor(() =>
    expect(
      within(composer)
        .getAllByTestId('letibot-room-pending-picture')
        .map((p) => p.getAttribute('data-state')),
    ).toEqual(['ready', 'ready']),
  );
  expect(mockUpload).toHaveBeenCalledTimes(2);
  expect(mockUpload.mock.calls[0][0]).toBe(letibotRoomBlobsUrl('letibot'));
  const form = mockUpload.mock.calls[0][1] as FormData;
  expect((form.get('file') as File).name).toBe('one.png');

  /* A picture alone is a line: Send is on with no words. */
  const send = within(composer).getByTestId('letibot-room-send');
  expect(send).not.toBeDisabled();
  fireEvent.click(send);
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(letibotRoomPostUrl(ROOM), {
      endpoint: 'letibot',
      text: '',
      attachments: [
        { id: ID_A, name: 'one.png' },
        { id: ID_B, name: 'two.png' },
      ],
    }),
  );
  await waitFor(() =>
    expect(within(composer).queryAllByTestId('letibot-room-pending-picture')).toHaveLength(0),
  );
});

test('a pasted picture is attached, and a fifth one is refused with the room’s cap', async () => {
  answer([line()]);
  mockUpload.mockImplementation(() => Promise.resolve(picture(ID_A, 'x.png')));
  const composer = await openRoom();
  const field = within(composer).getByTestId('letibot-room-input');

  fireEvent.paste(field, { clipboardData: { files: [png('pasted.png')] } });
  expect(within(composer).getAllByTestId('letibot-room-pending-picture')).toHaveLength(1);

  fireEvent.change(within(composer).getByTestId('letibot-room-file'), {
    target: { files: [png('a.png'), png('b.png'), png('c.png'), png('d.png')] },
  });
  expect(within(composer).getAllByTestId('letibot-room-pending-picture')).toHaveLength(4);
  expect(within(composer).getByTestId('letibot-room-attach-notice')).toHaveTextContent(
    'A line carries at most 4 pictures.',
  );
  expect(within(composer).getByTestId('letibot-room-attach')).toBeDisabled();
  await waitFor(() => expect(mockUpload).toHaveBeenCalledTimes(4));
});

test('a picture the room refused says why, and nothing is sent until it is removed', async () => {
  answer([line()]);
  mockUpload.mockRejectedValue({
    response: { data: { error: { code: 'bad_mime', message: 'a room line carries pictures' } } },
  });
  const composer = await openRoom();
  fireEvent.change(within(composer).getByTestId('letibot-room-input'), {
    target: { value: 'look' },
  });
  fireEvent.change(within(composer).getByTestId('letibot-room-file'), {
    target: { files: [png('odd.png')] },
  });
  expect(await within(composer).findByTestId('letibot-room-upload-error')).toHaveTextContent(
    'odd.png did not upload: a room line carries pictures',
  );
  expect(within(composer).getByTestId('letibot-room-send')).toBeDisabled();
  fireEvent.click(within(composer).getByTestId('letibot-room-pending-remove'));
  expect(within(composer).getByTestId('letibot-room-send')).not.toBeDisabled();
});

test('a line with pictures draws them under its words, without the references, and opens them', async () => {
  answer([
    line({
      text: `two shots\n![one.png](blob:${ID_A})\n![two.png](blob:${ID_B})`,
      attachments: [picture(ID_A, 'one.png'), picture(ID_B, 'two.png')],
    }),
  ]);
  await openRoom();
  const row = (await screen.findAllByTestId('letibot-room-message'))[0];
  expect(row).toHaveTextContent('two shots');
  expect(row).not.toHaveTextContent('blob:');
  const thumbs = within(row).getAllByTestId('letibot-room-picture');
  expect(thumbs.map((t) => t.getAttribute('data-blob'))).toEqual([ID_A, ID_B]);
  await waitFor(() => expect(mockBytes).toHaveBeenCalledTimes(2));
  expect(mockBytes.mock.calls[0][0]).toContain(`/api/letibot/rooms/blobs/${ID_A}`);

  await act(async () => {
    fireEvent.click(thumbs[1]);
  });
  const viewer = screen.getByTestId('viewer');
  expect(viewer).toHaveAttribute('data-index', '1');
  expect(viewer).toHaveTextContent('one.png,two.png');
});
