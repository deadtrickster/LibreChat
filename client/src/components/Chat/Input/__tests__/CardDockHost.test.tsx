import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createStore, Provider } from 'jotai';
import { pendingApprovalActionFamily } from '@librechat/chat/react';
import { QueryKeys } from 'librechat-data-provider';
import type { Agents, LetibotHeadCard } from 'librechat-data-provider';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockSubmitAskAnswer = jest.fn();
const mockSubmitToolApproval = jest.fn();
const mockSetDecision = jest.fn();
const mockResetGrants = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args),
    },
    dataService: {
      ...actual.dataService,
      resetToolApprovalGrants: (...args: unknown[]) => mockResetGrants(...args),
    },
  };
});

jest.mock('~/components/Chat/Messages/Content/ApprovalContext', () => {
  const actual = jest.requireActual('~/components/Chat/Messages/Content/ApprovalContext');
  return {
    ...actual,
    useResumeSubmit: () => ({
      submitAskAnswer: (...args: unknown[]) => mockSubmitAskAnswer(...args),
      submitToolApproval: (...args: unknown[]) => mockSubmitToolApproval(...args),
    }),
    useApprovalContext: () => ({
      ...(actual.useApprovalContext ? actual.useApprovalContext() : {}),
      setDecision: (...args: unknown[]) => mockSetDecision(...args),
    }),
  };
});

import CardDockHost, { answersPrompt } from '../CardDockHost';
import { letibotCardsHiddenKey } from '~/components/Letibot/storage';
import { letibotPromptSentAtom } from '~/components/Letibot/state';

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

type DockProps = React.ComponentProps<typeof CardDockHost>;

/**
 * The dock as it stands after the person's send in `c-1`: the card that answers it opens. `sent:
 * false` is a visit with no send, where every card arrives folded.
 */
function renderDock(
  props: Partial<DockProps> = {},
  pending?: { conversationId: string; action: Agents.PendingAction },
  { sent = true }: { sent?: boolean } = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  if (sent) {
    store.set(letibotPromptSentAtom, { conversationId: 'c-1', at: Date.now() });
  }
  if (pending != null) {
    store.set(pendingApprovalActionFamily(pending.conversationId), pending.action);
  }
  const view = (next: Partial<DockProps>) => (
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <CardDockHost
          conversationId="c-1"
          endpoint="letibot"
          model="session@host"
          {...props}
          {...next}
        />
      </QueryClientProvider>
    </Provider>
  );
  const result = render(view({}));
  return {
    ...result,
    client,
    store,
    update: (next: Partial<DockProps>) => result.rerender(view(next)),
  };
}

beforeEach(() => {
  mockResetGrants.mockReset();
  mockResetGrants.mockResolvedValue({ reset: true });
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
  mockSubmitAskAnswer.mockImplementation(
    (_actionId: string, _resolution: unknown, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
      return true;
    },
  );
  mockSubmitToolApproval.mockImplementation(
    (_actionId: string, opts?: { onSuccess?: () => void }) => {
      opts?.onSuccess?.();
      return true;
    },
  );
});

test('shows one card at a time and arrows and digits address exactly that card', async () => {
  renderDock();
  const dock = await screen.findByTestId('card-dock');
  expect(screen.getByTestId('card-count')).toHaveTextContent('1 of 2');
  expect(dock).toHaveAttribute('data-req-id', 'req-1');

  fireEvent.click(screen.getByTestId('card-next'));
  expect(screen.getByTestId('card-count')).toHaveTextContent('2 of 2');
  expect(dock).toHaveAttribute('data-req-id', 'req-2');
  /* A question card shows its question, not its title. */
  expect(dock).toHaveTextContent('Pick one');

  fireEvent.keyDown(dock, { key: 'ArrowLeft' });
  expect(screen.getByTestId('card-count')).toHaveTextContent('1 of 2');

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
  await screen.findByTestId('card-dock');
  fireEvent.click(screen.getByTestId('card-choice-1'));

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
    expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', 'req-2'),
  );
  expect(screen.queryByTestId('card-count')).toBeNull();
});

test('a free reply is typed inside the card, not in the composer', async () => {
  renderDock();
  await screen.findByTestId('card-dock');
  const input = screen.getByTestId('card-reply-input');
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
  await screen.findByTestId('card-dock');
  invalidate.mockClear();
  fireEvent.click(screen.getByTestId('card-choice-1'));

  await waitFor(() => expect(invalidate).toHaveBeenCalledWith([QueryKeys.messages, 'c-1']));
  invalidate.mockRestore();
});

