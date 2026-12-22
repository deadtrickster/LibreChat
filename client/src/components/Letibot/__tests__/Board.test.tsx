import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LetibotTodo } from 'librechat-data-provider';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPatch = jest.fn();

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

/** The English copy the board is specified in, so a test reads as the user does. */
jest.mock('~/hooks', () => ({
  useLocalize: () => {
    const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
    return (key: string, options?: Record<string, unknown>) => {
      const template = english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    };
  },
}));

import BoardTab from '../Board';
import { todoStatusLabel } from '../Board';
import { letibotTodosUrl, todoIsWritable } from '~/data-provider/Letibot/todos';

const todo = (over: Partial<LetibotTodo>): LetibotTodo => ({
  content: 'a row',
  status: 'pending',
  by: 'operator',
  needs: [],
  ...over,
});

const refusal = (status: number, code: string, message = code) => ({
  response: { status, data: { error: { code, message } } },
});

function renderBoard() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BoardTab endpoint="letibot" model="e2e-session@staging" enabled />
    </QueryClientProvider>,
  );
}

const row = (content: string) =>
  screen.getByText(content).closest('[data-testid="letibot-todo-row"]');

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockPatch.mockReset();
});

test('every row is read with its status, its author and the rows it waits on', async () => {
  mockGet.mockResolvedValue({
    todos: [
      todo({
        content: 'Draft the route',
        status: 'in_progress',
        by: 'model',
        needs: [{ kind: 'row', content: 'Write the golden' }],
      }),
      todo({ content: 'Write the golden', status: 'pending', by: 'operator' }),
    ],
  });
  renderBoard();
  expect(await screen.findByText('Draft the route')).toBeInTheDocument();
  expect(mockGet).toHaveBeenCalledWith(letibotTodosUrl('letibot', 'e2e-session@staging'));
  const model = row('Draft the route') as HTMLElement;
  expect(model).toHaveAttribute('data-writable', 'false');
  expect(model).toHaveAttribute('data-status', 'in_progress');
  expect(within(model).getByTestId('letibot-todo-status')).toHaveTextContent('In progress');
  expect(within(model).getByTestId('letibot-todo-by')).toHaveTextContent('by the model');
  expect(within(model).getByTestId('letibot-todo-needs')).toHaveTextContent(
    'waiting on: Write the golden',
  );
  const own = row('Write the golden') as HTMLElement;
  expect(own).toHaveAttribute('data-writable', 'true');
  expect(within(own).getByTestId('letibot-todo-by')).toHaveTextContent('by you');
});

test('only an operator row is writable; a model row is not a control', () => {
  expect(todoIsWritable(todo({ by: 'operator' }))).toBe(true);
  expect(todoIsWritable(todo({ by: 'model' }))).toBe(false);
  expect(todoIsWritable(todo({ by: 'Parent s-1' }))).toBe(false);
});

test("a tick moves the row's state at once, and the daemon's answer keeps it", async () => {
  // The board as the daemon holds it: the read-back after a write answers what was written.
  let held = [todo({ content: 'Write the golden' })];
  mockGet.mockImplementation(() => Promise.resolve({ todos: held }));
  mockPatch.mockImplementation((_url: string, body: { content: string; status: string }) => {
    held = held.map((row) => ({ ...row, status: body.status as LetibotTodo['status'] }));
    return Promise.resolve({
      accepted: true,
      content: body.content,
      status: body.status,
      by: 'operator',
    });
  });
  renderBoard();
  fireEvent.click(await screen.findByTestId('letibot-todo-check'));
  await waitFor(() => expect(row('Write the golden')).toHaveAttribute('data-status', 'completed'));
  const moved = row('Write the golden') as HTMLElement;
  expect(within(moved).getByTestId('letibot-todo-check')).toHaveAttribute('aria-checked', 'true');
  expect(mockPatch).toHaveBeenCalledWith(
    expect.stringContaining('/api/letibot/todos'),
    expect.objectContaining({
      endpoint: 'letibot',
      model: 'e2e-session@staging',
      content: 'Write the golden',
      status: 'completed',
    }),
  );
  // A tick on a done row puts it back.
  fireEvent.click(within(moved).getByTestId('letibot-todo-check'));
  await waitFor(() => expect(row('Write the golden')).toHaveAttribute('data-status', 'pending'));
});

