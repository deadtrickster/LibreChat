/**
 * The pinned card dock: the card above the composer's prompt, one at a time while it waits.
 *
 * It is source-agnostic — a remote session's open cards and a native pause's card both arrive as
 * `DockCard`s — and its answer leaves through `onAnswer`, which is the one answer function. Arrows
 * and digits address exactly the card on screen; hiding puts the dock away as a pill, folding keeps
 * it as one line with the count of what waits; a clicked transcript line opens the dock on its card.
 * A card arrives folded, unless it answers the prompt the person has just sent.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useAtom } from 'jotai';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { cn, disabledInkClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { isLetibotCardsHidden, setLetibotCardsHidden } from '~/components/Letibot/storage';
import { useShortScreen } from '~/components/Letibot/shortScreen';
import { CardView } from './CardView';
import { cardKeyOf, cardTitleOf, isRequestedCard, isSteppedCalls, optionOpensField } from './model';
import type {
  CardAnswerResult,
  CardCallDraft,
  CardResolution,
  DockCard,
  RememberedNotice,
} from './model';
import { cardRequestAtom } from './state';

const SWIPE_MIN_PX = 40;
/** How often a linked card that is not listed yet is asked for again. */
const LINK_RETRY_MS = 1_000;

/** The chat header ends at 3.25rem; the dock starts no higher than a little below it. */
const HEADER_CLEAR_PX = 56;
/** The header's own box plus the gap the island leaves under it, as `CardIsland` puts it. */
const HEADER_GAP_PX = 4;
/** However little is left, the title row and a line of the card stay visible. */
const MIN_DOCK_HEIGHT_PX = 72;
/** Between the island's pill and a dock that starts under it. */
const ISLAND_GAP_PX = 8;
/** Between an opened sheet and the row it rises from. */
const SHEET_GAP_PX = 6;

/**
 * The height the dock may take: the viewport less the header, the island when cards wait in
 * another conversation (it sits under the header, over a tall dock's top on a phone), and the
 * rest of the composer column (the status bar, the composer, a notice), measured rather than
 * assumed, since a long seat's placeholder or a drafted reply makes the composer taller than any
 * constant. Read on resize and whenever a sibling changes size, in a layout effect so the first
 * paint holds the cap.
 */
