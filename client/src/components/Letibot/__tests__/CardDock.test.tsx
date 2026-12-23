import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import type { LetibotHeadCard } from 'librechat-data-provider';

const mockGet = jest.fn();
const mockPost = jest.fn();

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

import LetibotCardDock from '../CardDock';
import { letibotCardsCollapsedKey, letibotCardsHiddenKey } from '../storage';

const card = (req_id: string, over: Partial<LetibotHeadCard> = {}): LetibotHeadCard => ({
  req_id,
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which database?',
  choices: [
    { index: 1, label: 'postgres' },
    { index: 2, label: 'sqlite' },
  ],
  free_reply: true,
  created_ms: 1734567890000,
  ...over,
});

let cards: LetibotHeadCard[] = [];

type DockProps = React.ComponentProps<typeof LetibotCardDock>;

function renderDock(props: Partial<DockProps> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (next: Partial<DockProps>) => (
    <QueryClientProvider client={client}>
      <LetibotCardDock
        conversationId="c-1"
        endpoint="letibot"
        model="session@host"
        {...props}
        {...next}
      />
    </QueryClientProvider>
  );
  const result = render(view({}));
  return { ...result, client, update: (next: Partial<DockProps>) => result.rerender(view(next)) };
}

beforeEach(() => {
  cards = [card('req-1'), card('req-2', { title: 'Second card', body: 'Pick one' })];
  localStorage.clear();
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/api/letibot/cards?')) {
      return Promise.resolve({ cards });
    }
    return Promise.resolve({ total: 0, conversations: [] });
  });
  mockPost.mockImplementation((url: string, payload: { req_id: string }) => {
    cards = cards.filter((entry) => entry.req_id !== payload.req_id);
    return Promise.resolve(url.includes('/cards/secret') ? { accepted: true } : { answered: true });
  });
});

test('collapsing folds the dock to one line, names what waits, and answers nothing', async () => {
  const dock = renderDock();
  await screen.findByTestId('letibot-card-dock');

  fireEvent.click(screen.getByTestId('letibot-card-collapse'));

  const folded = await screen.findByTestId('letibot-card-dock');
  expect(folded).toHaveAttribute('data-collapsed', 'true');
  expect(folded).toHaveAttribute('data-count', '2');
  expect(screen.getByTestId('letibot-card-expand')).toHaveTextContent('2 cards');
  expect(screen.getByTestId('letibot-card-expand')).toHaveTextContent(
    'The session asks a question',
  );
  /* The card is out of the way: folded, nothing on screen can answer it. */
  expect(screen.queryByTestId('letibot-choice-1')).toBeNull();
  expect(screen.queryByTestId('letibot-card-reply-send')).toBeNull();
  expect(localStorage.getItem(letibotCardsCollapsedKey('c-1'))).toBe('1');
  expect(mockPost).not.toHaveBeenCalled();

  fireEvent.click(screen.getByTestId('letibot-card-expand'));
  await waitFor(() => expect(screen.getByTestId('letibot-choice-1')).toBeInTheDocument());
  expect(screen.queryByTestId('letibot-card-expand')).toBeNull();
  expect(localStorage.getItem(letibotCardsCollapsedKey('c-1'))).toBeNull();
  expect(mockPost).not.toHaveBeenCalled();
  dock.unmount();
});

test('a fold is remembered across a remount, for that conversation only', async () => {
  const first = renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.click(screen.getByTestId('letibot-card-collapse'));
  first.unmount();

  /* The same conversation is still one line, with the card behind it off screen. */
  renderDock();
  await waitFor(() => expect(screen.getByTestId('letibot-card-expand')).toBeInTheDocument());
  expect(screen.getByTestId('letibot-card-dock')).toHaveAttribute('data-collapsed', 'true');
  expect(screen.queryByTestId('letibot-choice-1')).toBeNull();

  /* Another conversation is not folded by it. */
  renderDock({ conversationId: 'c-2' });
  await waitFor(() => expect(screen.getByTestId('letibot-choice-1')).toBeInTheDocument());
});

test('hiding the dock gives the pill, and the pill opens the cards instead of folding', async () => {
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.click(screen.getByTestId('letibot-card-collapse'));
  fireEvent.click(screen.getByTestId('letibot-card-expand'));
  await waitFor(() => expect(screen.getByTestId('letibot-choice-1')).toBeInTheDocument());
  fireEvent.click(screen.getByTestId('letibot-card-hide'));

  const pill = await screen.findByTestId('letibot-card-pill');
  expect(pill).toHaveTextContent('2 cards');
  expect(localStorage.getItem(letibotCardsHiddenKey('c-1'))).toBe('1');
  expect(localStorage.getItem(letibotCardsCollapsedKey('c-1'))).toBeNull();

  fireEvent.click(pill);
  await waitFor(() => expect(screen.getByTestId('letibot-choice-1')).toBeInTheDocument());
});