test("a move the daemon refuses is rolled back, and the board says it was the model's", async () => {
  mockGet.mockResolvedValue({
    todos: [todo({ content: 'Draft the route', status: 'in_progress', by: 'operator' })],
  });
  // The daemon refuses this one move: a row the TUI moved to the model's half meanwhile.
  mockPatch.mockRejectedValue(refusal(403, 'not_yours', 'that row was written by `model`'));
  renderBoard();
  fireEvent.click(await screen.findByTestId('letibot-todo-check'));
  const error = await screen.findByTestId('letibot-todo-error');
  expect(error).toHaveAttribute('data-code', 'not_yours');
  expect(error).toHaveTextContent("That row is the model's");
  // The tick it drew first is taken back.
  await waitFor(() => expect(row('Draft the route')).toHaveAttribute('data-status', 'in_progress'));
  expect(screen.queryByTestId('letibot-todo-error')?.textContent).toContain("model's");
});

test('a row added from the form lands at once, and a refusal takes it off again', async () => {
  const held: LetibotTodo[] = [];
  mockGet.mockImplementation(() => Promise.resolve({ todos: [...held] }));
  mockPost.mockImplementation((_url: string, body: { content: string }) => {
    held.push(todo({ content: body.content }));
    return Promise.resolve({
      accepted: true,
      content: body.content,
      status: 'pending',
      by: 'operator',
    });
  });
  renderBoard();
  await screen.findByTestId('letibot-todos-empty');
  const input = screen.getByTestId('letibot-todo-add').querySelector('input') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Pin the card dock' } });
  fireEvent.submit(screen.getByTestId('letibot-todo-add'));
  const added = await screen.findByTestId('letibot-todo-row');
  expect(added).toHaveTextContent('Pin the card dock');
  expect(added).toHaveAttribute('data-writable', 'true');
  expect(input.value).toBe('');
  expect(mockPost).toHaveBeenCalledWith(
    expect.stringContaining('/api/letibot/todos'),
    expect.objectContaining({ content: 'Pin the card dock', endpoint: 'letibot' }),
  );

  // The same words again: the daemon says the row is already there, and it is not added twice.
  mockPost.mockRejectedValue(refusal(409, 'already_there'));
  fireEvent.change(input, { target: { value: 'Pin the card dock' } });
  fireEvent.submit(screen.getByTestId('letibot-todo-add'));
  expect(await screen.findByTestId('letibot-todo-error')).toHaveAttribute(
    'data-code',
    'already_there',
  );
  expect(screen.getAllByTestId('letibot-todo-row')).toHaveLength(1);
});

test('an empty board says so, and a key that is not an owner says why', async () => {
  mockGet.mockResolvedValue({ todos: [] });
  const first = renderBoard();
  expect(await screen.findByTestId('letibot-todos-empty')).toHaveTextContent('no rows yet');
  first.unmount();

  mockGet.mockRejectedValue(refusal(403, 'not_owner'));
  renderBoard();
  const refused = await screen.findByTestId('letibot-todos-empty');
  expect(refused).toHaveAttribute('data-code', 'not_owner');
  expect(refused).toHaveTextContent('pair an owner key');
});

test('the five words read in words, and a sixth reads as itself', () => {
  const words: Record<string, string> = {
    pending: 'Pending',
    in_progress: 'In progress',
    completed: 'Completed',
    postponed: 'Postponed',
    cancelled: 'Cancelled',
  };
  // `todoStatusLabel` takes the localize function, so the table of English is read through the
  // same template the component uses.
  const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
  const fake = (key: string) => english[key] ?? key;
  for (const [status, label] of Object.entries(words)) {
    expect(todoStatusLabel(fake, status)).toBe(label);
  }
  expect(todoStatusLabel(fake, 'paused')).toBe('paused');
});
