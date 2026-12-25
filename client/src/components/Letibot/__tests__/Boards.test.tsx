import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { getDefaultStore } from 'jotai';
import type {
  LetibotSeat,
  LetibotSeatMessage,
  LetibotSeatTodo,
} from '~/data-provider/Letibot/seats';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();
const mockEndpoint = jest.fn(() => 'letibot');
const mockSeatEvents = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: (...args: unknown[]) => mockPost(...args),
      patch: (...args: unknown[]) => mockPatch(...args),
    },
  };
});

jest.mock('~/hooks/Letibot/useLetibotEndpoint', () => () => mockEndpoint());
const mockOpenSession = jest.fn();
jest.mock('~/hooks/Letibot/useOpenLetibotSession', () => () => mockOpenSession);
/** The live stream is the SSE hook's business; a test fires its callback instead. */
jest.mock(
  '~/hooks/Letibot/useLetibotSeatEvents',
  () =>
    (...args: unknown[]) =>
      mockSeatEvents(...args),
);

/** The English copy the panel is specified in, so a test reads as the user does. */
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
        String(name === 'count' ? options?.count : (options?.[name] ?? '')),
      );
    },
  }),
}));

import LetibotBoardsPanel from '../Boards/Panel';
import { letibotOpenSeatAtom } from '../Boards/state';
import {
  letibotSeatAnswerUrl,
  letibotSeatMessagesUrl,
  letibotSeatMoveUrl,
  letibotSeatPostUrl,
  openQuestions,
  otherWaits,
  letibotSeatTodosUrl,
  letibotSeatsUrl,
} from '~/data-provider/Letibot/seats';

const CC_SEAT = 'box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab';
const SESSION_SEAT = 'box2/s-head-seats';

function todo(over: Partial<LetibotSeatTodo> = {}): LetibotSeatTodo {
  return {
    content: 'review the routes',
    status: 'in_progress',
    by: 'model',
    when: null,
    needs: [],
    ...over,
  };
}

function seat(over: Partial<LetibotSeat> = {}): LetibotSeat {
  return {
    id: CC_SEAT,
    name: 'cc@box2',
    kind: 'cc-seat',
    box: 'box2',
    live: true,
    who: 'cc@box2 · reviewing the routes',
    open_rows: [todo()],
    last_activity_ms: null,
    ...over,
  };
}

function message(over: Partial<LetibotSeatMessage> = {}): LetibotSeatMessage {
  return {
    seq: 1,
    ts: 1766412345,
    author: 'operator',
    kind: 'operator',
    to: 'cc@box2',
    thread: null,
    text: 'the gate is green',
    ...over,
  };
}

/** One mock for every read: the roster, a seat's board, or a seat's thread. */
function answer(seats: LetibotSeat[], board: LetibotSeatTodo[], messages: LetibotSeatMessage[]) {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/todos')) {
      return Promise.resolve({ seat: CC_SEAT, rows: board });
    }
    if (url.includes('/messages')) {
      return Promise.resolve({ messages, last_seq: messages[messages.length - 1]?.seq ?? 0 });
    }
    return Promise.resolve({ seats });
  });
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <LetibotBoardsPanel />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockPatch.mockReset();
  mockSeatEvents.mockReset();
  mockEndpoint.mockReturnValue('letibot');
  getDefaultStore().set(letibotOpenSeatAtom, null);
});

