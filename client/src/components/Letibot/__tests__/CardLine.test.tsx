import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createStore, Provider } from 'jotai';
import { ChatContext, MessageContext } from '@librechat/chat/react';
import type { LetibotHeadCard } from 'librechat-data-provider';
import LetibotMessage from '~/components/Chat/Messages/Content/LetibotMessage';
import CardDockHost from '~/components/Chat/Input/CardDockHost';
import { cardRequestAtom } from '~/components/Chat/Messages/Content/Card/state';
import { letibotCardsHiddenKey } from '../storage';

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

jest.mock('@librechat/chat/components', () => ({
  ...jest.requireActual('@librechat/chat/components'),
  ToolCall: () => null,
}));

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

/** A card fence as a completion streams it: no req_id anywhere in the message. */
const fence = (body: string) =>
  [
    '```letibot-card',
    JSON.stringify({
      version: 1,
      kind: 'question',
      title: 'The session asks a question',
      body,
      because: '',
      target: '',
      options: [{ number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false }],
      options_note: '',
      reply: true,
      free_text: true,
      settled: false,
      note: '',
    }),
    '```',
  ].join('\n');

let cards: LetibotHeadCard[] = [];

/** The message holding one card and the dock of the same conversation, as the chat shows them. */
function renderChat(text = fence('Which database?')) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <ChatContext.Provider
          value={
            {
              ask: jest.fn(),
              conversation: { endpoint: 'letibot', conversationId: 'c-1' },
            } as never
          }
        >
          <MessageContext.Provider
            value={{ messageId: 'm-1', conversationId: 'c-1', isExpanded: false } as never}
          >
            <LetibotMessage
              text={text}
              isLetibot
              renderMarkdown={(segment) => <div data-testid="md">{segment}</div>}
            />
          </MessageContext.Provider>
          <CardDockHost conversationId="c-1" endpoint="letibot" model="session@host" />
        </ChatContext.Provider>
      </QueryClientProvider>
    </Provider>,
  );
  return store;
}

beforeEach(() => {
  cards = [card('req-1'), card('req-2', { title: 'Second question', body: 'Which port?' })];
  localStorage.clear();
  mockGet.mockImplementation((url: string) =>
    Promise.resolve(
      url.includes('/api/letibot/cards?') ? { cards } : { total: 0, conversations: [] },
    ),
  );
  mockPost.mockResolvedValue({ answered: true });
});

test('clicking an open line opens the dock at the card it names, wherever the dock was', async () => {
  renderChat();
  const dock = await screen.findByTestId('card-dock');
  expect(dock).toHaveAttribute('data-req-id', 'req-1');

  fireEvent.click(screen.getByTestId('card-next'));
  expect(dock).toHaveAttribute('data-req-id', 'req-2');

  fireEvent.click(screen.getByTestId('card'));
  await waitFor(() => expect(dock).toHaveAttribute('data-req-id', 'req-1'));
  expect(screen.getByTestId('card-count')).toHaveTextContent('1 of 2');
});

test('a line whose card the dock does not hold leaves the dock where it is', async () => {
  const store = renderChat(fence('Which host?'));
  const dock = await screen.findByTestId('card-dock');
  expect(dock).toHaveAttribute('data-req-id', 'req-1');

  fireEvent.click(screen.getByTestId('card'));
  await waitFor(() => expect(store.get(cardRequestAtom)).toBeNull());
  expect(dock).toHaveAttribute('data-req-id', 'req-1');
});

test('a hidden dock is unhidden for the card the line names', async () => {
  renderChat();
  await screen.findByTestId('card-dock');
  fireEvent.click(screen.getByTestId('card-hide'));
  expect(screen.queryByTestId('card-dock')).toBeNull();
  expect(screen.getByTestId('card-pill')).toHaveTextContent('2 cards');
  expect(localStorage.getItem(letibotCardsHiddenKey('c-1'))).toBe('1');

  fireEvent.click(screen.getByTestId('card'));
  expect(await screen.findByTestId('card-dock')).toHaveAttribute('data-req-id', 'req-1');
  expect(screen.queryByTestId('card-pill')).toBeNull();
  expect(localStorage.getItem(letibotCardsHiddenKey('c-1'))).toBeNull();
});

test('a settled line asks nothing of the dock', async () => {
  const store = renderChat(fence('Which database?').replace('"settled":false', '"settled":true'));
  await screen.findByTestId('card-dock');
  expect(screen.getByTestId('card-state')).toHaveAttribute('data-state', 'answered');
  expect(screen.queryByRole('button', { name: /The session asks/ })).toBeNull();
  expect(store.get(cardRequestAtom)).toBeNull();
});
