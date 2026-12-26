import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Provider, createStore } from 'jotai';
import type { LetibotOpenCards } from 'librechat-data-provider';

const mockGet = jest.fn();
const mockEvents = jest.fn();
/** What the island reads of the navigation: whether the drawer is open, and whether it is one. */
const mockNav = { open: false, drawer: false };

jest.mock('~/hooks/Letibot/useLetibotCardEvents', () => (enabled: boolean) => mockEvents(enabled));
jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useRecoilValue: () => mockNav.open,
}));
jest.mock('~/hooks/Nav/useDrawerViewport', () => () => mockNav.drawer);

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      post: jest.fn(),
    },
  };
});

import LetibotCardsLayer from '../Layer';
import LetibotCardIsland, { islandTargetOf } from '../CardIsland';
import LetibotCardBadge from '../CardBadge';
import { letibotCardsHiddenKey } from '../storage';
import { letibotDockModelAtom, letibotOpenCardsAtom } from '../state';

function Here() {
  const location = useLocation();
  return <div data-testid="route">{location.pathname}</div>;
}

const WAITING: LetibotOpenCards = {
  total: 2,
  conversations: [
    {
      conversationId: 'c-artifacts',
      title: 'artifacts',
      model: 'artifacts@host',
      count: 2,
      req_ids: ['r1', 'r2'],
    },
  ],
};

function renderRoute(
  path: string,
  ui: React.ReactNode,
  summary: LetibotOpenCards = { total: 0, conversations: [] },
  dockModel: string | null = null,
) {
  const store = createStore();
  store.set(letibotOpenCardsAtom, summary);
  store.set(letibotDockModelAtom, dockModel);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Provider store={store}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="*"
              element={
                <>
                  {ui}
                  <Here />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  mockGet.mockResolvedValue({ total: 0, conversations: [] });
  mockNav.open = false;
  mockNav.drawer = false;
});

test('a sidebar row shows the open-card count of its conversation', () => {
  renderRoute('/c/other', <LetibotCardBadge conversationId="c-artifacts" />, WAITING);
  const badge = screen.getByTestId('card-badge');
  expect(badge).toHaveTextContent('2');
  expect(badge).toHaveAttribute('data-count', '2');
});

test('a row with no open cards shows no badge', () => {
  renderRoute('/c/other', <LetibotCardBadge conversationId="c-other" />, WAITING);
  expect(screen.queryByTestId('card-badge')).toBeNull();
});

test('the island names the waiting conversation and opens it with the dock shown', async () => {
  localStorage.setItem(letibotCardsHiddenKey('c-artifacts'), '1');
  renderRoute('/c/other', <LetibotCardIsland />, WAITING);
  const island = await screen.findByTestId('card-island');
  expect(island).toHaveTextContent('2 cards in artifacts');

  fireEvent.click(screen.getByTestId('card-island-open'));
  await waitFor(() => expect(screen.getByTestId('route')).toHaveTextContent('/c/c-artifacts'));
  expect(localStorage.getItem(letibotCardsHiddenKey('c-artifacts'))).toBeNull();
});

test('cards in the conversation on screen do not raise the island', () => {
  const here: LetibotOpenCards = {
    total: 1,
    conversations: [
      { conversationId: 'c-here', title: 'here', model: 'here@host', count: 1, req_ids: ['r1'] },
    ],
  };
  renderRoute('/c/c-here', <LetibotCardIsland />, here);
  expect(screen.queryByTestId('card-island')).toBeNull();
});

test('dismissing the island lasts until another card arrives there', async () => {
  const { unmount } = renderRoute('/c/other', <LetibotCardIsland />, WAITING);
  await screen.findByTestId('card-island');
  fireEvent.click(screen.getByTestId('card-island-dismiss'));
  expect(screen.queryByTestId('card-island')).toBeNull();
  unmount();

  const more: LetibotOpenCards = {
    total: 3,
    conversations: [
      {
        ...WAITING.conversations[0],
        count: 3,
        req_ids: ['r1', 'r2', 'r3'],
      },
    ],
  };
  renderRoute('/c/other', <LetibotCardIsland />, more);
  expect(await screen.findByTestId('card-island')).toHaveTextContent('3 cards in artifacts');
});

test('the dock and the island agree on the target: not the chat on screen, not a dismissed one', () => {
  const [artifacts] = WAITING.conversations;
  const notes = { ...artifacts, conversationId: 'c-notes', title: 'notes', req_ids: ['r9'] };
  const both = [artifacts, notes];
  expect(islandTargetOf(both, 'c-artifacts', [])).toBe(notes);
  expect(islandTargetOf(both, 'other', ['c-artifacts:r1,r2'])).toBe(notes);
  expect(islandTargetOf(both, 'c-notes', ['c-artifacts:r1,r2'])).toBeUndefined();
  expect(islandTargetOf([], 'other', [])).toBeUndefined();
  // The dock of a letibot chat lists every card of its session model, the other conversations'
  // too: over it the island would name a card that is already on screen.
  expect(islandTargetOf(both, 'c-notes', [], 'artifacts@host')).toBeUndefined();
  expect(islandTargetOf(both, 'c-notes', [], 'another@host')).toBe(artifacts);
});

test("no island over the phone's open drawer, whose first row its band covered", async () => {
  mockNav.open = true;
  mockNav.drawer = true;
  renderRoute('/c/other', <LetibotCardIsland />, WAITING);
  expect(screen.queryByTestId('card-island')).toBeNull();

  mockNav.open = false;
  renderRoute('/c/other', <LetibotCardIsland />, WAITING);
  expect(await screen.findByTestId('card-island')).toHaveTextContent('2 cards in artifacts');
});

test('no island over a page that is not a chat', () => {
  // Over the boards the pill sat on the page's first line and pointed away from where the
  // person was looking; the sidebar's row badge still says a card waits.
  renderRoute('/boards', <LetibotCardIsland />, WAITING);
  expect(screen.queryByTestId('card-island')).toBeNull();
});

test("no island over a dock that lists the same session model's cards", async () => {
  renderRoute('/c/c-notes', <LetibotCardIsland />, WAITING, 'artifacts@host');
  expect(screen.queryByTestId('card-island')).toBeNull();

  renderRoute('/c/c-notes', <LetibotCardIsland />, WAITING, 'another@host');
  expect(await screen.findByTestId('card-island')).toHaveTextContent('2 cards in artifacts');
});

test('the layer reads the open-card summary once and publishes it to the badge', async () => {
  mockGet.mockResolvedValue(WAITING);
  renderRoute('/c/other', <LetibotCardsLayer />);
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(expect.stringContaining('/api/letibot/cards/open')),
  );
  expect(await screen.findByTestId('card-island')).toHaveTextContent('2 cards in artifacts');
  expect(mockEvents).toHaveBeenCalledWith(true);
});
