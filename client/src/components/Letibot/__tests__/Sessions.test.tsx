import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LetibotSession } from '~/data-provider/Letibot/sessions';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockRefreshModels = jest.fn();
const mockOpen = jest.fn();
const mockUseLetibotEndpoint = jest.fn(() => 'letibot');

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

jest.mock('~/data-provider/Endpoints/refreshModels', () => ({
  refreshEndpointModels: (...args: unknown[]) => mockRefreshModels(...args),
}));

jest.mock('~/hooks/Letibot/useOpenLetibotSession', () => () => mockOpen);
jest.mock('~/hooks/Letibot/useLetibotEndpoint', () => () => mockUseLetibotEndpoint());

/** The English copy the panel is specified in, so a test reads as the user does. */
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

import LetibotSessionsPanel, { heldTooltip, isHeldElsewhere } from '../Sessions';
import { letibotSessionsUrl, letibotWakeUrl } from '~/data-provider/Letibot/sessions';

const MINUTE = 60_000;

function session(over: Partial<LetibotSession> = {}): LetibotSession {
  return {
    id: 's-1',
    title: 'Fix the flaky test',
    model_id: 'app@lab1',
    llm: 'glm',
    workspace: '/home/alex/projects/app',
    host: 'local',
    state: 'running',
    live: true,
    remote_control: false,
    last_activity_ms: Date.now() - 5 * MINUTE,
    open_cards: 0,
    ...over,
  };
}