test('an answer during a generation leaves the streaming messages alone', async () => {
  const invalidate = jest.spyOn(QueryClient.prototype, 'invalidateQueries');
  renderDock({ generationActive: true });
  await screen.findByTestId('card-dock');
  invalidate.mockClear();
  fireEvent.click(screen.getByTestId('card-choice-1'));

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
  await screen.findByTestId('card-dock');
  fireEvent.click(screen.getByTestId('card-choice-1'));

  await waitFor(() =>
    expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', 'req-2'),
  );
  expect(screen.queryByTestId('card-count')).toBeNull();
  expect(screen.queryByTestId('card-error')).toBeNull();
});

test('hiding collapses the dock to a pill remembered for this conversation', async () => {
  const first = renderDock();
  await screen.findByTestId('card-dock');
  fireEvent.click(screen.getByTestId('card-hide'));

  expect(screen.queryByTestId('card-dock')).toBeNull();
  expect(screen.getByTestId('card-pill')).toHaveTextContent('2 cards');
  expect(localStorage.getItem(letibotCardsHiddenKey('c-1'))).toBe('1');
  first.unmount();

  renderDock();
  const pill = await screen.findByTestId('card-pill');
  expect(pill).toBeInTheDocument();
  fireEvent.click(pill);
  expect(await screen.findByTestId('card-dock')).toBeInTheDocument();
  expect(localStorage.getItem(letibotCardsHiddenKey('c-1'))).toBeNull();
});

test('folding keeps the cards as one line; the next visit arrives folded', async () => {
  const first = renderDock();
  await screen.findByTestId('card-dock');
  fireEvent.click(screen.getByTestId('card-collapse'));

  const folded = screen.getByTestId('card-dock');
  expect(folded).toHaveAttribute('data-collapsed', 'true');
  expect(screen.getByTestId('card-expand')).toHaveTextContent('2 cards');
  expect(screen.queryByTestId('card-options')).toBeNull();
  first.unmount();

  renderDock({}, undefined, { sent: false });
  expect(await screen.findByTestId('card-expand')).toBeInTheDocument();
  fireEvent.click(screen.getByTestId('card-expand'));
  expect(await screen.findByTestId('card-dock')).not.toHaveAttribute('data-collapsed');
});

describe('a card arrives folded unless it answers the prompt just sent', () => {
  test('with no send, a waiting card is one line on every screen and a tap opens it', async () => {
    renderDock({}, undefined, { sent: false });
    const expand = await screen.findByTestId('card-expand');
    expect(screen.getByTestId('card-dock')).toHaveAttribute('data-collapsed', 'true');
    expect(screen.queryByTestId('card-options')).toBeNull();
    fireEvent.click(expand);
    expect(await screen.findByTestId('card-dock')).not.toHaveAttribute('data-collapsed');
    expect(screen.getByTestId('card-dock')).not.toHaveAttribute('data-sheet');
  });

  test('the card that answers the send opens, once: the send is spent', async () => {
    const dock = renderDock();
    expect(await screen.findByTestId('card-dock')).not.toHaveAttribute('data-collapsed');
    expect(dock.store.get(letibotPromptSentAtom)).toBeNull();
  });

  test('a send in another conversation opens nothing here', async () => {
    const dock = renderDock({ conversationId: 'c-2' });
    expect(await screen.findByTestId('card-expand')).toBeInTheDocument();
    expect(dock.store.get(letibotPromptSentAtom)).not.toBeNull();
  });

  test('a card arriving later with no send waits folded, even after the dock was opened', async () => {
    cards = [card('req-1')];
    const dock = renderDock({}, undefined, { sent: false });
    fireEvent.click(await screen.findByTestId('card-expand'));
    fireEvent.click(await screen.findByTestId('card-choice-1'));
    await waitFor(() => expect(screen.queryByTestId('card-dock')).toBeNull());

    cards = [card('req-3')];
    await dock.client.invalidateQueries();
    const folded = await screen.findByTestId('card-dock');
    await waitFor(() => expect(folded).toHaveAttribute('data-req-id', 'req-3'));
    expect(folded).toHaveAttribute('data-collapsed', 'true');
  });

  test('a card that leaves the list for a moment and comes back stays open', async () => {
    cards = [card('req-1')];
    const dock = renderDock({}, undefined, { sent: false });
    fireEvent.click(await screen.findByTestId('card-expand'));
    expect(await screen.findByTestId('card-collapse')).toBeInTheDocument();

    cards = [];
    await dock.client.invalidateQueries();
    await waitFor(() => expect(screen.queryByTestId('card-dock')).toBeNull());
    cards = [card('req-1')];
    await dock.client.invalidateQueries();
    const back = await screen.findByTestId('card-dock');
    expect(back).not.toHaveAttribute('data-collapsed');
  });

  test('a card raised by the turn the person started opens when the turn ends', async () => {
    cards = [];
    const dock = renderDock({ generationActive: true });
    await waitFor(() =>
      expect(mockGet).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards?')),
    );
    cards = [card('req-late')];
    dock.update({ generationActive: false });
    const open = await screen.findByTestId('card-dock');
    expect(open).toHaveAttribute('data-req-id', 'req-late');
    expect(open).not.toHaveAttribute('data-collapsed');
  });

  test('the reply window: the whole turn, then a grace after it ends', () => {
    const sent = { conversationId: 'c-1', at: 1_000 };
    expect(answersPrompt(sent, 'c-1', true, null, 10_000_000)).toBe(true);
    expect(answersPrompt(sent, 'c-1', false, 9_990_000, 10_000_000)).toBe(true);
    expect(answersPrompt(sent, 'c-1', false, 9_000_000, 10_000_000)).toBe(false);
    expect(answersPrompt(sent, 'c-2', true, null, 2_000)).toBe(false);
    expect(answersPrompt(null, 'c-1', true, null, 2_000)).toBe(false);
    /* A new chat's send counts for the conversation it becomes, for a while. */
    const unsaved = { conversationId: 'new', at: 1_000 };
    expect(answersPrompt(unsaved, 'c-9', true, null, 60_000)).toBe(true);
    expect(answersPrompt(unsaved, 'c-9', true, null, 1_000_000)).toBe(false);
  });
});