test('the roster names every seat with its live state and open rows', async () => {
  answer(
    [
      seat({ open_rows: [todo(), todo({ content: 'write the golden', status: 'pending' })] }),
      seat({
        id: SESSION_SEAT,
        name: 'sess@box2',
        kind: 'session',
        live: false,
        open_rows: [],
      }),
    ],
    [],
    [],
  );
  renderPanel();

  const rows = await screen.findAllByTestId('letibot-seat-row');
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent('cc@box2');
  expect(rows[0]).toHaveAttribute('data-live', 'true');
  expect(within(rows[0]).getByTestId('letibot-seat-live')).toHaveTextContent('live');
  expect(within(rows[0]).getByTestId('letibot-seat-row-count')).toHaveTextContent('2 open rows');
  expect(within(rows[0]).getAllByTestId('letibot-seat-open-row')).toHaveLength(2);
  expect(rows[1]).toHaveTextContent('sess@box2');
  expect(rows[1]).toHaveAttribute('data-live', 'false');
  expect(within(rows[1]).getByTestId('letibot-seat-live')).toHaveTextContent('offline');
  expect(within(rows[1]).queryByTestId('letibot-seat-row-count')).toBeNull();
  expect(mockGet).toHaveBeenCalledWith(letibotSeatsUrl('letibot'));
});

test('boards waiting on the operator lead, then this box’s seats, other boxes and plumbing fold', async () => {
  const ask = todo({
    content: 'which schema',
    status: 'pending',
    needs: [{ kind: 'operator', content: '' }],
  });
  answer(
    [
      seat({ id: 'box2/s-idle', name: 'idle@box2', kind: 'session', open_rows: [] }),
      seat({ id: 'box2/cc-quiet', name: 'quiet@box2', open_rows: [] }),
      seat({ id: 'box2/s-busy', name: 'busy@box2', kind: 'session', open_rows: [todo()] }),
      seat({ id: 'box2/cc-asks', name: 'asks@box2', open_rows: [todo(), ask, ask] }),
      seat({
        id: 'box9/s-far',
        name: 'far@box9',
        kind: 'session',
        box: 'box9',
        open_rows: null,
        who: 'far@box9 · unknown: its daemon reports no facts',
        state: 'unknown',
        says: 'unknown: its daemon reports no facts',
      }),
      seat({
        id: 'box2/s-gatekeeper-0a1b2c3d4e5f',
        name: 's-gatekeeper-0a1b2c3d4e5f@box2',
        kind: 'session',
        open_rows: [],
      }),
      seat({
        id: 'box9/s-room-box9-5e1f0c2a',
        name: 's-room-box9-5e1f0c2a@box9',
        kind: 'session',
        box: 'box9',
        open_rows: null,
      }),
    ],
    [],
    [],
  );
  renderPanel();

  const open = await screen.findByTestId('letibot-boards-open');
  const openRows = within(open).getAllByTestId('letibot-seat-row');
  expect(openRows.map((row) => row.getAttribute('data-seat'))).toEqual([
    'box2/cc-asks',
    'box2/s-busy',
  ]);
  expect(within(openRows[0]).getByTestId('letibot-seat-for-you')).toHaveTextContent('2 for you');
  expect(within(openRows[1]).queryByTestId('letibot-seat-for-you')).toBeNull();

  const seats = screen.getByTestId('letibot-boards-seats');
  const visible = within(seats)
    .getAllByTestId('letibot-seat-row')
    .map((row) => row.getAttribute('data-seat'));
  expect(visible).toEqual(['box2/cc-quiet', 'box2/s-idle']);

  const box9 = within(seats).getByTestId('letibot-boards-box');
  expect(box9).toHaveAttribute('data-open', 'false');
  expect(box9).toHaveTextContent('box9 - 1 seat');
  const infra = within(seats).getByTestId('letibot-boards-infra');
  expect(infra).toHaveAttribute('data-open', 'false');
  expect(infra).toHaveTextContent('Infrastructure - 2 seats');

  fireEvent.click(within(box9).getByRole('button'));
  const far = within(box9).getByTestId('letibot-seat-row');
  expect(far).toHaveTextContent('far@box9');
  expect(far).not.toHaveTextContent('unknown');
  expect(within(far).queryByTestId('letibot-seat-who')).toBeNull();

  fireEvent.click(within(infra).getAllByRole('button')[0]);
  const plumbing = within(infra).getAllByTestId('letibot-seat-row');
  expect(plumbing[0]).toHaveTextContent('review queue 0a1b2c3d on box2');
  expect(plumbing[1]).toHaveTextContent('room coordinator on box9');
});

