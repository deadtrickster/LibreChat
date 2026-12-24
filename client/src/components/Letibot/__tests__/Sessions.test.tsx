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

import LetibotSessionsPanel from '../Sessions';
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

test('sessions are grouped by box, and the head’s own box is named from the handle', async () => {
  renderPanel([
    session({ id: 's-1', host: 'local' }),
    session({ id: 's-2', host: 'box1', title: 'Trip notes' }),
    session({ id: 's-3', host: 'local', title: 'Release notes' }),
    session({ id: 's-4', host: 'local', model_id: 'bare', title: 'No box' }),
  ]);

  const groups = await screen.findAllByTestId('letibot-session-group');
  expect(groups).toHaveLength(3);
  expect(within(groups[0]).getByRole('heading')).toHaveTextContent(/^lab1$/);
  expect(within(groups[1]).getByRole('heading')).toHaveTextContent('box1');
  expect(within(groups[2]).getByRole('heading')).toHaveTextContent('unknown box');
  expect(within(groups[0]).getAllByRole('button')).toHaveLength(2);
  expect(within(groups[1]).getAllByRole('button')).toHaveLength(1);
  expect(screen.getByTestId('letibot-sessions-hint')).toHaveTextContent(
    'Sessions with remote control on. Others: /remote-control on in the TUI',
  );
});

test('a row falls back to the session model and names the llm, the activity and its cards', async () => {
  renderPanel([session({ title: '', open_cards: 2 })]);

  const row = await screen.findByTestId('letibot-session-row');
  expect(row).toHaveTextContent('app@lab1');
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

test('a key that cannot list sessions is told to pair an owner key', async () => {
  mockGet.mockRejectedValue({
    response: { status: 403, data: { error: { code: 'not_owner' } } },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LetibotSessionsPanel />
    </QueryClientProvider>,
  );

  expect(
    await screen.findByText('This key cannot list sessions - pair an owner key'),
  ).toBeInTheDocument();
  expect(mockPost).not.toHaveBeenCalled();
});

test('a head with no sessions says so', async () => {
  renderPanel([]);
  expect(await screen.findByText(/No sessions stored/)).toBeInTheDocument();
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