describe('on a short screen', () => {
  const matchMedia = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = matchMedia;
  });

  test('a tap opens the card as a sheet over the transcript; Escape folds it again', async () => {
    const first = renderDock({}, undefined, { sent: false });
    const expand = await screen.findByTestId('card-expand');
    expect(screen.getByTestId('card-dock')).toHaveAttribute('data-collapsed', 'true');
    expect(expand).toHaveTextContent('2 cards');
    fireEvent.click(expand);
    const sheet = await screen.findByTestId('card-dock');
    expect(sheet).not.toHaveAttribute('data-collapsed');
    expect(sheet).toHaveAttribute('data-sheet', 'true');
    expect(sheet).toHaveClass('absolute', 'bottom-full');
    expect(screen.getByTestId('card-options')).toBeInTheDocument();
    fireEvent.keyDown(sheet, { key: 'Escape' });
    expect(await screen.findByTestId('card-expand')).toBeInTheDocument();
    first.unmount();

    renderDock({}, undefined, { sent: false });
    expect(await screen.findByTestId('card-expand')).toBeInTheDocument();
  });

  test('the answer to a send opens as the sheet', async () => {
    renderDock();
    const sheet = await screen.findByTestId('card-dock');
    expect(sheet).toHaveAttribute('data-sheet', 'true');
    expect(screen.getByTestId('card-collapse')).toBeInTheDocument();
  });

  test('another chat starts folded again', async () => {
    const dock = renderDock();
    await screen.findByTestId('card-collapse');
    dock.update({ conversationId: 'c-2' });
    expect(await screen.findByTestId('card-expand')).toBeInTheDocument();
  });
});

test('a conversation on another endpoint shows no dock and asks for nothing', async () => {
  renderDock({ endpoint: 'Mock', model: 'mock-chat' });
  expect(screen.queryByTestId('card-dock')).toBeNull();
  expect(mockGet).not.toHaveBeenCalled();
});

test('a card the session raises inside a turn is listed once the turn ends', async () => {
  cards = [];
  const dock = renderDock({ generationActive: true });
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards?')),
  );
  expect(screen.queryByTestId('card-dock')).toBeNull();

  cards = [card('req-late')];
  dock.update({ generationActive: false });
  expect(await screen.findByTestId('card-dock')).toHaveAttribute('data-req-id', 'req-late');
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
  const dock = await screen.findByTestId('card-dock');
  const marker = screen.getByTestId('card-board');
  expect(marker).toHaveTextContent('On the board · Ship the card dock');
  expect(marker).toHaveAttribute('title', 'On the board · Ship the card dock');
  expect(marker).toHaveClass('truncate');
  const title = screen.getByTestId('card-title');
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
  const title = await screen.findByTestId('card-title');
  expect(title).toHaveTextContent('Board question from a seat on box1');
  expect(title).not.toHaveTextContent('cc-1b2c3d4e');
  expect(screen.getByTestId('card-board')).toHaveTextContent('On the board · Ship the card dock');
});

