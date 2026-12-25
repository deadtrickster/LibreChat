import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { createStore, Provider } from 'jotai';
import type { LetibotHeadCard } from 'librechat-data-provider';
import CardDockHost from '~/components/Chat/Input/CardDockHost';
import { cardRequestAtom } from '~/components/Chat/Messages/Content/Card/state';
import type { CardRequest } from '~/components/Chat/Messages/Content/Card/model';
import { cardRequestFromUrl, withoutCardParam, CARD_LINK_PATIENCE_MS } from '../cardLink';
import useCardLinks from '../useCardLinks';
import { letibotCardsHiddenKey } from '../storage';

const mockGet = jest.fn();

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

const card = (req_id: string, body: string): LetibotHeadCard => ({
  req_id,
  kind: 'question',
  title: 'Board question from sam@box1',
  body,
  choices: [{ index: 1, label: 'yes' }],
  free_reply: true,
  created_ms: 1734567890000,
});

const OLD = card('seat-ask:box1/cc-a:1', 'Which box takes the GPU?');
const NEW = card('seat-ask:box1/cc-a:2', 'Notify check after the deploy?');

/** Every card the dock drew, in order: a flash of another card or of the pill shows up here. */
function watchDock(): string[] {
  const seen: string[] = [];
  const note = () => {
    const dock = document.querySelector('[data-testid="card-dock"]');
    const id = dock?.getAttribute('data-req-id') ?? '';
    const count = document.querySelector('[data-testid="card-count"]')?.textContent ?? '';
    const pill = document.querySelector('[data-testid="card-pill"]') != null;
    let entry = pill ? 'pill' : '';
    if (id) {
      entry = `${id} ${count}`;
    }
    if (entry && seen[seen.length - 1] !== entry) {
      seen.push(entry);
    }
  };
  const observer = new MutationObserver(note);
  beforeEach(() => {
    seen.length = 0;
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  afterEach(() => observer.disconnect());
  return seen;
}

function renderDock(request: CardRequest | null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  store.set(cardRequestAtom, request);
  render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <CardDockHost conversationId="c-1" endpoint="letibot" model="session@host" />
      </QueryClientProvider>
    </Provider>,
  );
  return store;
}

const linked = (reqId: string, patience = CARD_LINK_PATIENCE_MS): CardRequest => ({
  ...(cardRequestFromUrl(
    `/c/c-1?card=${encodeURIComponent(reqId)}`,
    Date.now() - 1,
  ) as CardRequest),
  patientUntil: Date.now() + patience,
});

beforeEach(() => {
  localStorage.clear();
  mockGet.mockReset();
});

describe('card links', () => {
  it('reads the chat and the card from a notification url', () => {
    const request = cardRequestFromUrl('/c/c-1?card=seat-ask%3Abox1%2Fcc-a%3A2', 10);
    expect(request).toMatchObject({
      conversationId: 'c-1',
      reqId: 'seat-ask:box1/cc-a:2',
      at: 10,
      patientUntil: 10 + CARD_LINK_PATIENCE_MS,
    });
    expect(cardRequestFromUrl('https://chat.example/c/c-1?card=q-1', 0)?.reqId).toBe('q-1');
  });

  it('names no card for a url without one or outside a chat', () => {
    expect(cardRequestFromUrl('/c/c-1', 0)).toBeNull();
    expect(cardRequestFromUrl('/c/c-1?card=', 0)).toBeNull();
    expect(cardRequestFromUrl('/search?card=q-1', 0)).toBeNull();
  });

  it('drops only the card parameter', () => {
    expect(withoutCardParam('/c/c-1?card=q-1')).toBe('/c/c-1');
    expect(withoutCardParam('/c/c-1?a=1&card=q-1#x')).toBe('/c/c-1?a=1#x');
  });
});

describe('the dock opened from a notification', () => {
  const seen = watchDock();

  it('draws the announced card first, with the count of the same list', async () => {
    mockGet.mockResolvedValue({ cards: [OLD, NEW] });
    renderDock(linked(NEW.req_id));

    await waitFor(() =>
      expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', NEW.req_id),
    );
    expect(screen.getByTestId('card-count')).toHaveTextContent('2 of 2');
    expect(seen).toEqual([`${NEW.req_id} 2 of 2`]);
  });

  it('waits for a card head-api lists a moment late, drawing no other card meanwhile', async () => {
    let calls = 0;
    mockGet.mockImplementation(() => {
      calls += 1;
      return Promise.resolve({ cards: calls === 1 ? [OLD] : [OLD, NEW] });
    });
    renderDock(linked(NEW.req_id));

    await waitFor(
      () => expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', NEW.req_id),
      { timeout: 4000 },
    );
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(seen).toEqual([`${NEW.req_id} 2 of 2`]);
  });

  it('falls back to the first card once the linked one is plainly gone', async () => {
    mockGet.mockResolvedValue({ cards: [OLD] });
    const store = renderDock(linked('seat-ask:gone', 300));

    await waitFor(
      () => expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', OLD.req_id),
      { timeout: 4000 },
    );
    expect(store.get(cardRequestAtom)).toBeNull();
  });

  it('hides the dock of the chat being left while a link routes to another chat', async () => {
    mockGet.mockResolvedValue({ cards: [OLD, NEW] });
    const elsewhere = { ...linked('seat-ask:x', 400), conversationId: 'c-2' };
    const store = renderDock(elsewhere);

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(screen.queryByTestId('card-dock')).toBeNull();
    await waitFor(() =>
      expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', OLD.req_id),
    );
    expect(store.get(cardRequestAtom)).toBeNull();
  });

  it('opens a hidden dock on the announced card at once', async () => {
    localStorage.setItem(letibotCardsHiddenKey('c-1'), '1');
    mockGet.mockResolvedValue({ cards: [OLD, NEW] });
    renderDock(linked(NEW.req_id));

    await waitFor(() =>
      expect(screen.getByTestId('card-dock')).toHaveAttribute('data-req-id', NEW.req_id),
    );
    expect(screen.queryByTestId('card-pill')).toBeNull();
    expect(seen).toEqual([`${NEW.req_id} 2 of 2`]);
  });
});

describe('useCardLinks', () => {
  let where = '';
  function Probe() {
    useCardLinks();
    const location = useLocation();
    where = `${location.pathname}${location.search}`;
    return null;
  }

  function renderAt(path: string) {
    const store = createStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[path]}>
          <Probe />
        </MemoryRouter>
      </Provider>,
    );
    return store;
  }

  it('takes the card from the address and leaves the address clean', () => {
    const store = renderAt('/c/c-1?card=q-7');
    expect(store.get(cardRequestAtom)).toMatchObject({ conversationId: 'c-1', reqId: 'q-7' });
    expect(where).toBe('/c/c-1');
  });

  it('sets the request before it routes, for a tap while the app is open', () => {
    const store = renderAt('/c/other');
    let taken = false;
    act(() => {
      taken = window.__letichatOpen?.(`${window.location.origin}/c/c-2?card=q-8`) ?? false;
    });
    expect(taken).toBe(true);
    expect(store.get(cardRequestAtom)).toMatchObject({ conversationId: 'c-2', reqId: 'q-8' });
    expect(where).toBe('/c/c-2');
  });

  it('refuses a url of another origin', () => {
    renderAt('/c/other');
    expect(window.__letichatOpen?.('https://elsewhere.example/c/c-2?card=q-8')).toBe(false);
    expect(where).toBe('/c/other');
  });

  it('hears the service worker tell it which card a tap opened', () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: worker, configurable: true });
    try {
      const store = renderAt('/c/c-3');
      act(() => {
        const event = new MessageEvent('message', {
          data: { type: 'letichat-open', url: '/c/c-3?card=q-9' },
        });
        worker.dispatchEvent(event);
      });
      expect(store.get(cardRequestAtom)).toMatchObject({ conversationId: 'c-3', reqId: 'q-9' });
      expect(where).toBe('/c/c-3');
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker;
    }
  });
});