function renderPanel(sessions: LetibotSession[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockGet.mockResolvedValue({ sessions });
  return render(
    <QueryClientProvider client={client}>
      <LetibotSessionsPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockUseLetibotEndpoint.mockReturnValue('letibot');
  mockRefreshModels.mockResolvedValue(undefined);
});

test('sessions are grouped by box in name order, the head’s own box named from the handle', async () => {
  renderPanel([
    session({ id: 's-1', host: 'local' }),
    session({ id: 's-2', host: 'box1', title: 'Trip notes' }),
    session({ id: 's-3', host: 'local', title: 'Release notes' }),
    session({ id: 's-4', host: 'local', model_id: 'bare', title: 'No box' }),
  ]);

  const groups = await screen.findAllByTestId('letibot-session-group');
  expect(groups).toHaveLength(3);
  expect(within(groups[0]).getByRole('heading')).toHaveTextContent('box1');
  expect(within(groups[1]).getByRole('heading')).toHaveTextContent(/^lab1$/);
  expect(within(groups[2]).getByRole('heading')).toHaveTextContent('unknown box');
  expect(within(groups[0]).getAllByRole('button')).toHaveLength(1);
  expect(within(groups[1]).getAllByRole('button')).toHaveLength(2);
  expect(screen.getByTestId('letibot-sessions-hint')).toHaveTextContent(
    'Sessions with remote control on. Others: /remote-control on in the TUI',
  );
});

test('a row falls back to its folder and names its state, the llm, the activity and its cards', async () => {
  renderPanel([session({ title: '', open_cards: 2 })]);

  const row = await screen.findByTestId('letibot-session-row');
  expect(row).toHaveTextContent('app');
  expect(row).not.toHaveTextContent('app@lab1');
  expect(within(row).getByTestId('letibot-session-detail')).toHaveTextContent(/^Running · glm · /);
  expect(row).toHaveTextContent('glm');
  expect(row).toHaveTextContent(/ago|now/);
  expect(within(row).getByTestId('letibot-session-cards')).toHaveTextContent('2');
});

test('a live row opens the chat with that session and wakes nothing', async () => {
  const live = session({ id: 's-live' });
  renderPanel([live]);

  fireEvent.click(await screen.findByRole('button', { name: /Fix the flaky test/ }));
  expect(mockOpen).toHaveBeenCalledWith(live);
  expect(mockPost).not.toHaveBeenCalled();
});

test('a stopped row wakes the session, then opens it, and the model list is read again', async () => {
  let resolveWake: (value: { session: LetibotSession }) => void = () => {};
  const stopped = session({ id: 's-stopped', state: 'stopped', live: false });
  const woken = { ...stopped, state: 'idle' as const, live: true };
  mockPost.mockReturnValue(
    new Promise<{ session: LetibotSession }>((resolve) => {
      resolveWake = resolve;
    }),
  );
  renderPanel([stopped]);

  const row = await screen.findByTestId('letibot-session-row');
  fireEvent.click(within(row).getByRole('button'));
  expect(await screen.findByText('Waking...')).toBeInTheDocument();

  resolveWake({ session: woken });
  await waitFor(() => expect(mockOpen).toHaveBeenCalledWith(woken));
  expect(mockPost).toHaveBeenCalledWith(letibotWakeUrl('s-stopped'), { endpoint: 'letibot' });
  expect(mockRefreshModels).toHaveBeenCalled();
});

test('a wake held by another machine says so and can be tried again', async () => {
  const stopped = session({ id: 's-held', state: 'stopped', live: false });
  mockPost.mockRejectedValue({
    response: { status: 409, data: { error: { code: 'held_elsewhere' } } },
  });
  renderPanel([stopped]);

  const row = await screen.findByTestId('letibot-session-row');
  fireEvent.click(within(row).getByRole('button'));
  expect(await screen.findByText('Held by another machine')).toBeInTheDocument();
  expect(mockOpen).not.toHaveBeenCalled();

  fireEvent.click(screen.getByTestId('letibot-session-retry'));
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
  expect(mockPost).toHaveBeenLastCalledWith(letibotWakeUrl('s-held'), { endpoint: 'letibot' });
});

test('a session that is no longer stored says so', async () => {
  mockPost.mockRejectedValue({
    response: { status: 404, data: { error: { code: 'not_in_store' } } },
  });
  renderPanel([session({ id: 's-gone', state: 'stopped', live: false })]);

  const row = await screen.findByTestId('letibot-session-row');
  fireEvent.click(within(row).getByRole('button'));
  expect(await screen.findByText('No longer stored')).toBeInTheDocument();
});

test('a key that cannot list sessions is told only the owner key lists them', async () => {
  mockGet.mockRejectedValue({
    response: { status: 403, data: { error: { code: 'not_owner' } } },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LetibotSessionsPanel />
    </QueryClientProvider>,
  );

  expect(await screen.findByText("Only the owner's key lists sessions")).toBeInTheDocument();
  expect(mockPost).not.toHaveBeenCalled();
});

test('a head with no sessions says so', async () => {
  renderPanel([]);
  expect(await screen.findByText('No sessions yet.')).toBeInTheDocument();
});

test('the list is asked for with the endpoint the panel was opened for', async () => {
  renderPanel([session()]);
  await waitFor(() => expect(mockGet).toHaveBeenCalledWith(letibotSessionsUrl('letibot')));
});

test('with no letibot endpoint configured the panel offers no rows', async () => {
  mockUseLetibotEndpoint.mockReturnValue('');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LetibotSessionsPanel />
    </QueryClientProvider>,
  );

  await waitFor(() => expect(mockGet).not.toHaveBeenCalled());
  expect(screen.queryByTestId('letibot-session-row')).toBeNull();
});

test('a titled row names its folder, and an untitled one with no folder says so', async () => {
  renderPanel([
    session({ id: 's-a', title: 'Fix the flaky test' }),
    session({ id: 's-b', title: '', workspace: '', model_id: 'untitled@lab1' }),
  ]);

  const rows = await screen.findAllByTestId('letibot-session-row');
  expect(within(rows[0]).getByTestId('letibot-session-detail')).toHaveTextContent(
    /^Running · app · glm/,
  );
  expect(rows[1]).toHaveTextContent('Untitled session');
  expect(rows[1]).not.toHaveTextContent('untitled@lab1');
});

test('a session that is not live is an empty ring that reads Asleep, and only it offers Wake', async () => {
  renderPanel([
    session({ id: 's-live', state: 'idle', live: true }),
    session({ id: 's-idle', state: 'idle', live: false, title: 'Idle but gone' }),
  ]);

  const rows = await screen.findAllByTestId('letibot-session-row');
  expect(within(rows[0]).getByTestId('letibot-session-dot')).toHaveClass('bg-status-success');
  expect(within(rows[0]).queryByTestId('letibot-session-wake')).toBeNull();
  expect(within(rows[1]).getByTestId('letibot-session-dot')).not.toHaveClass('bg-status-success');
  expect(within(rows[1]).getByTestId('letibot-session-detail')).toHaveTextContent(/^Asleep/);
  expect(within(rows[1]).getByTestId('letibot-session-wake')).toBeInTheDocument();
});

test('a long list offers a filter over titles, folders and boxes', async () => {
  const many = Array.from({ length: 9 }, (_, n) =>
    session({ id: `s-${n}`, title: `Task ${n}`, workspace: `/w/folder${n}` }),
  );
  renderPanel(many);

  const filter = await screen.findByTestId('letibot-sessions-filter');
  fireEvent.change(filter, { target: { value: 'folder3' } });
  const rows = screen.getAllByTestId('letibot-session-row');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toHaveTextContent('Task 3');
  fireEvent.change(filter, { target: { value: 'nothing like it' } });
  expect(screen.getByTestId('letibot-sessions-no-match')).toBeInTheDocument();
});

test('a short list has no filter', async () => {
  renderPanel([session()]);
  await screen.findByTestId('letibot-session-row');
  expect(screen.queryByTestId('letibot-sessions-filter')).toBeNull();
});

const HOLD = { box: 'box2', head: '/home/alex/projects/app', pid: 4242, since_ms: 1766412345678 };

test('a held row says where it is held, names the head in its tooltip, and offers no Wake', async () => {
  mockPost.mockReset();
  renderPanel([
    session({ id: 's-held', state: 'stopped', live: false, held: HOLD }),
    session({ id: 's-asleep', state: 'stopped', live: false, held: null, title: 'Asleep one' }),
  ]);

  const rows = await screen.findAllByTestId('letibot-session-row');
  const held = rows.find((row) => row.dataset.sessionId === 's-held') as HTMLElement;
  const asleep = rows.find((row) => row.dataset.sessionId === 's-asleep') as HTMLElement;

  expect(held).toHaveAttribute('data-held', 'true');
  expect(within(held).getByTestId('letibot-session-held')).toHaveTextContent('Held on box2');
  expect(within(held).getByTestId('letibot-session-held')).toHaveAttribute(
    'title',
    'Held by the head in /home/alex/projects/app (pid 4242)',
  );
  expect(within(held).queryByTestId('letibot-session-wake')).toBeNull();
  expect(within(held).queryByRole('button')).toBeNull();
  expect(within(held).queryByTestId('letibot-session-dot')).toBeNull();
  expect(within(held).getByTestId('letibot-session-detail')).not.toHaveTextContent('Asleep');
  fireEvent.click(within(held).getByText('Held on box2'));
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockOpen).not.toHaveBeenCalled();

  /* A row nobody holds keeps the Asleep ring and its Wake. */
  expect(asleep).toHaveAttribute('data-held', 'false');
  expect(within(asleep).getByTestId('letibot-session-dot')).toHaveClass('border');
  expect(within(asleep).getByTestId('letibot-session-detail')).toHaveTextContent(/^Asleep/);
  expect(within(asleep).getByTestId('letibot-session-wake')).toBeInTheDocument();
});

test('the hold reads its head when known, else the pid, and only a row not live is held', () => {
  const localize = (key: string, vars?: Record<string, unknown>) =>
    `${key}:${JSON.stringify(vars ?? {})}`;
  const held = session({ live: false, held: HOLD });
  expect(heldTooltip(held, localize as never)).toBe(
    'com_ui_letibot_sessions_held_head:{"head":"/home/alex/projects/app","pid":4242}',
  );
  expect(
    heldTooltip(session({ live: false, held: { ...HOLD, head: null } }), localize as never),
  ).toBe('com_ui_letibot_sessions_held_pid:{"pid":4242}');
  expect(heldTooltip(session({ held: null }), localize as never)).toBe('');
  expect(isHeldElsewhere(held)).toBe(true);
  expect(isHeldElsewhere(session({ live: true, held: HOLD }))).toBe(false);
  expect(isHeldElsewhere(session({ live: false }))).toBe(false);
});