test('shows one card at a time and arrows and digits address exactly that card', async () => {
  renderDock();
  const dock = await screen.findByTestId('letibot-card-dock');
  expect(screen.getByTestId('letibot-card-count')).toHaveTextContent('1 of 2');
  expect(dock).toHaveAttribute('data-req-id', 'req-1');

  fireEvent.click(screen.getByTestId('letibot-card-next'));
  expect(screen.getByTestId('letibot-card-count')).toHaveTextContent('2 of 2');
  expect(dock).toHaveAttribute('data-req-id', 'req-2');
  expect(dock).toHaveTextContent('Second card');

  fireEvent.keyDown(dock, { key: 'ArrowLeft' });
  expect(screen.getByTestId('letibot-card-count')).toHaveTextContent('1 of 2');

  fireEvent.keyDown(dock, { key: '2' });
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/answer'), {
      endpoint: 'letibot',
      model: 'session@host',
      req_id: 'req-1',
      conversation_id: 'c-1',
      choice: 2,
    }),
  );
  expect(mockGet).toHaveBeenCalledWith(expect.stringContaining('model=session%40host'));
});

test('answering a card posts its req_id and the other card stays', async () => {
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.click(screen.getByTestId('letibot-choice-1'));

  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/answer'), {
      endpoint: 'letibot',
      model: 'session@host',
      req_id: 'req-1',
      conversation_id: 'c-1',
      choice: 1,
    }),
  );
  await waitFor(() =>
    expect(screen.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', 'req-2'),
  );
  expect(screen.getByTestId('letibot-card-count')).toHaveTextContent('1 of 1');
});

test('a free reply is typed inside the card, not in the composer', async () => {
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  const input = screen.getByTestId('letibot-card-reply-input');
  fireEvent.change(input, { target: { value: 'use sqlite please' } });
  fireEvent.keyDown(input, { key: 'Enter' });

  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/answer'), {
      endpoint: 'letibot',
      model: 'session@host',
      req_id: 'req-1',
      conversation_id: 'c-1',
      text: 'use sqlite please',
    }),
  );
});

test('an answer outside a generation refetches the messages, so the card line settles', async () => {
  const invalidate = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  invalidate.mockClear();
  fireEvent.click(screen.getByTestId('letibot-choice-1'));

  await waitFor(() => expect(invalidate).toHaveBeenCalledWith([QueryKeys.messages, 'c-1']));
  invalidate.mockRestore();
});

test('an answer during a generation leaves the streaming messages alone', async () => {
  const invalidate = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
  renderDock({ generationActive: true });
  await screen.findByTestId('letibot-card-dock');
  invalidate.mockClear();
  fireEvent.click(screen.getByTestId('letibot-choice-1'));

  await waitFor(() => expect(mockPost).toHaveBeenCalled());
  expect(invalidate).not.toHaveBeenCalledWith([QueryKeys.messages, 'c-1']);
  invalidate.mockRestore();
});