test('a seat opens its board and DM thread, and a DM is sent as the operator', async () => {
  answer([seat()], [todo({ needs: [{ kind: 'row', content: 'write the golden' }] })], [message()]);
  mockPost.mockResolvedValue({ seq: 2 });
  renderPanel();

  const row = await screen.findByTestId('letibot-seat-row');
  fireEvent.click(within(row).getByRole('button'));

  const todos = await screen.findAllByTestId('letibot-seat-todo-row');
  expect(todos).toHaveLength(1);
  expect(todos[0]).toHaveTextContent('review the routes');
  expect(within(todos[0]).getByTestId('letibot-seat-todo-status')).toHaveTextContent('doing');
  expect(within(todos[0]).getByTestId('letibot-seat-todo-by')).toHaveTextContent('model');
  expect(within(todos[0]).getByTestId('letibot-board-wait')).toHaveTextContent('write the golden');
  expect(mockGet).toHaveBeenCalledWith(letibotSeatTodosUrl('letibot', CC_SEAT));

  const thread = await screen.findAllByTestId('letibot-seat-message');
  expect(thread[0]).toHaveTextContent('the gate is green');
  expect(mockGet).toHaveBeenCalledWith(letibotSeatMessagesUrl('letibot', CC_SEAT, { last: 100 }));

  const input = screen.getByTestId('letibot-seat-input');
  fireEvent.change(input, { target: { value: 'the board is clear' } });
  fireEvent.click(screen.getByTestId('letibot-seat-send'));
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  expect(mockPost).toHaveBeenCalledWith(letibotSeatPostUrl(CC_SEAT), {
    endpoint: 'letibot',
    text: 'the board is clear',
  });
  await waitFor(() => expect(input).toHaveValue(''));
});

test('a DM refusal is head-api’s own sentence, not ours', async () => {
  answer([seat()], [todo()], []);
  mockPost.mockRejectedValue({
    response: { data: { error: { code: 'no_seat', message: 'no seat `cc@box2`' } } },
  });
  renderPanel();

  fireEvent.click(within(await screen.findByTestId('letibot-seat-row')).getByRole('button'));
  fireEvent.change(await screen.findByTestId('letibot-seat-input'), {
    target: { value: 'hello' },
  });
  fireEvent.click(screen.getByTestId('letibot-seat-send'));
  expect(await screen.findByTestId('letibot-seat-post-error')).toHaveTextContent(
    'no seat `cc@box2`',
  );
});

test('the live stream refetches the board it names and the thread a DM arrived in', async () => {
  answer([seat()], [todo()], [message()]);
  renderPanel();
  await screen.findByTestId('letibot-seat-row');
  expect(mockSeatEvents).toHaveBeenCalled();
  const onEvent = mockSeatEvents.mock.calls[0][2] as (event: unknown) => void;

  const before = mockGet.mock.calls.length;
  onEvent({ type: 'board', seat: CC_SEAT, rows: [] });
  await waitFor(() => expect(mockGet.mock.calls.length).toBeGreaterThan(before));

  const afterBoard = mockGet.mock.calls.length;
  onEvent({ type: 'message', row: message({ seq: 2, text: 'the board is clear' }) });
  await waitFor(() => expect(mockGet.mock.calls.length).toBeGreaterThan(afterBoard));
});

test('a key that is not the owner’s gets a sentence, not an empty roster', async () => {
  mockGet.mockRejectedValue({
    response: { data: { error: { code: 'not_owner', message: 'only the owner reads the seats' } } },
  });
  renderPanel();

  expect(await screen.findByTestId('letibot-boards-empty')).toHaveTextContent(
    "Only the owner's key reads the box's seats",
  );
  expect(screen.getByTestId('letibot-boards-refusal')).toHaveTextContent(
    'only the owner reads the seats',
  );
});