function useDockMaxHeight(
  ref: RefObject<HTMLDivElement | null>,
  shown: boolean,
  islandShown: boolean,
  sheet: boolean,
): number | undefined {
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const dock = ref.current;
    /* The dock stands on the message column's edges inside its own wrapper: the wrapper is the
       item of the composer's column, and its siblings are the rest of that column. */
    const holder =
      dock?.closest<HTMLElement>('[data-testid="letibot-message-column"]') ?? dock ?? null;
    const column = holder?.parentElement;
    const form = column?.parentElement?.parentElement;
    if (!shown || !dock || !holder || !column || !form) {
      return;
    }
    const siblings = () =>
      Array.from(column.children).filter((el) => el !== holder) as HTMLElement[];
    /* A computed margin is `''` where the box model is not laid out (jsdom, a detached node). */
    const px = (value: string): number => {
      const parsed = parseFloat(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const outer = (el: Element) => {
      const style = getComputedStyle(el);
      return el.getBoundingClientRect().height + px(style.marginTop) + px(style.marginBottom);
    };
    const measure = () => {
      const ownStyle = getComputedStyle(dock);
      const header = document.querySelector<HTMLElement>('[data-testid="chat-header"]');
      if (sheet) {
        /* A sheet rises from its row over the transcript and stops under the header, or under
           the island when cards wait in another chat. */
        const sheetIsland = document.querySelector<HTMLElement>('[data-testid="card-island"]');
        const top =
          Math.max(
            header ? header.getBoundingClientRect().bottom : HEADER_CLEAR_PX - HEADER_GAP_PX,
            sheetIsland ? sheetIsland.getBoundingClientRect().bottom : 0,
          ) + HEADER_GAP_PX;
        const floor = dock.parentElement?.getBoundingClientRect().top ?? window.innerHeight;
        setMaxHeight(Math.max(Math.round(floor - SHEET_GAP_PX - top), MIN_DOCK_HEIGHT_PX));
        return;
      }
      const island = islandShown
        ? document.querySelector<HTMLElement>('[data-testid="card-island"]')
        : null;
      /* A banner above the app moves the header, and the island under it, down the pane: the line
       * the dock starts below is read off the header itself when there is one on screen. */
      const clear = header
        ? Math.round(header.getBoundingClientRect().bottom) + HEADER_GAP_PX
        : HEADER_CLEAR_PX;
      /* What shares the dock's wrapper (the notice above it) is the wrapper less the dock. */
      const besides = holder === dock ? 0 : holder.getBoundingClientRect().height - outer(dock);
      const taken =
        px(getComputedStyle(form).marginBottom) +
        px(ownStyle.marginTop) +
        px(ownStyle.marginBottom) +
        Math.max(besides, 0) +
        siblings().reduce((sum, el) => sum + outer(el), 0) +
        (island ? island.getBoundingClientRect().height + ISLAND_GAP_PX : 0);
      setMaxHeight(Math.max(Math.round(window.innerHeight - clear - taken), MIN_DOCK_HEIGHT_PX));
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    siblings().forEach((el) => observer?.observe(el));
    /* The status bar mounts after the dock and grows this column: without this the dock keeps
     * a cap that ignores it and rises by its height, under the island or the header. */
    observer?.observe(column);
    const pill = document.querySelector('[data-testid="card-island"]');
    if (pill) {
      observer?.observe(pill);
    }
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [ref, shown, islandShown, sheet]);
  return maxHeight;
}

type UndoState = 'idle' | 'pending' | 'done' | 'error';

/** The line an approval leaves once it taught the chat a tool: shown once, beside the dock, with
 *  an undo while the server can forget the tool. */
function RememberedLine({
  notice,
  undo,
  onUndo,
  onDismiss,
}: {
  notice: RememberedNotice;
  undo: UndoState;
  onUndo?: () => void;
  onDismiss: () => void;
}) {
  const localize = useLocalize();
  const tool = notice.tools.join(', ');
  const rememberedKey =
    notice.scope === 'always'
      ? 'com_ui_tool_approval_remembered_always'
      : 'com_ui_tool_approval_remembered_chat';
  let text = localize(rememberedKey, { tool });
  if (undo === 'done') {
    text = localize('com_ui_tool_approval_forgotten', { tool });
  } else if (undo === 'error') {
    text = localize('com_ui_tool_approval_reset_error');
  }
  const canUndo = onUndo != null && notice.undoTools.length > 0 && undo !== 'done';
  return (
    <div
      role="status"
      data-testid="card-remembered"
      data-scope={notice.scope}
      data-undo={undo}
      className="border-border-medium bg-surface-secondary text-text-primary mb-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl border px-3 py-1.5 text-xs shadow-sm"
    >
      <span data-testid="card-remembered-text" className="min-w-0 flex-1 break-words">
        {text}
      </span>
      {canUndo && (
        <button
          type="button"
          data-testid="card-remembered-undo"
          disabled={undo === 'pending'}
          onClick={onUndo}
          className={cn(
            'text-text-primary hover:bg-surface-tertiary min-h-10 shrink-0 rounded-md px-2 font-medium underline md:[@media(pointer:fine)]:min-h-0',
            disabledInkClasses,
          )}
        >
          {localize('com_ui_undo')}
        </button>
      )}
      <button
        type="button"
        data-testid="card-remembered-dismiss"
        aria-label={localize('com_ui_dismiss')}
        onClick={onDismiss}
        className="text-text-secondary hover:text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md md:[@media(pointer:fine)]:min-h-0 md:[@media(pointer:fine)]:min-w-0"
      >
        ×
      </button>
    </div>
  );
}

export type CardDockProps = {
  conversationId?: string | null;
  /** Whether this conversation can hold cards at all (a card source exists for it). */
  active: boolean;
  /** The waiting cards, oldest first. */
  cards: DockCard[];
  loading?: boolean;
  /** When the list was last read from its source; undefined when the list is live (native). */
  freshAt?: number;
  /** Ask the source to read its list again (a clicked line names a card this list may not hold yet). */
  onRefresh?: () => void;
  /** Read the source again for an expired card; defaults to `onRefresh`. */
  onReload?: () => void | Promise<unknown>;
  /** Forget the tools an approval just remembered; absent where the server cannot. */
  onUndoRemembered?: (tools: string[]) => Promise<unknown>;
  /** Send one card's answer; never throws: a failure comes back as `{ ok: false, error }`. */
  onAnswer: (entry: DockCard, resolution: CardResolution) => Promise<CardAnswerResult>;
  /** Called when the answered card's turn is still running: the chat streams the rest of it. */
  onFollow?: () => void;
  /** Whether cards wait in another conversation (the island's height comes out of the dock's). */
  islandShown?: boolean;
  /** The person has just sent a prompt here: a card that arrives now answers it and opens. */
  opensOnArrival?: boolean;
  /** A card opened on arrival: the prompt it answered opens no other. */
  onOpenedOnArrival?: () => void;
};

export default function CardDock({
  conversationId,
  active,
  cards,
  loading = false,
  freshAt,
  onRefresh,
  onReload = onRefresh,
  onUndoRemembered,
  onAnswer,
  onFollow,
  islandShown = false,
  opensOnArrival = false,
  onOpenedOnArrival,
}: CardDockProps) {
  const localize = useLocalize();
  const [request, clearRequest] = useAtom(cardRequestAtom);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [hidden, setHidden] = useState(() =>
    conversationId ? isLetibotCardsHidden(conversationId) : false,
  );
  /* Folded to one line rather than put away: the cards still wait, and the line says so. */
  const [collapsed, setCollapsed] = useState(true);
  const short = useShortScreen();
  /* Every card this visit has listed, and how many the last list held; null until the first. */
  const seenKeys = useRef<Set<string> | null>(null);
  const lastCount = useRef(0);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  /* Kept here, above the card, so a fold or a card switch unmounts no decision. */
  const [callDrafts, setCallDrafts] = useState<Record<string, CardCallDraft>>({});
  /* Cards whose source said the request is gone, with what it said. */
  const [expired, setExpired] = useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [remembered, setRemembered] = useState<RememberedNotice | null>(null);
  const [undo, setUndo] = useState<UndoState>('idle');
  const sendingRef = useRef(false);
  const dockRef = useRef<HTMLDivElement>(null);
  /* A card asked for from a message line has to land under the keyboard. The region only mounts
   * on the render after the request is applied (the dock may have been a pill), so focus waits. */
  const focusWhenShown = useRef(false);
  useEffect(() => {
    if (!focusWhenShown.current || dockRef.current == null) {
      return;
    }
    focusWhenShown.current = false;
    dockRef.current.focus();
  });
  const touchStart = useRef<number | null>(null);

  const usable = active && cards.length >= 0;

  /* Before paint, so a chat switched to never draws the last chat's fold for a frame. */
  useLayoutEffect(() => {
    setSelectedKey(null);
    setError('');
    setSending(false);
    sendingRef.current = false;
    setCallDrafts({});
    setExpired({});
    setRemembered(null);
    setUndo('idle');
    setHidden(conversationId ? isLetibotCardsHidden(conversationId) : false);
    setCollapsed(true);
    seenKeys.current = null;
    lastCount.current = 0;
  }, [conversationId]);

  /* A card arrives folded. The one that answers the prompt just sent opens, on every screen; on a
   * dock already open, another card waits behind the one being read. */
  useLayoutEffect(() => {
    if (loading) {
      return;
    }
    /* A card that leaves a list for a moment and comes back (a run's pause read again) is the
     * same card, not an arrival. */
    const seen = seenKeys.current;
    const wasEmpty = lastCount.current === 0;
    const fresh = cards.filter((entry) => !(seen?.has(cardKeyOf(entry)) ?? false));
    seenKeys.current = new Set([...(seen ?? []), ...cards.map(cardKeyOf)]);
    lastCount.current = cards.length;
    if (fresh.length === 0) {
      return;
    }
    if (opensOnArrival) {
      setSelectedKey(cardKeyOf(fresh[0]));
      setCollapsed(false);
      onOpenedOnArrival?.();
      return;
    }
    if (seen == null || wasEmpty) {
      setCollapsed(true);
    }
  }, [cards, loading, opensOnArrival, onOpenedOnArrival]);

  /* A card line clicked in a message: the list is read afresh from its source, then the card is
   * shown. A request outlives its card (answered elsewhere, or raised inside a turn the source has
   * not listed yet) and is dropped on the first list after the click that lacks it. */
  const mine = request != null && request.conversationId === conversationId;
  useEffect(() => {
    if (request && mine && active) {
      onRefresh?.();
    }
  }, [request, mine, active, onRefresh]);

  useEffect(() => {
    if (!mine || !request || !active || !conversationId) {
      return;
    }
    if (freshAt != null && freshAt < request.at) {
      return;
    }
    const entry = cards.find((candidate) => isRequestedCard(candidate, request));
    if (!entry) {
      /* A notification can arrive before head-api lists its card: ask again until it gives up. */
      const left = (request.patientUntil ?? 0) - Date.now();
      if (left <= 0) {
        clearRequest(null);
        return;
      }
      const retry = setTimeout(
        () => (onRefresh ? onRefresh() : clearRequest(null)),
        Math.min(left, LINK_RETRY_MS),
      );
      return () => clearTimeout(retry);
    }
    setSelectedKey(cardKeyOf(entry));
    setLetibotCardsHidden(conversationId, false);
    setHidden(false);
    /* A clicked card line is a request to read that card, so a folded dock opens for it. */
    setCollapsed(false);
    focusWhenShown.current = true;
    clearRequest(null);
  }, [mine, request, active, conversationId, freshAt, cards, clearRequest, onRefresh]);

  /* A link to a chat this dock never reaches stops hiding it once its patience runs out. */
  useEffect(() => {
    if (mine || request?.patientUntil == null) {
      return;
    }
    const left = request.patientUntil - Date.now();
    const done = setTimeout(() => clearRequest(null), Math.max(left, 0));
    return () => clearTimeout(done);
  }, [mine, request, clearRequest]);

  /* The requested card is chosen on the very render its list arrives, not one effect later, so the
   * first card drawn is the one asked for and the count comes from that same list. */
  /* A card already listed is shown at once; only its absence waits for a list read after the ask. */
  const requested =
    mine && request != null
      ? cards.find((candidate) => isRequestedCard(candidate, request))
      : undefined;
  /* A tapped link hides the dock of the chat being left too, so its cards never show under the
   * chat the tap opens while the route changes. */
  const awaitingLink =
    (mine ? active : true) &&
    requested == null &&
    request?.patientUntil != null &&
    Date.now() < request.patientUntil;
  const shownKey = requested != null ? cardKeyOf(requested) : selectedKey;
  const index = Math.max(
    0,
    cards.findIndex((entry) => cardKeyOf(entry) === shownKey),
  );
  const current: DockCard | undefined = cards[index];
  const currentKey = current != null ? cardKeyOf(current) : '';
  const expiredError = expired[currentKey];
  const busy = sending || expiredError != null;

  /* A requested card opens a hidden or folded dock on the render that shows it. */
  const hiddenNow = hidden && requested == null;
  const collapsedNow = collapsed && requested == null;
  const maxHeight = useDockMaxHeight(
    dockRef,
    current != null && !hiddenNow && !collapsedNow && !awaitingLink,
    islandShown,
    short,
  );

  useEffect(() => {
    setError('');
  }, [currentKey]);

  const move = useCallback(
    (step: number) => {
      if (cards.length < 2) {
        return;
      }
      const next = cards[(index + step + cards.length) % cards.length];
      setSelectedKey(cardKeyOf(next));
    },
    [cards, index],
  );

  const submit = useCallback(
    async (entry: DockCard, resolution: CardResolution): Promise<CardAnswerResult> => {
      if (!usable || sendingRef.current) {
        return { ok: false, error: '' };
      }
      const neighbourKey = cards.length > 1 ? cardKeyOf(cards[(index + 1) % cards.length]) : null;
      setError('');
      sendingRef.current = true;
      setSending(true);
      const result = await onAnswer(entry, resolution);
      sendingRef.current = false;
      setSending(false);
      const answeredKey = cardKeyOf(entry);
      if (!result.ok) {
        if (result.expired) {
          setExpired((previous) => ({ ...previous, [answeredKey]: result.error }));
        } else if (result.error !== '') {
          setError(result.error);
        }
        return result;
      }
      setCallDrafts((previous) => {
        const { [answeredKey]: _answered, ...rest } = previous;
        return rest;
      });
      if (result.remembered != null) {
        setRemembered(result.remembered);
        setUndo('idle');
      }
      setSelectedKey(neighbourKey && neighbourKey !== answeredKey ? neighbourKey : null);
      if (result.follow) {
        onFollow?.();
      }
      return result;
    },
    [usable, cards, index, onAnswer, onFollow],
  );

  const undoRemembered =
    onUndoRemembered != null && remembered != null
      ? () => {
          setUndo('pending');
          onUndoRemembered(remembered.undoTools).then(
            () => setUndo('done'),
            () => setUndo('error'),
          );
        }
      : undefined;
  const rememberedLine =
    remembered != null ? (
      <RememberedLine
        notice={remembered}
        undo={undo}
        onUndo={undoRemembered}
        onDismiss={() => {
          setRemembered(null);
          setUndo('idle');
        }}
      />
    ) : null;

  if (loading || current == null || awaitingLink) {
    return rememberedLine;
  }

  /* A reload either drops the card (it is gone) or lists it again; a listed card stays locked,
   * since its request was already refused once. */
  const reload =
    expiredError != null && onReload != null
      ? () => {
          setRefreshing(true);
          void Promise.resolve()
            .then(onReload)
            .catch(() => undefined)
            .finally(() => setRefreshing(false));
        }
      : undefined;

  const hide = () => {
    if (conversationId) {
      setLetibotCardsHidden(conversationId, true);
    }
    setHidden(true);
    setCollapsed(false);
  };

  const show = () => {
    if (conversationId) {
      setLetibotCardsHidden(conversationId, false);
    }
    /* The pill was pressed to read the cards, so the dock opens rather than folds. */
    setHidden(false);
    setCollapsed(false);
  };

  /* Folding is a view change only: nothing here answers, forwards or settles a card. */
  const collapse = () => {
    setCollapsed(true);
  };

  const expand = () => {
    setCollapsed(false);
    focusWhenShown.current = true;
  };

  const pillLabel = (count: number) => localize('com_ui_card_count', { count });
  const marker = current.marker ?? '';
  const title = cardTitleOf(current.card, localize);
  /* With one card the arrows have nowhere to go; on a phone their 40px boxes are the title's. */
  const lone = cards.length < 2;

  /* A hidden dock is a pill and has no fold to open, so hidden answers first. */
  if (collapsedNow && !hiddenNow) {
    return (
      <>
        {rememberedLine}
        <div
          ref={dockRef}
          role="region"
          aria-label={
            marker.length > 0
              ? localize('com_ui_card_waiting_for', { marker })
              : localize('com_ui_card_waiting')
          }
          data-testid="card-dock"
          data-collapsed="true"
          data-req-id={current.card.decision.id || undefined}
          data-count={cards.length}
          className="mb-1.5"
        >
          <button
            type="button"
            data-testid="card-expand"
            aria-label={localize('com_ui_card_expand', { cards: pillLabel(cards.length) })}
            onClick={expand}
            className="border-border-medium bg-surface-secondary hover:bg-surface-tertiary text-text-primary flex min-h-10 w-full min-w-0 items-center gap-2 rounded-2xl border px-3 py-1 text-xs shadow-sm md:[@media(pointer:fine)]:min-h-0"
          >
            <span
              className="bg-status-warning inline-block h-2 w-2 shrink-0 rounded-full"
              aria-hidden="true"
            />
            <span className="font-medium whitespace-nowrap">{pillLabel(cards.length)}</span>
            <span
              data-testid="card-expand-title"
              className="text-text-secondary min-w-0 flex-1 truncate"
              title={title}
            >
              {title}
            </span>
            <span className="text-text-secondary shrink-0" aria-hidden="true">
              <ChevronUp className="h-4 w-4" />
            </span>
          </button>
        </div>
      </>
    );
  }

  if (hiddenNow) {
    return (
      <>
        {rememberedLine}
        <button
          type="button"
          data-testid="card-pill"
          aria-label={localize('com_ui_card_show_cards', { cards: pillLabel(cards.length) })}
          onClick={show}
          className="border-border-medium bg-surface-secondary text-text-primary hover:bg-surface-tertiary mb-2 inline-flex min-h-10 items-center gap-1.5 self-start rounded-full border px-3 py-1 text-xs font-medium shadow-sm md:[@media(pointer:fine)]:min-h-0"
        >
          <span
            className="bg-status-warning inline-block h-2 w-2 rounded-full"
            aria-hidden="true"
          />
          {pillLabel(cards.length)}
        </button>
      </>
    );
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      move(-1);
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      move(1);
      return;
    }
    if (busy || current.card.decision.status !== 'open') {
      return;
    }
    /* A stepped question collects its answers through its own submit; a digit is a pick there. */
    if (
      current.card.questions != null &&
      (current.card.questions.length > 1 || current.card.questions[0].multiSelect === true)
    ) {
      return;
    }
    /* A batch of calls is decided call by call through its own submit. */
    if (isSteppedCalls(current.card)) {
      return;
    }
    const digit = Number(event.key);
    if (Number.isInteger(digit) && digit >= 1 && digit <= 9) {
      const option = current.card.options.find((entry) => entry.number === digit);
      /* An option that opens a field (the argument editor, a rule) is a click, not a send. */
      if (option && !option.disabled && !optionOpensField(option)) {
        event.preventDefault();
        void submit(current, { kind: 'choice', number: option.number });
      }
    }
  };

  /* One card needs no counter and no arrows: they come with a second card. */
  const headerActions = (
    <>
      {!lone && (
        <>
          <span data-testid="card-count" className="text-text-secondary text-xs whitespace-nowrap">
            {localize('com_ui_letibot_card_position', {
              current: index + 1,
              total: cards.length,
            })}
          </span>
          <button
            type="button"
            data-testid="card-prev"
            aria-label={localize('com_ui_card_prev')}
            onClick={() => move(-1)}
            className={cn(
              'text-text-secondary hover:text-text-primary inline-flex h-10 min-w-10 items-center justify-center rounded-md text-lg leading-none md:h-7 md:min-w-7',
              disabledInkClasses,
            )}
          >
            ‹
          </button>
          <button
            type="button"
            data-testid="card-next"
            aria-label={localize('com_ui_card_next')}
            onClick={() => move(1)}
            className={cn(
              'text-text-secondary hover:text-text-primary inline-flex h-10 min-w-10 items-center justify-center rounded-md text-lg leading-none md:h-7 md:min-w-7',
              disabledInkClasses,
            )}
          >
            ›
          </button>
        </>
      )}
      <button
        type="button"
        data-testid="card-collapse"
        aria-label={localize('com_ui_card_collapse')}
        onClick={collapse}
        className="text-text-secondary hover:text-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-md md:[@media(pointer:fine)]:min-h-0 md:[@media(pointer:fine)]:min-w-0"
      >
        <ChevronDown className="h-4 w-4" />
      </button>
      <button
        type="button"
        data-testid="card-hide"
        aria-label={localize('com_ui_card_hide')}
        onClick={hide}
        className="text-text-secondary hover:text-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-md md:[@media(pointer:fine)]:min-h-0 md:[@media(pointer:fine)]:min-w-0"
      >
        ×
      </button>
    </>
  );

  return (
    <>
      {rememberedLine}
      <div
        ref={dockRef}
        tabIndex={0}
        role="region"
        aria-label={
          marker.length > 0
            ? localize('com_ui_card_waiting_for', { marker })
            : localize('com_ui_card_waiting')
        }
        data-testid="card-dock"
        data-req-id={current.card.decision.id || undefined}
        data-index={index + 1}
        data-count={cards.length}
        onKeyDown={onKeyDown}
        onTouchStart={(event) => {
          touchStart.current = event.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(event) => {
          const start = touchStart.current;
          touchStart.current = null;
          const end = event.changedTouches[0]?.clientX;
          if (start == null || end == null) {
            return;
          }
          const dx = end - start;
          if (Math.abs(dx) >= SWIPE_MIN_PX) {
            move(dx < 0 ? 1 : -1);
          }
        }}
        data-sheet={short || undefined}
        onKeyDownCapture={
          short
            ? (event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  collapse();
                }
              }
            : undefined
        }
        style={maxHeight == null ? undefined : { maxHeight }}
        className={cn(
          'border-border-medium bg-surface-secondary focus-visible:ring-text-primary flex flex-col overflow-hidden rounded-2xl border p-3 outline-hidden focus-visible:ring-2',
          /* On a short screen the opened card rises over the transcript from the dock's row, so
             the composer and the row keep their place and the card keeps its choices and Reply. */
          short ? 'absolute inset-x-0 bottom-full z-50 mb-1.5 shadow-lg' : 'mb-2 shadow-sm',
        )}
      >
        <CardView
          placement="pinned"
          card={current.card}
          marker={current.marker}
          headerActions={headerActions}
          busy={busy}
          error={expiredError ?? error}
          expired={expiredError != null}
          onRefresh={reload}
          refreshing={refreshing}
          callDraft={callDrafts[currentKey]}
          onCallDraft={(draft) =>
            setCallDrafts((previous) => ({ ...previous, [currentKey]: draft }))
          }
          onResolve={(resolution) => submit(current, resolution)}
        />
      </div>
    </>
  );
}
