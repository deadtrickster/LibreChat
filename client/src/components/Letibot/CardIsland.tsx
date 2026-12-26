import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useRecoilValue } from 'recoil';
import { useAtom, useAtomValue } from 'jotai';
import type { LetibotOpenConversation } from 'librechat-data-provider';
import { letibotDockModelAtom, letibotIslandDismissedAtom, letibotOpenCardsAtom } from './state';
import { setLetibotCardsHidden } from './storage';
import { useShortScreen } from './shortScreen';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { cn } from '~/utils';
import store from '~/store';

/** The chat header's height (`h-[3.25rem]`) and the pill's gap under it (`top-[3.5rem]`), in rem. */
const HEADER_REM = 3.25;
const ISLAND_GAP_PX = 4;

const rootFontPx = (): number => {
  if (typeof getComputedStyle !== 'function') {
    return 16;
  }
  const size = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(size) && size > 0 ? size : 16;
};

/**
 * The island's `top` in the viewport, or null when no chat pane is on screen. The pill is fixed, so
 * a hard `top` assumed the chat pane starts at the viewport's top: a banner above the app pushes
 * the pane and the header down, and the pill then lies on the header's own title. Read off the pane
 * and the header, which move with whatever stands above them. Null (no pane) leaves the CSS
 * fallback to place it.
 */
export function measureIslandTop(): number | null {
  const pane = document.querySelector<HTMLElement>('[data-testid="app-pane"]');
  const rect = pane?.getBoundingClientRect();
  if (!pane || !rect || rect.width === 0 || rect.height === 0) {
    return null;
  }
  const header = document.querySelector<HTMLElement>('[data-testid="chat-header"]');
  const headerRect = header?.getBoundingClientRect();
  /* The header is the pane's own line at its top; one that has not mounted yet (a route still
   * loading) leaves the same line at its stated height. */
  const bottom =
    headerRect && headerRect.height > 0 ? headerRect.bottom : rect.top + HEADER_REM * rootFontPx();
  return Math.round(bottom) + ISLAND_GAP_PX;
}

/** Where the pill stands: under the header, and between the chat pane's edges rather than the
 *  window's, so a side panel open beside the chat does not put the pill across its border. */
type IslandBox = { top: number; left: number; right: number };

export function measureIslandBox(): IslandBox | null {
  const top = measureIslandTop();
  const rect = document
    .querySelector<HTMLElement>('[data-testid="app-pane"]')
    ?.getBoundingClientRect();
  if (top == null || !rect) {
    return null;
  }
  return {
    top,
    left: Math.max(0, Math.round(rect.left)),
    right: Math.max(0, Math.round(window.innerWidth - rect.right)),
  };
}

const sameBox = (a: IslandBox | null, b: IslandBox | null): boolean =>
  a === b ||
  (a != null && b != null && a.top === b.top && a.left === b.left && a.right === b.right);

