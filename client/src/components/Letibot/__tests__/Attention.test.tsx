import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LetibotAttentionItem } from '~/data-provider/Letibot/attention';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockOpenSession = jest.fn();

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

jest.mock('~/hooks/Letibot/useLetibotEndpoint', () => () => 'letibot');
jest.mock('~/hooks/Letibot/useOpenLetibotSession', () => () => mockOpenSession);

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (key: string, options?: Record<string, unknown>) => {
      const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
      const plural =
        typeof options?.count === 'number'
          ? english[`${key}_${options.count === 1 ? 'one' : 'other'}`]
          : undefined;
      const template = plural ?? english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    },
  }),
}));

import LetibotAttentionPanel from '../Attention/Panel';
import { attentionCount, cardChoices, digestLines, waitedFor } from '../Attention/model';

const NOW = Date.now();

function item(over: Partial<LetibotAttentionItem> = {}): LetibotAttentionItem {
  return {
    kind: 'blocker',
    id: 'blocker:host:9',
    since_ms: NOW - 3 * 60_000,
    title: 'a@box is blocked',
    body: 'which port?',
    answer: 'room',
    seq: 9,
    room: 'host',
    author: 'a@box',
    ...over,
  };
}

const CARD = item({
  kind: 'card',
  id: 'card:q-7',
  title: 'Permission',
  body: 'write out.txt',
  answer: 'card',
  model: 'fix@box',
  from: 'fix',
  card: {
    req_id: 'q-7',
    kind: 'permission',
    free_reply: false,
    choices: [
      { index: 1, label: 'Allow once' },
      { index: 2, label: 'Allow always', kind: 'allow_always' },
      { index: 3, label: 'Deny' },
    ],
  },
});

function answer(items: LetibotAttentionItem[], digest: unknown = null) {
  mockGet.mockImplementation((url: string) =>
    url.includes('/attention')
      ? Promise.resolve({ items, errors: [], box: 'box', as_of_ms: NOW, digest })
      : Promise.reject(new Error(`unexpected ${url}`)),
  );
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LetibotAttentionPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockOpenSession.mockReset();
});

test('the model: count each item once, offer no allow-always rung, read ages and the digest', () => {
  expect(attentionCount([item(), item(), CARD])).toBe(2);
  expect(cardChoices(CARD).map((c) => c.index)).toEqual([1, 3]);
  expect(waitedFor(NOW, NOW - 30_000)).toBe('now');
  expect(waitedFor(NOW, NOW - 5 * 3_600_000)).toBe('5h');
  expect(waitedFor(NOW, 0)).toBe('');
  expect(digestLines('**Waiting (1)**\n- a\n\n- b')).toEqual([
    { heading: true, text: 'Waiting (1)' },
    { heading: false, text: '- a' },
    { heading: false, text: '- b' },
  ]);
});

test('lists what waits, oldest first, with its age and where it came from', async () => {
  answer([CARD, item()]);
  renderPanel();
  const rows = await screen.findAllByTestId('letibot-attention-item');
  expect(rows.map((r) => r.getAttribute('data-id'))).toEqual(['card:q-7', 'blocker:host:9']);
  expect(screen.getByTestId('letibot-attention-count')).toHaveTextContent('2');
  expect(within(rows[1]).getByTestId('letibot-attention-age')).toHaveTextContent('3m');
  expect(rows[1]).toHaveTextContent('a@box · host');
});

test('a card is answered by its own choice button, through the cards route', async () => {
  answer([CARD]);
  mockPost.mockResolvedValue({});
  renderPanel();
  const row = await screen.findByTestId('letibot-attention-item');
  const choices = within(row).getAllByTestId('letibot-attention-choice');
  expect(choices.map((c) => c.textContent)).toEqual(['Allow once', 'Deny']);
  fireEvent.click(choices[0]);
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/answer'), {
      endpoint: 'letibot',
      model: 'fix@box',
      req_id: 'q-7',
      choice: 1,
    }),
  );
});

test('a blocker is answered only by its own button, as a reply in its thread', async () => {
  answer([item()]);
  mockPost.mockResolvedValue({ seq: 10 });
  renderPanel();
  const row = await screen.findByTestId('letibot-attention-item');
  const send = within(row).getByTestId('letibot-attention-reply-send');
  expect(send).toBeDisabled();
  fireEvent.change(within(row).getByTestId('letibot-attention-reply-input'), {
    target: { value: '8531' },
  });
  fireEvent.click(send);
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(
      expect.stringContaining('/api/letibot/rooms/host/messages'),
      {
        endpoint: 'letibot',
        text: '8531',
        thread: 9,
      },
    ),
  );
});