test('a stale answer leaves the dock', async () => {
  mockPost.mockImplementation((_url: string, payload: { req_id: string }) => {
    cards = cards.filter((entry) => entry.req_id !== payload.req_id);
    return Promise.reject({ response: { status: 409 } });
  });
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.click(screen.getByTestId('letibot-choice-1'));

  await waitFor(() =>
    expect(screen.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', 'req-2'),
  );
  expect(screen.getByTestId('letibot-card-count')).toHaveTextContent('1 of 1');
  expect(screen.queryByTestId('letibot-card-error')).toBeNull();
});

test('hiding collapses the dock to a pill remembered for this conversation', async () => {
  const first = renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.click(screen.getByTestId('letibot-card-hide'));

  expect(screen.queryByTestId('letibot-card-dock')).toBeNull();
  expect(screen.getByTestId('letibot-card-pill')).toHaveTextContent('2 cards');
  expect(localStorage.getItem(letibotCardsHiddenKey('c-1'))).toBe('1');
  first.unmount();

  renderDock();
  const pill = await screen.findByTestId('letibot-card-pill');
  expect(pill).toBeInTheDocument();
  fireEvent.click(pill);
  expect(await screen.findByTestId('letibot-card-dock')).toBeInTheDocument();
  expect(localStorage.getItem(letibotCardsHiddenKey('c-1'))).toBeNull();
});

test('a conversation on another endpoint shows no dock and asks for nothing', async () => {
  renderDock({ endpoint: 'Mock', model: 'mock-chat' });
  expect(screen.queryByTestId('letibot-card-dock')).toBeNull();
  expect(mockGet).not.toHaveBeenCalled();
});

test('a card the session raises inside a turn is listed once the turn ends', async () => {
  cards = [];
  const dock = renderDock({ generationActive: true });
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards?')),
  );
  expect(screen.queryByTestId('letibot-card-dock')).toBeNull();

  cards = [card('req-late')];
  dock.update({ generationActive: false });
  expect(await screen.findByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', 'req-late');
});

test('a board card shows the seat in its title and the row above it', async () => {
  cards = [
    card('seat-ask:1', {
      title: 'Board question from sam@box1',
      owner: 'board',
      seat: 'sam@box1',
      board_row: 'Ship the card dock',
    }),
  ];
  renderDock();
  const dock = await screen.findByTestId('letibot-card-dock');
  const marker = screen.getByTestId('letibot-card-board');
  expect(marker).toHaveTextContent('On the board · Ship the card dock');
  expect(marker).toHaveAttribute('title', 'On the board · Ship the card dock');
  expect(marker).toHaveClass('truncate');
  const title = screen.getByTestId('letibot-card-title');
  expect(title).toHaveTextContent('Board question from sam@box1');
  expect(title).toHaveClass('line-clamp-2');
  expect(title).not.toHaveClass('truncate');
  expect(screen.getByRole('region', { name: /On the board · Ship the card dock/ })).toBe(dock);
});

test('a raw seat id is never shown: the title names its box instead', async () => {
  cards = [
    card('seat-ask:2', {
      title: 'Board question from box1/cc-1b2c3d4e-0000-4000-8000-000000000001',
      owner: 'board',
      seat: 'box1/cc-1b2c3d4e-0000-4000-8000-000000000001',
      board_row: 'Ship the card dock',
    }),
  ];
  renderDock();
  const title = await screen.findByTestId('letibot-card-title');
  expect(title).toHaveTextContent('Board question from a seat on box1');
  expect(title).not.toHaveTextContent('cc-1b2c3d4e');
  expect(screen.getByTestId('letibot-card-board')).toHaveTextContent(
    'On the board · Ship the card dock',
  );
});

test('a board card with no row omits the quiet line', async () => {
  cards = [card('seat-ask:4', { owner: 'board', seat: 'sam@box1' })];
  renderDock();
  const title = await screen.findByTestId('letibot-card-title');
  expect(title).toHaveTextContent('Board question from sam@box1');
  expect(screen.queryByTestId('letibot-card-board')).toBeNull();
});

test('an own card carries no board marker and keeps its title', async () => {
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  expect(screen.queryByTestId('letibot-card-board')).toBeNull();
  const title = screen.getByTestId('letibot-card-title');
  expect(title).toHaveTextContent('The session asks a question');
  expect(title).toHaveClass('truncate');
  expect(title).not.toHaveClass('line-clamp-2');
  expect(screen.getByRole('region', { name: 'Waiting cards' })).toBeInTheDocument();
});

test('a board card is answered by its own option with its req_id', async () => {
  cards = [
    card('seat-ask:3', { owner: 'board', seat: 'sam@box1', board_row: 'Ship the card dock' }),
    card('q-2'),
  ];
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.click(screen.getByTestId('letibot-choice-1'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/answer'), {
      endpoint: 'letibot',
      model: 'session@host',
      req_id: 'seat-ask:3',
      conversation_id: 'c-1',
      choice: 1,
    }),
  );
  await waitFor(() =>
    expect(screen.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', 'q-2'),
  );
});

/** A card that asks for a value: the answer is forwarded and kept nowhere. */
const SECRET: LetibotHeadCard = {
  req_id: 'secret-1',
  kind: 'sudo',
  title: 'Password requested by box1',
  body: 'sudo systemctl restart example.service (box1)',
  choices: [],
  free_reply: false,
  masked: true,
  created_ms: 1734567890000,
};
/** A stand-in for a real secret: exactly one request may carry it, and nothing may keep it. */
const SENTINEL = 'sentinel-only-value-7f3a9c';

/** Everything the dock sent, one line per request: what left the browser. */
const everyRequest = (): string[] =>
  [...mockGet.mock.calls, ...mockPost.mock.calls].map((call) =>
    call.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '),
  );
const carrying = (needle: string): string[] =>
  everyRequest().filter((line) => line.includes(needle));

test('a sudo card shows a lock, the command in monospace, and a masked field', async () => {
  cards = [SECRET];
  renderDock();
  const dock = await screen.findByTestId('letibot-card-dock');
  const field = screen.getByTestId('letibot-secret-input');
  expect(field).toHaveAttribute('type', 'password');
  expect(field).toHaveAttribute('autocomplete', 'new-password');
  expect(field).toHaveAttribute('spellcheck', 'false');
  expect(field).toHaveAttribute('autocapitalize', 'off');
  expect(screen.getByTestId('letibot-card-body')).toHaveClass('font-mono');
  expect(dock.querySelector('svg.lucide-lock, svg.lucide-key-round')).not.toBeNull();
  /* Nothing is sent on its own: Send waits for a value, Cancel is always there. */
  expect(screen.getByTestId('letibot-secret-send')).toBeDisabled();
  expect(screen.getByTestId('letibot-secret-cancel')).toBeEnabled();
  fireEvent.change(field, { target: { value: 'p' } });
  expect(screen.getByTestId('letibot-secret-send')).toBeEnabled();
  expect(screen.queryByTestId('letibot-card-reply-input')).not.toBeInTheDocument();
});

test('the eye toggle reveals the value and hides it again, and says which it did', async () => {
  cards = [SECRET];
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  const field = screen.getByTestId('letibot-secret-input');
  const toggle = screen.getByTestId('letibot-secret-toggle');
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  fireEvent.change(field, { target: { value: SENTINEL } });
  fireEvent.click(toggle);
  expect(field).toHaveAttribute('type', 'text');
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(field).toHaveValue(SENTINEL);
  fireEvent.click(toggle);
  expect(field).toHaveAttribute('type', 'password');
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

test('Send posts the value to the secret route once, and the field empties', async () => {
  cards = [SECRET, card('req-2')];
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.change(screen.getByTestId('letibot-secret-input'), { target: { value: SENTINEL } });
  fireEvent.keyDown(screen.getByTestId('letibot-secret-input'), { key: 'Enter' });
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/secret'), {
      endpoint: 'letibot',
      model: 'session@host',
      req_id: 'secret-1',
      value: SENTINEL,
    }),
  );
  expect(carrying(SENTINEL)).toHaveLength(1);
  await waitFor(() =>
    expect(screen.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', 'req-2'),
  );
});

test('the field is empty after a refused answer, not only after an accepted one', async () => {
  cards = [SECRET];
  mockPost.mockRejectedValueOnce({ response: { status: 500, data: { error: 'head is down' } } });
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  const field = screen.getByTestId('letibot-secret-input');
  fireEvent.change(field, { target: { value: SENTINEL } });
  fireEvent.click(screen.getByTestId('letibot-secret-send'));
  await waitFor(() => expect(field).toHaveValue(''));
  expect(screen.getByTestId('letibot-card-error')).toHaveTextContent('head is down');
});

test('a request that stopped waiting says so in words', async () => {
  cards = [SECRET];
  mockPost.mockRejectedValueOnce({ response: { status: 404, data: { error: 'stale' } } });
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.change(screen.getByTestId('letibot-secret-input'), { target: { value: SENTINEL } });
  fireEvent.click(screen.getByTestId('letibot-secret-send'));
  await waitFor(() =>
    expect(screen.getByTestId('letibot-card-error')).toHaveTextContent(
      'This request is no longer waiting',
    ),
  );
});

test('Cancel refuses, and no value is ever sent', async () => {
  cards = [SECRET];
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.change(screen.getByTestId('letibot-secret-input'), { target: { value: SENTINEL } });
  fireEvent.click(screen.getByTestId('letibot-secret-cancel'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/secret'), {
      endpoint: 'letibot',
      model: 'session@host',
      req_id: 'secret-1',
      refuse: true,
    }),
  );
  expect(carrying(SENTINEL)).toEqual([]);
});