test('a seat whose board is on another box gets a note, not an error, and no board read', async () => {
  const far = seat({ id: 'box9/s-far', name: 'far@box9', box: 'box9', open_rows: null });
  answer([far], [], []);
  renderPanel();

  fireEvent.click(await screen.findByText('box9 - 1 seat'));
  fireEvent.click(within(await screen.findByTestId('letibot-seat-row')).getByRole('button'));
  expect(await screen.findByTestId('letibot-seat-board-remote')).toHaveTextContent(
    'This board lives on box9. Open it from a letichat connected to that box.',
  );
  expect(screen.queryByTestId('letibot-seat-board-failed')).toBeNull();
  expect(screen.queryByTestId('letibot-seat-board-retry')).toBeNull();
  expect(screen.queryByTestId('letibot-seat-board-empty')).toBeNull();
  expect(mockGet).not.toHaveBeenCalledWith(letibotSeatTodosUrl('letibot', 'box9/s-far'));
  expect(await screen.findByTestId('letibot-seat-thread-empty')).toBeInTheDocument();
});

test('a no_board refusal for a seat listed here reads as the same note', async () => {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/todos')) {
      return Promise.reject({
        response: {
          data: {
            error: {
              code: 'no_board',
              message: 'the board of `cc@box2` is on `box7`; this store holds none for it',
            },
          },
        },
      });
    }
    if (url.includes('/messages')) {
      return Promise.resolve({ messages: [], last_seq: 0 });
    }
    return Promise.resolve({ seats: [seat({ box: '', open_rows: [] })] });
  });
  renderPanel();

  fireEvent.click(within(await screen.findByTestId('letibot-seat-row')).getByRole('button'));
  expect(await screen.findByTestId('letibot-seat-board-remote')).toHaveTextContent(
    'This board lives on box2.',
  );
  expect(screen.queryByTestId('letibot-seat-board-retry')).toBeNull();
});

test('any other board failure is still an error with Retry', async () => {
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/todos')) {
      return Promise.reject({
        response: { data: { error: { code: 'store', message: 'the store is locked' } } },
      });
    }
    if (url.includes('/messages')) {
      return Promise.resolve({ messages: [], last_seq: 0 });
    }
    return Promise.resolve({ seats: [seat()] });
  });
  renderPanel();

  fireEvent.click(within(await screen.findByTestId('letibot-seat-row')).getByRole('button'));
  expect(await screen.findByTestId('letibot-seat-board-failed')).toHaveTextContent(
    'the store is locked',
  );
  expect(screen.getByTestId('letibot-seat-board-retry')).toBeInTheDocument();
});

test('a seat row says whether the seat can act, and why when it cannot', async () => {
  answer(
    [
      seat({
        id: SESSION_SEAT,
        name: 'sess@box2',
        kind: 'session',
        state: 'provider_error',
        can_act: false,
        says: 'provider error 3m ago: 529 overloaded',
        error: '529 overloaded',
      }),
      seat({ state: null, can_act: null }),
    ],
    [],
    [],
  );
  renderPanel();
  /* The list orders seats by what waits on the operator, so each row is found by its seat. */
  await screen.findAllByTestId('letibot-seat-row');
  const bySeat = (id: string) =>
    screen.getAllByTestId('letibot-seat-row').find((row) => row.getAttribute('data-seat') === id)!;
  const rows = [bySeat(SESSION_SEAT), bySeat(CC_SEAT)];
  expect(rows[0]).toHaveAttribute('data-can-act', 'false');
  expect(within(rows[0]).getByTestId('letibot-seat-capability')).toHaveTextContent('provider out');
  expect(within(rows[0]).getByTestId('letibot-seat-says')).toHaveTextContent(
    'provider error 3m ago: 529 overloaded',
  );
  expect(within(rows[1]).queryByTestId('letibot-seat-capability')).toBeNull();
  expect(within(rows[1]).getByTestId('letibot-seat-live')).toHaveTextContent('live');
});