test('a board card with no row omits the quiet line', async () => {
  cards = [card('seat-ask:4', { owner: 'board', seat: 'sam@box1' })];
  renderDock();
  const title = await screen.findByTestId('card-title');
  expect(title).toHaveTextContent('Board question from sam@box1');
  expect(screen.queryByTestId('card-board')).toBeNull();
});

test('an own question card carries no board marker and shows its question whole', async () => {
  renderDock();
  await screen.findByTestId('card-dock');
  expect(screen.queryByTestId('card-board')).toBeNull();
  const title = screen.getByTestId('card-title');
  expect(title).toHaveTextContent('Which database?');
  expect(screen.queryByText('The session asks a question')).toBeNull();
  expect(title).not.toHaveClass('truncate');
  expect(title).not.toHaveClass('line-clamp-2');
  expect(screen.getByRole('region', { name: 'Waiting cards' })).toBeInTheDocument();
});

test('a board card is answered by its own option with its req_id', async () => {
  cards = [
    card('seat-ask:3', { owner: 'board', seat: 'sam@box1', board_row: 'Ship the card dock' }),
    card('q-2'),
  ];
  renderDock();
  await screen.findByTestId('card-dock');
  fireEvent.click(screen.getByTestId('card-choice-1'));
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
    expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', 'q-2'),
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
  const dock = await screen.findByTestId('card-dock');
  const field = screen.getByTestId('card-value-input');
  expect(field).toHaveAttribute('type', 'password');
  expect(field).toHaveAttribute('autocomplete', 'new-password');
  expect(field).toHaveAttribute('spellcheck', 'false');
  expect(field).toHaveAttribute('autocapitalize', 'off');
  expect(screen.getByTestId('card-body')).toHaveClass('font-mono');
  expect(dock.querySelector('svg.lucide-lock, svg.lucide-key-round')).not.toBeNull();
  /* Nothing is sent on its own: Send waits for a value, Cancel is always there. */
  expect(screen.getByTestId('card-value-send')).toBeDisabled();
  expect(screen.getByTestId('card-value-cancel')).toBeEnabled();
  fireEvent.change(field, { target: { value: 'p' } });
  expect(screen.getByTestId('card-value-send')).toBeEnabled();
  expect(screen.queryByTestId('card-reply-input')).toBeNull();
});

test('the eye toggle reveals the value and hides it again, and says which it did', async () => {
  cards = [SECRET];
  renderDock();
  await screen.findByTestId('card-dock');
  const field = screen.getByTestId('card-value-input');
  const toggle = screen.getByTestId('card-value-toggle');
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
  await screen.findByTestId('card-dock');
  fireEvent.change(screen.getByTestId('card-value-input'), { target: { value: SENTINEL } });
  fireEvent.keyDown(screen.getByTestId('card-value-input'), { key: 'Enter' });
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
    expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', 'req-2'),
  );
});

test('the field is empty after a refused answer, not only after an accepted one', async () => {
  cards = [SECRET];
  mockPost.mockRejectedValueOnce({ response: { status: 500, data: { error: 'head is down' } } });
  renderDock();
  await screen.findByTestId('card-dock');
  const field = screen.getByTestId('card-value-input');
  fireEvent.change(field, { target: { value: SENTINEL } });
  fireEvent.click(screen.getByTestId('card-value-send'));
  await waitFor(() => expect(field).toHaveValue(''));
  expect(screen.getByTestId('card-error')).toHaveTextContent('head is down');
});

test('a request that stopped waiting says so in words', async () => {
  cards = [SECRET];
  mockPost.mockRejectedValueOnce({ response: { status: 404, data: { error: 'stale' } } });
  renderDock();
  await screen.findByTestId('card-dock');
  fireEvent.change(screen.getByTestId('card-value-input'), { target: { value: SENTINEL } });
  fireEvent.click(screen.getByTestId('card-value-send'));
  await waitFor(() =>
    expect(screen.getByTestId('card-error')).toHaveTextContent('This request is no longer waiting'),
  );
});

