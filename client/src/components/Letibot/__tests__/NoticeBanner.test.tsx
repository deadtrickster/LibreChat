import React from 'react';
import { createStore, Provider } from 'jotai';
import { ChatContext } from '@librechat/chat/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { LetibotNotice, LetibotSessionStatus } from 'librechat-data-provider';
import NoticeBanner, { LETIBOT_INFO_NOTICE_MS } from '../NoticeBanner';
import { letibotStatusKey } from '~/data-provider/Letibot/session';
import { letibotNoticeArrivedAtom } from '../state';

const mockGet = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
    },
  };
});

const SESSION = { conversationId: 'c-1', endpoint: 'letibot', model: 'e2e-session@staging' };
const NOW = 1_760_000_000_000;

const notice = (over: Partial<LetibotNotice> = {}): LetibotNotice => ({
  version: 1,
  level: 'warn',
  kind: 'stall',
  text: 'The provider has not answered for 90 s.',
  since_ms: NOW - 2 * 60_000,
  model: 'e2e-session@staging',
  follow: null,
  ...over,
});

const status = (over: Partial<LetibotSessionStatus> = {}): LetibotSessionStatus => ({
  model: 'e2e-session@staging',
  llm: 'mock-llm',
  state: 'idle',
  notice: notice(),
  context_tokens: 1000,
  context_window: 200000,
  ...over,
});

/** A tab switch: React Query refetches on window focus through `visibilitychange`. */
async function refocus() {
  await act(async () => {
    const set = (value: string) => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    };
    set('hidden');
    set('visible');
  });
}

type Chat = { isSubmitting?: boolean; regenerate?: jest.Mock; messages?: unknown[] };

/** The banner of one conversation, as the composer mounts it, with the chat around it. */
function renderBanner({
  chat = {},
  status: initial = status(),
  arrival = null,
}: {
  chat?: Chat;
  status?: LetibotSessionStatus | null;
  arrival?: { conversationId: string } | null;
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  if (initial) {
    // What the last read of this session said, and what the next read says until a test says otherwise.
    client.setQueryData(letibotStatusKey(SESSION.endpoint, SESSION.model), initial);
    mockGet.mockResolvedValue(initial);
  }
  if (arrival) {
    store.set(letibotNoticeArrivedAtom, { conversationId: arrival.conversationId, at: NOW });
  }
  const regenerate = chat.regenerate ?? jest.fn();
  const messages = chat.messages ?? [];
  const view = render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <ChatContext.Provider
          value={
            {
              isSubmitting: chat.isSubmitting ?? false,
              regenerate,
              latestMessageId: (messages[messages.length - 1] as { messageId?: string } | undefined)
                ?.messageId,
              getMessages: () => messages,
            } as never
          }
        >
          <NoticeBanner {...SESSION} />
          <textarea id="prompt-textarea" data-testid="draft" />
        </ChatContext.Provider>
      </QueryClientProvider>
    </Provider>,
  );
  return { ...view, store, regenerate, client };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  mockGet.mockReset();
  mockGet.mockResolvedValue(status());
});

afterEach(() => {
  jest.useRealTimers();
});