/** The board's view chip by name. */
const filterChip = async (name: string) =>
  (await screen.findAllByTestId('letibot-board-filter')).find(
    (chip) => chip.getAttribute('data-filter') === name,
  )!;

test('finished rows show on request, and a row is not dressed as a button', async () => {
  answer([seat()], [todo()], []);
  renderPanel();

  fireEvent.click(within(await screen.findByTestId('letibot-seat-row')).getByRole('button'));
  const row = (await screen.findAllByTestId('letibot-seat-todo-row'))[0];
  expect(row.className).not.toMatch(/hover:/);

  const done = await filterChip('done');
  expect(done).toHaveAttribute('aria-selected', 'false');
  expect(mockGet).not.toHaveBeenCalledWith(letibotSeatTodosUrl('letibot', CC_SEAT, true));
  fireEvent.click(done);
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(letibotSeatTodosUrl('letibot', CC_SEAT, true)),
  );
  expect(await filterChip('done')).toHaveAttribute('aria-selected', 'true');
});

test('a seat thread names the operator You and keeps the seat kind in the tooltip', async () => {
  answer(
    [seat()],
    [],
    [
      message({ seq: 1, text: 'mine' }),
      message({ seq: 2, author: 'cc@box2', kind: 'external', to: 'operator' }),
    ],
  );
  renderPanel();

  fireEvent.click(within(await screen.findByTestId('letibot-seat-row')).getByRole('button'));
  const authors = await screen.findAllByTestId('letibot-seat-author');
  expect(authors[0]).toHaveTextContent(/^You$/);
  expect(authors[1]).toHaveAttribute('title', 'cc@box2 · external');
});

test('a board with more open rows than its previews says how many more', async () => {
  answer(
    [
      seat({
        open_rows: [todo({ content: 'one' }), todo({ content: 'two' }), todo({ content: 'three' })],
      }),
    ],
    [],
    [],
  );
  renderPanel();

  const row = await screen.findByTestId('letibot-seat-row');
  expect(within(row).getByTestId('letibot-seat-row-count')).toHaveTextContent('3 open rows');
  expect(within(row).getAllByTestId('letibot-seat-open-row')).toHaveLength(2);
  expect(within(row).getByTestId('letibot-seat-more-rows')).toHaveTextContent('and 1 more');
});

const QUESTION_ROW = todo({
  content: 'deploy',
  status: 'pending',
  needs: [
    { kind: 'operator', content: 'which database?', options: ['postgres', 'sqlite'] },
    { kind: 'row', content: 'write the golden' },
  ],
});

async function openCcSeat() {
  renderPanel();
  fireEvent.click(within(await screen.findByTestId('letibot-seat-row')).getByRole('button'));
}

test('a row splits its question for the operator from its other waits', () => {
  expect(openQuestions(QUESTION_ROW)).toEqual([
    { question: 'which database?', options: ['postgres', 'sqlite'] },
  ]);
  expect(otherWaits(QUESTION_ROW)).toEqual([{ kind: 'row', content: 'write the golden' }]);
  const answered = todo({
    needs: [{ kind: 'answered', content: 'which database?', reply: 'the operator chose "x"' }],
  });
  expect(openQuestions(answered)).toEqual([]);
  expect(otherWaits(answered)).toEqual([]);
});

