import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Provider, createStore } from 'jotai';
import type { LetibotOpenCards } from 'librechat-data-provider';
import LetibotCardIsland from '../CardIsland';
import { letibotOpenCardsAtom } from '../state';

/** `Chat/Header.tsx` is this tall, from the top of the viewport. */
const HEADER_HEIGHT_REM = 3.25;
const REM_PX = 16;

const WAITING: LetibotOpenCards = {
  total: 2,
  conversations: [
    {
      conversationId: 'c-notes',
      title: 'notes',
      model: 'notes@host',
      count: 2,
      req_ids: ['r1', 'r2'],
    },
  ],
};

function renderIsland() {
  const store = createStore();
  store.set(letibotOpenCardsAtom, WAITING);
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={['/c/other']}>
        <LetibotCardIsland />
      </MemoryRouter>
    </Provider>,
  );
}

/** The first `top-*` class among `classes`, in px; the `md:` variant when `wide`.
 *  `top-N` is N spacing steps of 0.25rem; `top-[Xrem]` is the literal. */
function topPx(classes: string[], wide: boolean): number | undefined {
  const prefix = wide ? 'md:top-' : 'top-';
  const value = classes.find((name) => name.startsWith(prefix));
  if (!value) {
    return undefined;
  }
  // `top-[calc(Xrem+var(--app-banners-h,0px))]` is X rem below whatever banners sit above.
  const literal = /^\[(?:calc\()?([\d.]+)rem/.exec(value.slice(prefix.length));
  if (literal) {
    return parseFloat(literal[1]) * REM_PX;
  }
  return parseFloat(value.slice(prefix.length)) * 0.25 * REM_PX;
}

test('at every width the island sits under the chat header, not over it', async () => {
  renderIsland();
  const classes = (await screen.findByTestId('card-island')).className.split(/\s+/);

  // The header ends at 3.25rem and holds the model selector; the island starts below that line
  // at every breakpoint, so no `md:top-` moves it back over the header.
  expect(topPx(classes, false)).toBeGreaterThanOrEqual(HEADER_HEIGHT_REM * REM_PX);
  expect(topPx(classes, true)).toBeUndefined();
});

test('the narrow island is one full-width line with an ellipsis, and the desktop pill is as wide as its text', async () => {
  renderIsland();
  const island = await screen.findByTestId('card-island');
  const pill = island.firstElementChild as HTMLElement;
  expect(pill).toHaveClass('w-full', 'md:w-auto');

  const open = screen.getByTestId('card-island-open');
  expect(open).toHaveClass('min-w-0');
  const label = open.querySelector('span.truncate');
  expect(label).toHaveTextContent('2 cards in notes');
  // The close control keeps its size when the title takes the width it needs.
  expect(screen.getByTestId('card-island-dismiss')).toHaveClass('shrink-0');
});

test('the wide layout keeps the centred pill of the desktop', async () => {
  renderIsland();
  const island = await screen.findByTestId('card-island');
  expect(island).toHaveClass('md:justify-center', 'fixed', 'pointer-events-none');
  expect(island.firstElementChild).toHaveClass('pointer-events-auto', 'rounded-full');
});

/** The box a real pane has on screen: jsdom lays nothing out, so the rect is stated. */
function rect(top: number, left: number, right: number, bottom: number): DOMRect {
  return {
    x: left,
    y: top,
    top,
    left,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** A chat pane on screen, starting below `pane.top` of whatever stands above the app. */
function putPaneOnScreen(
  paneTop: number,
  header: { top: number; bottom: number } | null,
): () => void {
  const pane = document.createElement('div');
  pane.setAttribute('data-testid', 'app-pane');
  pane.getBoundingClientRect = () => rect(paneTop, 338, 844, 390);
  document.body.appendChild(pane);
  if (header) {
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'chat-header');
    el.getBoundingClientRect = () => rect(header.top, 338, 844, header.bottom);
    pane.appendChild(el);
  }
  return () => pane.remove();
}

test('a banner above the app carries the island down under the header, not over it', async () => {
  // 44px of banner, the header under it at 44..96, the pane 338..844 beside an inline sidebar.
  const clean = putPaneOnScreen(44, { top: 44, bottom: 96 });
  try {
    renderIsland();
    const island = await screen.findByTestId('card-island');
    // The old fixed `top` of 56px left the pill over the header's title at 44..96.
    expect(island.style.top).toBe('100px');
    // The pill keeps the viewport's centre, as at every width: it spans the window and no more.
    expect(island).toHaveClass('inset-x-0', 'md:justify-center');
    expect(island.style.left).toBe('');
    expect(island.style.right).toBe('');
  } finally {
    clean();
  }
});

test('a pane without its header yet leaves the island the same 3.5rem down', async () => {
  const clean = putPaneOnScreen(0, null);
  try {
    renderIsland();
    const island = await screen.findByTestId('card-island');
    // No header in the DOM: the stated header height (3.25rem) plus the 4px gap.
    expect(island.style.top).toBe(`${HEADER_HEIGHT_REM * REM_PX + 4}px`);
  } finally {
    clean();
  }
});

test('with no pane on screen the CSS fallback places the island', async () => {
  renderIsland();
  const island = await screen.findByTestId('card-island');
  expect(island.getAttribute('style')).toBeNull();
});