test('a warning is one line in its colour, with how long it has stood and a Dismiss', async () => {
  renderBanner();

  const banner = await screen.findByTestId('notice');
  expect(banner).toHaveAttribute('data-level', 'warn');
  expect(banner).toHaveAttribute('data-kind', 'stall');
  expect(banner).toHaveAttribute('role', 'status');
  expect(banner).toHaveAttribute('aria-live', 'polite');
  expect(banner).toHaveClass('text-status-warning', 'border-status-warning-border');
  expect(screen.getByTestId('notice-body')).toHaveTextContent(
    'The provider has not answered for 90 s.',
  );
  expect(screen.getByText('since 2m')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
  expect(screen.queryByTestId('notice-action-retry')).toBeNull();
  expect(mockGet).toHaveBeenCalledWith(
    '/api/letibot/status?endpoint=letibot&model=e2e-session%40staging',
  );
});

test("head-api's since_ms is an age: it counts back from the read, and zero shows no since", async () => {
  const { client } = renderBanner({ status: status({ notice: notice({ since_ms: 5 * 60_000 }) }) });
  expect(await screen.findByText('since 5m')).toBeInTheDocument();

  act(() => {
    client.setQueryData(
      letibotStatusKey(SESSION.endpoint, SESSION.model),
      status({ notice: notice({ since_ms: 0 }) }),
    );
  });
  await screen.findByTestId('notice');
  expect(screen.queryByTestId('notice-since')).toBeNull();
  expect(screen.getByTestId('notice')).not.toHaveTextContent('20811d');
});

test('the text takes two lines before it is cut, and keeps the whole sentence for a phone', async () => {
  renderBanner({
    status: status({ notice: notice({ text: 'A sentence long enough to be cut on a phone.' }) }),
  });

  const body = await screen.findByTestId('notice-body');
  expect(body).toHaveClass('min-w-0', 'grow', 'basis-32');
  const line = body.querySelector('span');
  expect(line).toHaveClass('line-clamp-2');
  expect(line).not.toHaveClass('truncate');
  expect(line).toHaveAttribute('title', 'A sentence long enough to be cut on a phone.');
});

test('a pinned control is a phone tap target, not the 28px chip an inline notice wears', async () => {
  renderBanner({
    status: status({
      notice: notice({ level: 'error', kind: 'turn_failed', text: 'The turn failed.' }),
    }),
  });

  // jsdom has no layout, so what a unit test can hold is the role: the theme's button height, which
  // is 40px and what the reflow gate measures, and the 40px square for the cross.
  const retry = await screen.findByTestId('notice-action-retry');
  const dismiss = screen.getByTestId('notice-action-dismiss');
  expect(retry).toHaveClass('h-theme-button');
  expect(dismiss).toHaveClass('size-theme-button');

  // And they are one group: a line too tight for both moves both, never the cross alone.
  expect(retry.parentElement).toBe(dismiss.parentElement);
});

test('an error offers Retry, which sends the last user message again once no turn runs', async () => {
  const { regenerate } = renderBanner({
    status: status({
      notice: notice({ level: 'error', kind: 'turn_failed', text: 'The turn failed.' }),
    }),
    chat: {
      isSubmitting: true,
      messages: [
        { messageId: 'user-1', isCreatedByUser: true, parentMessageId: null },
        { messageId: 'assistant-1', isCreatedByUser: false, parentMessageId: 'user-1' },
      ],
    },
  });

  const banner = await screen.findByTestId('notice');
  expect(banner).toHaveAttribute('data-level', 'error');
  expect(banner).toHaveClass('text-status-error');
  const retry = screen.getByTestId('notice-action-retry');
  expect(retry).toBeDisabled();

  fireEvent.click(retry);
  expect(regenerate).not.toHaveBeenCalled();
});

test('Retry resends the response to the last user message, or that message when it had none', async () => {
  const first = renderBanner({
    status: status({ notice: notice({ level: 'error' }) }),
    chat: {
      messages: [
        { messageId: 'user-1', isCreatedByUser: true, parentMessageId: null },
        { messageId: 'assistant-1', isCreatedByUser: false, parentMessageId: 'user-1' },
      ],
    },
  });
  fireEvent.click(await screen.findByTestId('notice-action-retry'));
  expect(first.regenerate).toHaveBeenCalledWith({ parentMessageId: 'user-1' });
  first.unmount();

  const second = renderBanner({
    status: status({ notice: notice({ level: 'error' }) }),
    chat: {
      messages: [{ messageId: 'user-2', isCreatedByUser: true, parentMessageId: 'assistant-1' }],
    },
  });
  fireEvent.click(await screen.findByTestId('notice-action-retry'));
  expect(second.regenerate).toHaveBeenCalledWith({
    messageId: 'user-2',
    isCreatedByUser: true,
    parentMessageId: 'assistant-1',
  });
});

test('an info notice replaces a warning, and leaves on its own after ten seconds', async () => {
  renderBanner();
  expect(await screen.findByTestId('notice')).toHaveAttribute('data-level', 'warn');

  mockGet.mockResolvedValue(
    status({
      notice: notice({
        level: 'info',
        kind: 'limit_resumed',
        text: 'The limit lifted; the session resumed.',
        since_ms: NOW - 10_000,
      }),
    }),
  );
  await refocus();

  const banner = await screen.findByTestId('notice');
  await waitFor(() => expect(banner).toHaveAttribute('data-level', 'info'));
  // Good news pinned is the neutral box, not the info fill.
  expect(banner).toHaveClass('text-status-neutral');
  expect(screen.getByText('since 0m')).toBeInTheDocument();

  await act(async () => {
    jest.advanceTimersByTime(LETIBOT_INFO_NOTICE_MS - 1);
  });
  expect(screen.getByTestId('notice')).toBeInTheDocument();

  await act(async () => {
    jest.advanceTimersByTime(1);
  });
  expect(screen.queryByTestId('notice')).toBeNull();
});

test('a dismissed notice stays hidden across polls until a newer one', async () => {
  renderBanner();
  fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
  expect(screen.queryByTestId('notice')).toBeNull();

  // The same stall, read again: still hidden.
  await refocus();
  expect(mockGet).toHaveBeenCalledTimes(2);
  expect(screen.queryByTestId('notice')).toBeNull();

  // A second stall: shown again.
  mockGet.mockResolvedValue(status({ notice: notice({ since_ms: NOW - 60_000 }) }));
  await refocus();
  expect(await screen.findByTestId('notice')).toBeInTheDocument();
  expect(screen.getByText('since 1m')).toBeInTheDocument();
});

test('Escape dismisses while focus is inside, and the focus returns to the draft', async () => {
  renderBanner();

  const dismiss = await screen.findByRole('button', { name: 'Dismiss' });
  dismiss.focus();
  fireEvent.keyDown(dismiss, { key: 'Escape' });

  expect(screen.queryByTestId('notice')).toBeNull();
  expect(document.activeElement).toBe(screen.getByTestId('draft'));
});

test('nothing is shown while the status loads, when it cannot be read, or when nothing is wrong', async () => {
  let answer: (value: LetibotSessionStatus) => void = () => undefined;
  mockGet.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  const loading = renderBanner({ status: null });
  expect(screen.queryByTestId('notice')).toBeNull();
  await act(async () => {
    answer(status());
  });
  expect(await screen.findByTestId('notice')).toBeInTheDocument();
  loading.unmount();

  mockGet.mockRejectedValue(new Error('404'));
  renderBanner({ status: null });
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  expect(screen.queryByTestId('notice')).toBeNull();

  mockGet.mockResolvedValue(status({ notice: null }));
  renderBanner({ status: null });
  await act(async () => {
    jest.advanceTimersByTime(100);
  });
  expect(screen.queryByTestId('notice')).toBeNull();
});

test('a notice arriving in a streaming message of this chat makes the banner look again', async () => {
  renderBanner({ status: status({ notice: null }) });
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));

  const other = renderBanner({
    status: status({ notice: null }),
    arrival: { conversationId: 'c-2' },
  });
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
  other.unmount();

  const here = renderBanner({
    status: status({ notice: null }),
    arrival: { conversationId: 'c-1' },
  });
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(4));
  here.unmount();
});

test('the status is asked again every fifteen seconds while the chat is open', async () => {
  renderBanner({ status: null });
  await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));

  await act(async () => {
    jest.advanceTimersByTime(15_000);
  });
  expect(mockGet).toHaveBeenCalledTimes(2);

  await act(async () => {
    jest.advanceTimersByTime(15_000);
  });
  expect(mockGet).toHaveBeenCalledTimes(3);
});