function useIslandBox(pathname: string): IslandBox | null {
  const [box, setBox] = useState<IslandBox | null>(null);
  useLayoutEffect(() => {
    const pane = document.querySelector<HTMLElement>('[data-testid="app-pane"]');
    const measure = () => {
      const next = measureIslandBox();
      setBox((previous) => (sameBox(previous, next) ? previous : next));
    };
    measure();
    if (!pane) {
      return undefined;
    }
    /* A banner above the app resizes the pane's container and so the pane; a window or pane resize
     * does the same. Either moves the header the pill follows. */
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(pane);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [pathname]);
  return box;
}

/** The conversation the route shows, or null on any other page. */
export function conversationIdFromPath(pathname: string): string | null {
  const match = /\/c\/([^/?#]+)/.exec(pathname);
  return match ? match[1] : null;
}

/** A dismissal lasts until the card set changes: a new card makes a new signature. */
const signatureOf = (conversation: LetibotOpenConversation): string =>
  `${conversation.conversationId}:${conversation.req_ids.join(',')}`;

/** The conversation the island points at while `current` is on screen, or undefined: no island.
 *  A conversation whose cards the dock on screen already lists is no target: the dock shows every
 *  card of its session model, so the pill would name a card that is on screen below it. */
export function islandTargetOf(
  conversations: LetibotOpenConversation[],
  current: string | null | undefined,
  dismissed: string[],
  listedModel?: string | null,
): LetibotOpenConversation | undefined {
  return conversations.find(
    (conversation) =>
      conversation.conversationId !== current &&
      conversation.model !== listedModel &&
      !dismissed.includes(signatureOf(conversation)),
  );
}

/**
 * A small pill when cards wait in a conversation other than the one on screen and its dock does
 * not list them. Clicking opens that conversation with its dock shown; dismissing holds until a new
 * card arrives there. Only on a chat: over another page it covered the page's first line. Not over a
 * phone's open drawer either: its band covered the panel's first row, and the row's badge says a
 * card waits.
 */
export default function LetibotCardIsland() {
  /* A malformed answer reads as no open cards rather than a crash of the whole shell. */
  const conversations = useAtomValue(letibotOpenCardsAtom).conversations ?? [];
  const listedModel = useAtomValue(letibotDockModelAtom);
  const navOpen = useRecoilValue(store.sidebarExpanded);
  const isSmallScreen = useDrawerViewport();
  const location = useLocation();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useAtom(letibotIslandDismissedAtom);
  const box = useIslandBox(location.pathname);
  const short = useShortScreen();
  const bandRef = useRef<HTMLDivElement>(null);

  const current = conversationIdFromPath(location.pathname);
  const drawerOpen = navOpen === true && isSmallScreen;
  /* A new chat on a short screen is its composer under the header: the pill would lie on it. */
  const overComposer = short && current === 'new';
  const target =
    current == null || drawerOpen || overComposer
      ? undefined
      : islandTargetOf(conversations, current, dismissed, listedModel);
  const onPane = target != null && box != null;

  /* The transcript starts below the band (`--card-island-h`), so its first lines are never under it. */
  useLayoutEffect(() => {
    const band = bandRef.current;
    const root = document.documentElement;
    if (!onPane || !band) {
      root.style.removeProperty('--card-island-h');
      return undefined;
    }
    const publish = () => root.style.setProperty('--card-island-h', `${band.offsetHeight}px`);
    publish();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
    observer?.observe(band);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--card-island-h');
    };
  }, [onPane]);

  if (!target) {
    return null;
  }

  const plural = target.count === 1 ? 'card' : 'cards';
  const open = () => {
    setLetibotCardsHidden(target.conversationId, false);
    navigate(`/c/${target.conversationId}`);
  };

  return (
    /* Beneath the chat header at every width and under it in the stack: the header (h-[3.25rem],
       z-20) opens its menus below its box and they stay on top; the transcript and the composer
       column (z-10) stay under the island. The pill is centred on the chat pane, as wide as its
       text, so it covers as little of the transcript as it can. A `top` measured off the pane then replaces the classes' one: a banner above the
       app moves the header down, and the pill has to move with it. */
    <div
      ref={bandRef}
      data-testid="card-island"
      data-conversation-id={target.conversationId}
      style={
        box == null ? undefined : { top: box.top - ISLAND_GAP_PX, left: box.left, right: box.right }
      }
      className={cn(
        'pointer-events-none fixed inset-x-0 top-[calc(3.5rem+var(--app-banners-h,0px))] z-[15] flex justify-center px-3 max-md:justify-end md:px-4',
        /* On a chat pane the pill sits in a band of the header's ground: the transcript scrolls
           under the band, not visibly under the pill. */
        box != null && 'bg-surface-canvas pt-1',
      )}
    >
      <div className="border-border-medium bg-surface-secondary text-text-primary pointer-events-auto flex w-auto max-w-full min-w-0 items-center gap-1.5 rounded-full border py-1.5 ps-3 pe-1.5 text-sm shadow-md">
        <button
          type="button"
          data-testid="card-island-open"
          onClick={open}
          className="flex min-h-10 min-w-0 flex-initial items-center gap-2 text-start md:[@media(pointer:fine)]:min-h-0"
        >
          <span
            className="bg-status-warning inline-block h-2 w-2 shrink-0 rounded-full"
            aria-hidden="true"
          />
          {/* A phone keeps the count and the dot, in the corner: the chat's name would cover the
              transcript it floats over, and it is in the title and the reader's text. */}
          <span className="min-w-0 truncate" title={`${target.count} ${plural} in ${target.title}`}>
            {`${target.count} ${plural}`}
            <span className="max-md:sr-only">{` in ${target.title}`}</span>
          </span>
        </button>
        <button
          type="button"
          data-testid="card-island-dismiss"
          aria-label="Dismiss"
          onClick={() => setDismissed((previous) => [...previous, signatureOf(target)])}
          className="text-text-secondary hover:text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center md:[@media(pointer:fine)]:min-h-0 md:[@media(pointer:fine)]:min-w-0 md:[@media(pointer:fine)]:px-1"
        >
          ×
        </button>
      </div>
    </div>
  );
}