test('the value is cleared when the card changes and when the dock unmounts', async () => {
  cards = [SECRET, { ...SECRET, req_id: 'secret-2' }];
  const { unmount } = renderDock();
  await screen.findByTestId('letibot-card-dock');
  const first = screen.getByTestId('letibot-secret-input');
  fireEvent.change(first, { target: { value: SENTINEL } });
  expect(first).toHaveValue(SENTINEL);

  fireEvent.click(screen.getByTestId('letibot-card-next'));
  expect(screen.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', 'secret-2');
  expect(screen.getByTestId('letibot-secret-input')).toHaveValue('');

  fireEvent.change(screen.getByTestId('letibot-secret-input'), { target: { value: SENTINEL } });
  const last = screen.getByTestId<HTMLInputElement>('letibot-secret-input');
  unmount();
  expect(last.value).toBe('');
});

test('a text card is a plain field answered the same way, with nothing hidden', async () => {
  cards = [{ ...SECRET, kind: 'text', title: 'Name the branch', masked: false }];
  renderDock();
  await screen.findByTestId('letibot-card-dock');
  const field = screen.getByTestId('letibot-secret-input');
  expect(field).toHaveAttribute('type', 'text');
  expect(screen.queryByTestId('letibot-secret-toggle')).not.toBeInTheDocument();
  fireEvent.change(field, { target: { value: 'release-3' } });
  fireEvent.click(screen.getByTestId('letibot-secret-send'));
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/secret'), {
      endpoint: 'letibot',
      model: 'session@host',
      req_id: 'secret-1',
      value: 'release-3',
    }),
  );
});