test('Cancel refuses, and no value is ever sent', async () => {
  cards = [SECRET];
  renderDock();
  await screen.findByTestId('card-dock');
  fireEvent.change(screen.getByTestId('card-value-input'), { target: { value: SENTINEL } });
  fireEvent.click(screen.getByTestId('card-value-cancel'));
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
  await screen.findByTestId('card-dock');
  const first = screen.getByTestId('card-value-input');
  fireEvent.change(first, { target: { value: SENTINEL } });
  expect(first).toHaveValue(SENTINEL);

  fireEvent.click(screen.getByTestId('card-next'));
  expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', 'secret-2');
  expect(screen.getByTestId('card-value-input')).toHaveValue('');

  fireEvent.change(screen.getByTestId('card-value-input'), { target: { value: SENTINEL } });
  const last = screen.getByTestId<HTMLInputElement>('card-value-input');
  unmount();
  expect(last.value).toBe('');
});

test('a text card is a plain field answered the same way, with nothing hidden', async () => {
  cards = [{ ...SECRET, kind: 'text', title: 'Name the branch', masked: false }];
  renderDock();
  await screen.findByTestId('card-dock');
  const field = screen.getByTestId('card-value-input');
  expect(field).toHaveAttribute('type', 'text');
  expect(screen.queryByTestId('card-value-toggle')).toBeNull();
  fireEvent.change(field, { target: { value: 'release-3' } });
  fireEvent.click(screen.getByTestId('card-value-send'));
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
  await screen.findByTestId('card-dock');
  fireEvent.change(screen.getByTestId('card-value-input'), { target: { value: SENTINEL } });
  fireEvent.click(screen.getByTestId('card-value-send'));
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
      <Provider store={createStore()}>
        <QueryClientProvider client={client}>
          <CardDockHost conversationId="c-1" endpoint="letibot" model="session@host" />
        </QueryClientProvider>
      </Provider>
    </div>,
  );
  /* No send stands behind this card: it waits folded, and a tap opens it. */
  fireEvent.click(await screen.findByTestId('card-expand'));
  const field = await screen.findByTestId('card-value-input');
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
  const dock = await screen.findByTestId('card-dock');
  const field = screen.getByTestId('card-value-input');
  fireEvent.change(field, { target: { value: '12' } });
  fireEvent.keyDown(field, { key: '1' });
  fireEvent.keyDown(dock, { key: 'Enter' });
  expect(mockPost).not.toHaveBeenCalled();
  expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', 'secret-1');
});

test('an answer whose turn is still running starts the follow-on stream', async () => {
  const onFollow = jest.fn();
  mockPost.mockImplementation((_url: string, payload: { req_id: string }) => {
    cards = cards.filter((entry) => entry.req_id !== payload.req_id);
    return Promise.resolve({ answered: true, follow: true });
  });
  renderDock({ onFollow });
  await screen.findByTestId('card-dock');
  fireEvent.click(screen.getByTestId('card-choice-1'));

  await waitFor(() => expect(onFollow).toHaveBeenCalledTimes(1));
});

test('an answer the session did not unblock starts no follow-on stream', async () => {
  const onFollow = jest.fn();
  renderDock({ onFollow });
  await screen.findByTestId('card-dock');
  fireEvent.click(screen.getByTestId('card-choice-1'));

  await waitFor(() =>
    expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', 'req-2'),
  );
  expect(onFollow).not.toHaveBeenCalled();
});