test('an option on the row answers that row by its own route', async () => {
  answer([seat()], [QUESTION_ROW], []);
  mockPost.mockResolvedValue({ already: false, reply: 'the operator chose "sqlite"' });
  await openCcSeat();

  const question = await screen.findByTestId('letibot-seat-question');
  expect(question).toHaveTextContent('which database?');
  const waits = screen.getAllByTestId('letibot-board-wait');
  expect(waits).toHaveLength(1);
  expect(waits[0]).toHaveTextContent('write the golden');
  expect(screen.getByTestId('letibot-board-for-you')).toHaveTextContent('for you');
  const options = within(question).getAllByTestId('letibot-seat-question-option');
  expect(options.map((o) => o.textContent)).toEqual(['postgres', 'sqlite']);
  fireEvent.click(options[1]);
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  expect(mockPost).toHaveBeenCalledWith(letibotSeatAnswerUrl(CC_SEAT), {
    endpoint: 'letibot',
    content: 'deploy',
    question: 'which database?',
    choice: 2,
  });
});

test("the row's own reply box answers with text, and the DM composer never does", async () => {
  answer([seat()], [QUESTION_ROW], []);
  mockPost.mockImplementation((url: string) =>
    Promise.resolve(url.endsWith('/todos/answer') ? { already: false, reply: 'r' } : { seq: 2 }),
  );
  await openCcSeat();
  await screen.findByTestId('letibot-seat-question');

  /* The DM composer: words that would answer the question go to the thread, never to the row. */
  fireEvent.change(screen.getByTestId('letibot-seat-input'), { target: { value: 'sqlite' } });
  fireEvent.click(screen.getByTestId('letibot-seat-send'));
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1));
  expect(mockPost).toHaveBeenCalledWith(letibotSeatPostUrl(CC_SEAT), {
    endpoint: 'letibot',
    text: 'sqlite',
  });
  expect(mockPost).not.toHaveBeenCalledWith(letibotSeatAnswerUrl(CC_SEAT), expect.anything());

  const input = screen.getByTestId('letibot-seat-question-input');
  expect(screen.getByTestId('letibot-seat-question-send')).toBeDisabled();
  fireEvent.change(input, { target: { value: '  mysql, please ' } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
  expect(mockPost).toHaveBeenLastCalledWith(letibotSeatAnswerUrl(CC_SEAT), {
    endpoint: 'letibot',
    content: 'deploy',
    question: 'which database?',
    text: 'mysql, please',
  });
  await waitFor(() => expect(input).toHaveValue(''));
});

test("a refused answer shows head-api's own sentence, and a repeat says the reply that stands", async () => {
  answer([seat()], [QUESTION_ROW], []);
  mockPost.mockRejectedValueOnce({
    response: {
      data: {
        error: {
          code: 'no_question',
          message: '`deploy` is not waiting on that question any more',
        },
      },
    },
  });
  await openCcSeat();
  const question = await screen.findByTestId('letibot-seat-question');
  fireEvent.click(within(question).getAllByTestId('letibot-seat-question-option')[0]);
  const error = await screen.findByTestId('letibot-seat-question-error');
  expect(error).toHaveTextContent('`deploy` is not waiting on that question any more');
  expect(error).toHaveAttribute('data-code', 'no_question');

  mockPost.mockResolvedValueOnce({ already: true, reply: 'the operator chose "postgres"' });
  fireEvent.click(within(question).getAllByTestId('letibot-seat-question-option')[0]);
  expect(await screen.findByTestId('letibot-seat-question-already')).toHaveTextContent(
    'Already answered: the operator chose "postgres"',
  );
  expect(screen.queryByTestId('letibot-seat-question-error')).toBeNull();
});

test('an answered question shows its reply and no form', async () => {
  answer(
    [seat()],
    [
      todo({
        content: 'deploy',
        needs: [{ kind: 'answered', content: 'which database?', reply: 'the operator chose "x"' }],
      }),
    ],
    [],
  );
  await openCcSeat();
  fireEvent.click(await screen.findByTestId('letibot-board-row-title'));
  expect(await screen.findByTestId('letibot-seat-todo-answered')).toHaveTextContent(
    'Answered: the operator chose "x"',
  );
  expect(screen.queryByTestId('letibot-seat-question')).toBeNull();
  expect(screen.queryByTestId('letibot-board-wait')).toBeNull();
});