test('nothing typed into a value field is kept by the browser', async () => {
  cards = [SECRET];
  const { unmount } = renderDock();
  await screen.findByTestId('letibot-card-dock');
  fireEvent.change(screen.getByTestId('letibot-secret-input'), { target: { value: SENTINEL } });
  fireEvent.click(screen.getByTestId('letibot-secret-send'));
  await waitFor(() => expect(mockPost).toHaveBeenCalled());
  unmount();
  for (const store of [localStorage, sessionStorage]) {
    const kept = Object.keys(store).map((key) => `${key}=${String(store.getItem(key))}`);
    expect(kept.join('\n')).not.toContain(SENTINEL);
  }
});

/** The composer sits above the dock in the same DOM branch, so a keystroke in a card field stops
 * there: the composer keeps its draft, and a value never becomes a prompt. */
test('Enter in a value field sends the value and reaches neither the composer nor the chat', async () => {
  cards = [SECRET];
  const composerKeys: string[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <div data-testid="composer-frame" onKeyDown={() => composerKeys.push('keydown')}>
      <QueryClientProvider client={client}>
        <LetibotCardDock conversationId="c-1" endpoint="letibot" model="session@host" />
      </QueryClientProvider>
    </div>,
  );
  const field = await screen.findByTestId('letibot-secret-input');
  fireEvent.change(field, { target: { value: SENTINEL } });
  fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/secret'), {
      endpoint: 'letibot',
      model: 'session@host',
      req_id: 'secret-1',
      value: SENTINEL,
    }),
  );
  expect(composerKeys).toEqual([]);
  /* The secret route is the only one a value travels: not the composer's, not the chat's. */
  expect(mockPost.mock.calls.filter((call) => !String(call[0]).includes('/cards/secret'))).toEqual(
    [],
  );
});

test('typing a value is never a choice: digits and Enter outside the field answer nothing', async () => {
  cards = [SECRET];
  renderDock();
  const dock = await screen.findByTestId('letibot-card-dock');
  const field = screen.getByTestId('letibot-secret-input');
  fireEvent.change(field, { target: { value: '12' } });
  fireEvent.keyDown(field, { key: '1' });
  fireEvent.keyDown(dock, { key: 'Enter' });
  expect(mockPost).not.toHaveBeenCalled();
  expect(screen.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', 'secret-1');
});

test('an answer whose turn is still running starts the follow-on stream', async () => {
  const onFollow = jest.fn();
  mockPost.mockImplementation((_url: string, payload: { req_id: string }) => {
    cards = cards.filter((entry) => entry.req_id !== payload.req_id);
    return Promise.resolve({ answered: true, follow: true });
  });
  renderDock({ onFollow });
  await screen.findByTestId('letibot-card-dock');
  fireEvent.click(screen.getByTestId('letibot-choice-1'));

  await waitFor(() => expect(onFollow).toHaveBeenCalledTimes(1));
});

test('an answer the session did not unblock starts no follow-on stream', async () => {
  const onFollow = jest.fn();
  renderDock({ onFollow });
  await screen.findByTestId('letibot-card-dock');
  fireEvent.click(screen.getByTestId('letibot-choice-1'));

  await waitFor(() =>
    expect(screen.getByTestId('letibot-card-dock')).toHaveAttribute('data-req-id', 'req-2'),
  );
  expect(onFollow).not.toHaveBeenCalled();
});