describe('a native pause is a card in the same dock', () => {
  const askPending = (
    over: Partial<Agents.AskUserQuestionInterruptPayload> = {},
  ): Agents.PendingAction => ({
    actionId: 'ask-1',
    streamId: 's-1',
    conversationId: 'c-1',
    createdAt: 1,
    payload: {
      type: 'ask_user_question',
      question: {
        question: 'Which database?',
        options: [
          { label: 'Postgres', value: 'postgres' },
          { label: 'SQLite', value: 'sqlite' },
        ],
      },
      ...over,
    },
  });

  test('a native ask raises the pinned card and answering it resumes the run', async () => {
    renderDock(
      { endpoint: 'agents', model: 'gpt-4o' },
      { conversationId: 'c-1', action: askPending() },
    );
    const dock = await screen.findByTestId('card-dock');
    expect(dock).toHaveAttribute('data-req-id', 'ask-1');
    expect(screen.getByTestId('card-title')).toHaveTextContent('Which database?');
    expect(screen.queryByTestId('card-body')).toBeNull();
    expect(screen.queryByTestId('card-count')).toBeNull();
    expect(screen.queryByTestId('card-next')).toBeNull();
    expect(screen.getByTestId('card-choice-1')).toHaveTextContent('Postgres');
    expect(screen.getByTestId('card-choice-2')).toHaveTextContent('SQLite');

    fireEvent.click(screen.getByTestId('card-choice-1'));
    await waitFor(() =>
      expect(mockSubmitAskAnswer).toHaveBeenCalledWith(
        'ask-1',
        'postgres',
        expect.objectContaining({ onSuccess: expect.any(Function), onError: expect.any(Function) }),
      ),
    );
    expect(mockGet).not.toHaveBeenCalled();
  });

  test('a batched native ask sends its answer keyed by question id', async () => {
    const pending = askPending({
      questions: [
        {
          id: 'q-1',
          header: 'Database',
          question: 'Which database?',
          options: [
            { label: 'Postgres', value: 'postgres' },
            { label: 'SQLite', value: 'sqlite' },
          ],
        },
      ],
    });
    renderDock({ endpoint: 'agents', model: 'gpt-4o' }, { conversationId: 'c-1', action: pending });
    await screen.findByTestId('card-dock');
    expect(screen.getByTestId('card-title')).toHaveTextContent('Which database?');
    fireEvent.click(screen.getByTestId('card-choice-2'));
    await waitFor(() =>
      expect(mockSubmitAskAnswer).toHaveBeenCalledWith(
        'ask-1',
        { 'q-1': 'sqlite' },
        expect.objectContaining({ onSuccess: expect.any(Function) }),
      ),
    );
  });

  test('a native approval batch is decided call by call and sent once from the dock', async () => {
    const action: Agents.PendingAction = {
      actionId: 'appr-1',
      streamId: 's-1',
      conversationId: 'c-1',
      createdAt: 1,
      payload: {
        type: 'tool_approval',
        action_requests: [
          {
            name: 'write_file',
            arguments: { path: 'out.txt' },
            tool_call_id: 'call-1',
            description: 'wants to write out.txt',
          },
          { name: 'write_file', arguments: { path: 'b.txt' }, tool_call_id: 'call-2' },
        ],
        review_configs: [
          {
            action_name: 'write_file',
            tool_call_id: 'call-1',
            allowed_decisions: ['approve', 'reject'],
          },
          {
            action_name: 'write_file',
            tool_call_id: 'call-2',
            allowed_decisions: ['approve', 'reject'],
          },
        ],
      },
    };
    renderDock({ endpoint: 'agents', model: 'gpt-4o' }, { conversationId: 'c-1', action });
    await screen.findByTestId('card-dock');
    expect(screen.getByTestId('card-title')).toHaveTextContent('wants to write out.txt');
    expect(screen.getByTestId('card-body')).toHaveTextContent('out.txt');
    expect(screen.getByTestId('card-choice-1')).toHaveTextContent('Approve');
    expect(screen.getByTestId('card-choice-2')).toHaveTextContent('Reject');

    fireEvent.click(screen.getByTestId('card-choice-2'));
    expect(screen.getByTestId('card-body')).toHaveTextContent('b.txt');
    expect(screen.getByTestId('card-title')).toHaveTextContent('Needs permission');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    fireEvent.click(screen.getByTestId('card-call-submit'));
    await waitFor(() =>
      expect(mockSubmitToolApproval).toHaveBeenCalledWith(
        'appr-1',
        expect.objectContaining({
          decisions: [
            { tool_call_id: 'call-1', decision: 'reject' },
            { tool_call_id: 'call-2', decision: 'approve' },
          ],
          onSuccess: expect.any(Function),
        }),
      ),
    );
    expect(mockSetDecision).not.toHaveBeenCalled();
  });

  test('an approval that allows no decision at all pins no dead card', async () => {
    const action: Agents.PendingAction = {
      actionId: 'appr-2',
      streamId: 's-1',
      conversationId: 'c-1',
      createdAt: 1,
      payload: {
        type: 'tool_approval',
        action_requests: [{ name: 'edit_file', arguments: {}, tool_call_id: 'call-1' }],
        review_configs: [
          { action_name: 'edit_file', tool_call_id: 'call-1', allowed_decisions: [] },
        ],
      },
    };
    renderDock({ endpoint: 'agents', model: 'gpt-4o' }, { conversationId: 'c-1', action });
    expect(screen.queryByTestId('card-dock')).toBeNull();
    expect(mockSubmitToolApproval).not.toHaveBeenCalled();
  });

  const approvalPending = (
    calls: Array<{ id: string; name?: string; path: string }>,
    config: Partial<Agents.ToolReviewConfig> = {},
    actionId = 'appr-9',
  ): Agents.PendingAction => ({
    actionId,
    streamId: 's-1',
    conversationId: 'c-1',
    createdAt: 1,
    payload: {
      type: 'tool_approval',
      action_requests: calls.map((call) => ({
        name: call.name ?? 'write_file',
        arguments: { path: call.path },
        tool_call_id: call.id,
      })),
      review_configs: calls.map((call) => ({
        action_name: call.name ?? 'write_file',
        tool_call_id: call.id,
        allowed_decisions: ['approve', 'reject', 'edit', 'respond'],
        ...config,
      })),
    },
  });
  const nativeProps = { endpoint: 'agents', model: 'gpt-4o' };
  const failWith = (status: number) =>
    mockSubmitToolApproval.mockImplementation(
      (_actionId: string, opts?: { onError?: (error: unknown) => void }) => {
        opts?.onError?.({ response: { status } });
        return true;
      },
    );

  test('a batch decision survives folding the dock and opening it again', async () => {
    const action = approvalPending([
      { id: 'call-1', path: 'a.txt' },
      { id: 'call-2', path: 'b.txt' },
    ]);
    renderDock(nativeProps, { conversationId: 'c-1', action });
    await screen.findByTestId('card-dock');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    expect(screen.getByTestId('card-call-position')).toHaveTextContent('Call 2 of 2');

    fireEvent.click(screen.getByTestId('card-collapse'));
    expect(screen.queryByTestId('card-panel')).toBeNull();
    fireEvent.click(screen.getByTestId('card-expand'));
    expect(screen.getByTestId('card-call-position')).toHaveTextContent('Call 2 of 2');
    fireEvent.click(screen.getByTestId('card-call-back'));
    expect(screen.getByTestId('card-choice-1')).toHaveAttribute('aria-pressed', 'true');

    /* Hiding to the pill and back keeps it as well. */
    fireEvent.click(screen.getByTestId('card-hide'));
    fireEvent.click(screen.getByTestId('card-pill'));
    expect(screen.getByTestId('card-choice-1')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('card-call-next'));
    fireEvent.click(screen.getByTestId('card-choice-2'));
    fireEvent.click(screen.getByTestId('card-call-submit'));
    await waitFor(() =>
      expect(mockSubmitToolApproval).toHaveBeenCalledWith(
        'appr-9',
        expect.objectContaining({
          decisions: [
            { tool_call_id: 'call-1', decision: 'approve' },
            { tool_call_id: 'call-2', decision: 'reject' },
          ],
        }),
      ),
    );
  });

  test('a failed send keeps the typed reply and shows the error in the card', async () => {
    failWith(500);
    renderDock(nativeProps, {
      conversationId: 'c-1',
      action: approvalPending([{ id: 'call-1', path: 'a.txt' }]),
    });
    await screen.findByTestId('card-dock');
    const field = screen.getByTestId('card-reply-input');
    fireEvent.change(field, { target: { value: 'use b.txt instead' } });
    fireEvent.click(screen.getByTestId('card-reply-send'));
    await waitFor(() =>
      expect(screen.getByTestId('card-error')).toHaveTextContent(
        'Something went wrong submitting your decision. Please try again.',
      ),
    );
    expect(field).toHaveValue('use b.txt instead');
    expect(screen.getByTestId('card-reply-send')).toBeEnabled();
    expect(screen.queryByTestId('card-refresh')).toBeNull();
  });

  test('an expired request locks its decisions; Refresh re-reads the run and drops it', async () => {
    failWith(409);
    mockGet.mockImplementation((url: string) =>
      url.includes('/api/agents/chat/status/c-1')
        ? Promise.resolve({ active: false })
        : Promise.resolve({ total: 0, conversations: [] }),
    );
    renderDock(nativeProps, {
      conversationId: 'c-1',
      action: approvalPending([{ id: 'call-1', path: 'a.txt' }]),
    });
    await screen.findByTestId('card-dock');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    await waitFor(() =>
      expect(screen.getByTestId('card-error')).toHaveTextContent(
        'This request expired or was already handled.',
      ),
    );
    for (const id of ['card-choice-1', 'card-choice-2', 'card-choice-3']) {
      expect(screen.getByTestId(id)).toBeDisabled();
    }
    expect(screen.getByTestId('card-reply-input')).toBeDisabled();
    /* A digit is no way around the lock. */
    mockSubmitToolApproval.mockClear();
    fireEvent.keyDown(screen.getByTestId('card-dock'), { key: '1' });
    expect(mockSubmitToolApproval).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('card-refresh'));
    await waitFor(() => expect(screen.queryByTestId('card-dock')).toBeNull());
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('/api/agents/chat/status/c-1'),
      expect.anything(),
    );
  });

  test('Refresh shows the pause the run holds now, unlocked', async () => {
    failWith(409);
    const next = approvalPending([{ id: 'call-7', path: 'next.txt' }], {}, 'appr-10');
    mockGet.mockImplementation((url: string) =>
      url.includes('/api/agents/chat/status/c-1')
        ? Promise.resolve({ active: true, pendingAction: next })
        : Promise.resolve({ total: 0, conversations: [] }),
    );
    renderDock(nativeProps, {
      conversationId: 'c-1',
      action: approvalPending([{ id: 'call-1', path: 'a.txt' }]),
    });
    await screen.findByTestId('card-dock');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    await screen.findByTestId('card-refresh');
    fireEvent.click(screen.getByTestId('card-refresh'));
    await waitFor(() =>
      expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', 'appr-10'),
    );
    expect(screen.getByTestId('card-choice-1')).toBeEnabled();
    expect(screen.queryByTestId('card-error')).toBeNull();
  });

  test('an approve the chat remembers says so once, and Undo forgets the tool', async () => {
    renderDock(
      { ...nativeProps, agentId: 'agent-1' },
      {
        conversationId: 'c-1',
        action: approvalPending([{ id: 'call-1', path: 'a.txt' }], { remember_scope: 'always' }),
      },
    );
    await screen.findByTestId('card-dock');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    const notice = await screen.findByTestId('card-remembered');
    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent(
      'write_file is now remembered for you and this agent across chats.',
    );
    expect(screen.getByTestId('card-dock')).not.toContainElement(notice);

    fireEvent.click(screen.getByTestId('card-remembered-undo'));
    await waitFor(() =>
      expect(screen.getByTestId('card-remembered-text')).toHaveTextContent(
        'write_file is forgotten. Its next call asks again.',
      ),
    );
    expect(mockResetGrants).toHaveBeenCalledWith({ agentId: 'agent-1', toolName: 'write_file' });
    expect(screen.queryByTestId('card-remembered-undo')).toBeNull();
    fireEvent.click(screen.getByTestId('card-remembered-dismiss'));
    expect(screen.queryByTestId('card-remembered')).toBeNull();
  });

  test('a failed undo says so and keeps Undo', async () => {
    mockResetGrants.mockRejectedValueOnce(new Error('down'));
    renderDock(
      { ...nativeProps, agentId: 'agent-1' },
      {
        conversationId: 'c-1',
        action: approvalPending([{ id: 'call-1', path: 'a.txt' }], { remember_scope: 'chat' }),
      },
    );
    await screen.findByTestId('card-dock');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    expect(await screen.findByTestId('card-remembered')).toHaveTextContent(
      'write_file is now remembered for this agent in this chat.',
    );
    fireEvent.click(screen.getByTestId('card-remembered-undo'));
    await waitFor(() =>
      expect(screen.getByTestId('card-remembered-text')).toHaveTextContent(
        'Could not reset remembered approvals. Please retry.',
      ),
    );
    expect(screen.getByTestId('card-remembered-undo')).toBeEnabled();
  });

  test('a call the server does not remember leaves no notice', async () => {
    renderDock(nativeProps, {
      conversationId: 'c-1',
      action: approvalPending([{ id: 'call-1', path: 'a.txt' }]),
    });
    await screen.findByTestId('card-dock');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    await waitFor(() => expect(mockSubmitToolApproval).toHaveBeenCalled());
    expect(screen.queryByTestId('card-remembered')).toBeNull();
  });

  test('without an agent to reset, a remembered approve offers no Undo', async () => {
    renderDock(nativeProps, {
      conversationId: 'c-1',
      action: approvalPending([{ id: 'call-1', path: 'a.txt' }], { remember_scope: 'chat' }),
    });
    await screen.findByTestId('card-dock');
    fireEvent.click(screen.getByTestId('card-choice-1'));
    await screen.findByTestId('card-remembered');
    expect(screen.queryByTestId('card-remembered-undo')).toBeNull();
  });

  test('a native card belongs to its own conversation only', async () => {
    renderDock(
      { conversationId: 'c-2', endpoint: 'agents', model: 'gpt-4o' },
      {
        conversationId: 'c-1',
        action: askPending(),
      },
    );
    expect(screen.queryByTestId('card-dock')).toBeNull();
  });
});