test("only the operator's row has a tick, and it moves the row by PATCH", async () => {
  answer(
    [seat()],
    [todo({ content: 'write the doc', status: 'pending', by: 'operator' }), todo()],
    [],
  );
  mockPatch.mockResolvedValue({ accepted: true, changed: true });
  await openCcSeat();

  const rows = await screen.findAllByTestId('letibot-seat-todo-row');
  const byWords = (words: string) => rows.find((r) => r.getAttribute('data-content') === words)!;
  expect(within(byWords('review the routes')).queryByTestId('letibot-seat-todo-check')).toBeNull();
  const tick = within(byWords('write the doc')).getByTestId('letibot-seat-todo-check');
  expect(tick).toHaveAttribute('aria-checked', 'false');
  expect(tick).toHaveAttribute('aria-label', 'Mark done: write the doc');
  fireEvent.click(tick);
  await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
  expect(mockPatch).toHaveBeenCalledWith(letibotSeatMoveUrl(CC_SEAT), {
    endpoint: 'letibot',
    content: 'write the doc',
    status: 'completed',
  });
});

test("a finished row of the operator's reopens, and a refused move says why", async () => {
  answer([seat()], [todo({ content: 'write the doc', status: 'completed', by: 'operator' })], []);
  mockPatch.mockRejectedValue({
    response: { data: { error: { code: 'no_daemon', message: 'no daemon answers for box2' } } },
  });
  await openCcSeat();
  fireEvent.click(await filterChip('done'));

  const tick = await screen.findByTestId('letibot-seat-todo-check');
  expect(tick).toHaveAttribute('aria-checked', 'true');
  expect(tick).toHaveAttribute('aria-label', 'Reopen: write the doc');
  fireEvent.click(tick);
  await waitFor(() =>
    expect(mockPatch).toHaveBeenCalledWith(letibotSeatMoveUrl(CC_SEAT), {
      endpoint: 'letibot',
      content: 'write the doc',
      status: 'pending',
    }),
  );
  expect(await screen.findByTestId('letibot-seat-todo-move-error')).toHaveTextContent(
    'no daemon answers for box2',
  );
});

test('the board reads questions first, then work in progress, then the newest rows', async () => {
  answer(
    [seat()],
    [
      todo({ content: 'oldest', status: 'pending' }),
      todo({ content: 'doing it', status: 'in_progress' }),
      todo({ content: 'newest', status: 'pending' }),
    ],
    [],
  );
  await openCcSeat();
  const rows = await screen.findAllByTestId('letibot-seat-todo-row');
  expect(rows.map((r) => r.getAttribute('data-content'))).toEqual(['doing it', 'newest', 'oldest']);
  expect(screen.getByTestId('letibot-board-counts')).toHaveTextContent(
    '0 for you · 1 doing · 3 open',
  );
});

test('a title folds its detail, which unfolds on a tap with every wait in full', async () => {
  answer(
    [seat()],
    [
      todo({
        content: 'Land the stack — rebase on main, gate, then hand to the queue',
        needs: [{ kind: 'external', content: 'cc@dead reports', since_ms: Date.now() - 3_600_000 }],
      }),
    ],
    [],
  );
  await openCcSeat();
  const title = await screen.findByTestId('letibot-board-row-title');
  expect(title).toHaveTextContent(/^Land the stack$/);
  expect(screen.getByTestId('letibot-board-wait')).toHaveTextContent('cc@dead reports1h');
  expect(screen.queryByTestId('letibot-board-row-detail')).toBeNull();
  fireEvent.click(title);
  expect(await screen.findByTestId('letibot-board-row-detail')).toHaveTextContent(
    'rebase on main, gate, then hand to the queue',
  );
});