test('a value card and a board row open their session instead of answering here', async () => {
  answer([
    item({
      kind: 'card',
      id: 'card:s-1',
      answer: 'card',
      model: 'fix@box',
      card: { req_id: 's-1', kind: 'sudo' },
    }),
    item({
      kind: 'notice',
      id: 'notice:x',
      answer: 'none',
      model: 'gate@box',
      title: 'gate',
      body: 'rate limited',
    }),
  ]);
  renderPanel();
  const rows = await screen.findAllByTestId('letibot-attention-item');
  expect(within(rows[0]).queryByTestId('letibot-attention-choice')).toBeNull();
  fireEvent.click(within(rows[0]).getByTestId('letibot-attention-open'));
  expect(mockOpenSession).toHaveBeenCalledWith({ model_id: 'fix@box' });
  expect(within(rows[1]).getByTestId('letibot-attention-open')).toHaveTextContent(
    'Open the session',
  );
});

test('the morning digest is pinned on top until it is unpinned', async () => {
  answer([], {
    id: 'd1',
    title: 'Morning digest: 1 failed',
    text: '**Failed (1)**\n- gate stopped',
    created: NOW,
  });
  mockPost.mockResolvedValue({ ok: true });
  renderPanel();
  const digest = await screen.findByTestId('letibot-attention-digest');
  expect(digest).toHaveTextContent('Morning digest: 1 failed');
  expect(digest).toHaveTextContent('- gate stopped');
  expect(screen.getByTestId('letibot-attention-empty')).toHaveTextContent(
    'Nothing is waiting on you.',
  );
  fireEvent.click(screen.getByTestId('letibot-attention-digest-dismiss'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/digest/dismiss'), {
      endpoint: 'letibot',
      id: 'd1',
    }),
  );
});

test('the digest shows each question once with its own buttons, repeats counted, DMs as a count', async () => {
  const board = item({
    kind: 'board',
    id: 'board:cc:1',
    title: 'Pick the port — the staging arango needs one before the gate',
    body: 'which port for staging?',
    answer: 'seat',
    seat: 'cc@box',
    seat_id: 'box/cc-1',
    options: ['8531', '8529'],
  });
  answer([CARD, board, item()], {
    id: 'd2',
    title: 'Morning digest: 2 waiting, 1 finished',
    text: '(plain)',
    created: NOW,
    sections: {
      waiting: [
        {
          id: 'card:q-7',
          kind: 'card',
          question: 'write out.txt',
          source: 'fix',
          context: '',
          since_ms: NOW - 60_000,
          options: [],
        },
        {
          id: 'board:cc:1',
          kind: 'board',
          question: 'which port for staging?',
          source: 'cc@box',
          context: 'Pick the port — the staging arango needs one before the gate',
          since_ms: 0,
          options: ['8531', '8529'],
        },
        {
          id: 'card:gone',
          kind: 'card',
          question: 'settled overnight?',
          source: 'fix',
          context: '',
          since_ms: 0,
          options: [],
        },
      ],
      failed: [],
      done: [{ text: 'letibot-artifacts finished', count: 4, detail: '' }],
      decisions: [],
      also: [],
      messages: { dm: 33, peers: ['letibot@box'], rooms: [{ room: 'host', count: 2 }] },
    },
  });
  mockPost.mockResolvedValue({ answered: true });
  renderPanel();
  const digest = await screen.findByTestId('letibot-attention-digest');
  const rows = await within(digest).findAllByTestId('letibot-digest-waiting');
  expect(rows).toHaveLength(3);
  expect(rows[0]).toHaveTextContent('write out.txt');
  expect(within(rows[0]).getAllByTestId('letibot-attention-choice')).toHaveLength(2);
  expect(rows[2]).toHaveAttribute('data-live', 'false');
  expect(within(rows[2]).getByTestId('letibot-digest-settled')).toBeInTheDocument();
  expect(within(digest).getByTestId('letibot-digest-done')).toHaveTextContent(
    'letibot-artifacts finishedx4',
  );
  expect(within(digest).getByTestId('letibot-digest-dms')).toHaveTextContent(
    '33 direct messages from letibot@box',
  );
  expect(digest).toHaveTextContent('2 mentions in host');
  /* Only what the digest does not already show is listed under it. */
  const listed = screen.getAllByTestId('letibot-attention-item');
  expect(listed.map((row) => row.getAttribute('data-id'))).toEqual(['blocker:host:9']);

  fireEvent.click(within(rows[1]).getAllByTestId('letibot-attention-choice')[1]);
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(
      expect.stringContaining('/api/letibot/seats/box%2Fcc-1/todos/answer'),
      expect.objectContaining({
        content: 'Pick the port — the staging arango needs one before the gate',
        question: 'which port for staging?',
        choice: 2,
      }),
    ),
  );
});

test('an older head says it has no list', async () => {
  mockGet.mockRejectedValue({
    response: { status: 404, data: { error: { code: 'no_attention', message: 'no list' } } },
  });
  renderPanel();
  expect(await screen.findByTestId('letibot-attention-empty')).toHaveTextContent(
    'This letibot head has no list yet',
  );
});