test('a child wait opens the session it names when head-api lists it', async () => {
  const child = 's-1798018507693923190';
  mockGet.mockImplementation((url: string) => {
    if (url.includes('/todos')) {
      return Promise.resolve({
        seat: CC_SEAT,
        rows: [
          todo({ content: 'collect', needs: [{ kind: 'child', content: child, ref: child }] }),
        ],
      });
    }
    if (url.includes('/messages')) {
      return Promise.resolve({ messages: [], last_seq: 0 });
    }
    if (url.includes('/sessions')) {
      return Promise.resolve({
        sessions: [{ id: child, title: 'rooms fix', model_id: 'rooms fix@box2' }],
      });
    }
    return Promise.resolve({ seats: [seat()] });
  });
  await openCcSeat();
  const chip = await screen.findByRole('button', { name: /rooms fix/ });
  expect(chip).toHaveAttribute('data-kind', 'child');
  fireEvent.click(chip);
  expect(mockOpenSession).toHaveBeenCalledWith(expect.objectContaining({ id: child }));
});

test('the operator adds a row from the board, through the filing route', async () => {
  answer([seat()], [todo()], []);
  mockPost.mockResolvedValue({ seat: CC_SEAT, content: 'check the reflow', line_seq: null });
  await openCcSeat();
  const input = await screen.findByTestId('letibot-board-add-input');
  fireEvent.change(input, { target: { value: ' check the reflow ' } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
  await waitFor(() =>
    expect(mockPost).toHaveBeenCalledWith(expect.stringContaining('/seats/'), {
      endpoint: 'letibot',
      content: 'check the reflow',
    }),
  );
  await waitFor(() => expect(input).toHaveValue(''));
});

test('quiet rows are set aside together after a second press, one move each', async () => {
  const old = Date.now() - 3 * 24 * 3_600_000;
  const quiet = (content: string) =>
    todo({
      content,
      status: 'pending',
      needs: [{ kind: 'external', content: 'x', since_ms: old }],
    });
  answer([seat()], [quiet('first stale'), quiet('second stale'), todo()], []);
  mockPatch.mockResolvedValue({ accepted: true, changed: true });
  await openCcSeat();
  fireEvent.click(await filterChip('quiet'));
  expect(await screen.findAllByTestId('letibot-seat-todo-row')).toHaveLength(2);
  const button = screen.getByTestId('letibot-board-aside-all-button');
  expect(button).toHaveTextContent('Set 2 rows aside');
  fireEvent.click(button);
  expect(mockPatch).not.toHaveBeenCalled();
  expect(button).toHaveTextContent('Confirm: set 2 rows aside');
  fireEvent.click(button);
  await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(2));
  expect(mockPatch).toHaveBeenCalledWith(letibotSeatMoveUrl(CC_SEAT), {
    endpoint: 'letibot',
    content: 'second stale',
    status: 'postponed',
  });
});

test('a model row unfolds to a Set aside that moves it by PATCH', async () => {
  answer([seat()], [todo({ content: 'stale row', status: 'pending' })], []);
  mockPatch.mockResolvedValue({ accepted: true, changed: true });
  await openCcSeat();
  fireEvent.click(await screen.findByTestId('letibot-board-row-title'));
  fireEvent.click(await screen.findByTestId('letibot-board-aside'));
  await waitFor(() =>
    expect(mockPatch).toHaveBeenCalledWith(letibotSeatMoveUrl(CC_SEAT), {
      endpoint: 'letibot',
      content: 'stale row',
      status: 'postponed',
    }),
  );
});

test('the roster previews the newest work, not the oldest rows', async () => {
  answer(
    [
      seat({
        open_rows: [
          todo({ content: 'old stale row', status: 'pending' }),
          todo({ content: 'middle row', status: 'pending' }),
          todo({ content: 'today — with a detail', status: 'pending' }),
        ],
      }),
    ],
    [],
    [],
  );
  renderPanel();
  const previews = await screen.findAllByTestId('letibot-seat-open-row');
  expect(previews[0]).toHaveTextContent('today');
  expect(previews[0]).not.toHaveTextContent('with a detail');
  expect(previews[1]).toHaveTextContent('middle row');
});
