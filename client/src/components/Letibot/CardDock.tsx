import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAtomValue, useSetAtom } from 'jotai';
import { ChevronDown, ChevronUp, Eye, EyeOff, KeyRound, Lock } from 'lucide-react';
import { cn, disabledInkClasses } from '@librechat/client';
import { LETIBOT_ENDPOINT, QueryKeys } from 'librechat-data-provider';
import type {
  LetibotAnswerPayload,
  LetibotCardsResponse,
  LetibotHeadCard,
} from 'librechat-data-provider';
import {
  letibotCardsKey,
  submitLetibotCardSecret,
  useAnswerLetibotCardMutation,
  useLetibotCardsQuery,
} from '~/data-provider/Letibot/cards';
import { useLocalize } from '~/hooks';
import {
  isLetibotCardsCollapsed,
  isLetibotCardsHidden,
  setLetibotCardsCollapsed,
  setLetibotCardsHidden,
} from './storage';
import { isRequestedCard, letibotCardRequestAtom, letibotOpenCardsAtom } from './state';

const SWIPE_MIN_PX = 40;

/** The kinds whose answer is a value the dock only forwards: never a choice, never a message. */
const VALUE_KINDS: readonly LetibotHeadCard['kind'][] = ['sudo', 'secret', 'text'];
const isValueCard = (card: LetibotHeadCard): boolean => VALUE_KINDS.includes(card.kind);

/** A sudo or secret answer hides what is typed, unless head-api says the value is not sensitive. */
const isMaskedCard = (card: LetibotHeadCard): boolean =>
  card.kind !== 'text' && card.masked !== false;

/** A board seat as a person reads it: a handle as it is, a raw id as its box, never the id. */
function boardSeatLabel(card: LetibotHeadCard): string {
  const raw = (card.seat ?? card.seat_id ?? '').trim();
  if (/^[^/@\s]+@[^/@\s]+$/.test(raw)) {
    return raw;
  }
  const id = /^([^/]+)\/(?:cc-|s-)/.exec(raw);
  return id ? `a seat on ${id[1]}` : 'a seat';
}

/** The quiet line a board question carries above its title: the board row it belongs to. */
function boardRowMarker(card: LetibotHeadCard): string {
  if (card.owner !== 'board') {
    return '';
  }
  const row = (card.board_row ?? '').trim();
  return row ? `On the board · ${row}` : '';
}

/** The title a card shows: a board question names the seat, never head-api's own title text. */
function cardTitle(card: LetibotHeadCard): string {
  return card.owner === 'board' ? `Board question from ${boardSeatLabel(card)}` : card.title;
}

function errorText(error: unknown): string {
  const message = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  return typeof message === 'string' && message.trim()
    ? message.trim()
    : 'The card could not be answered';
}

/** The chat header ends at 3.25rem; the dock starts no higher than a little below it. */
const HEADER_CLEAR_PX = 56;
/** However little is left, the title row and a line of the card stay visible. */
const MIN_DOCK_HEIGHT_PX = 72;
/** Between the island's pill and a dock that starts under it. */
const ISLAND_GAP_PX = 8;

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
): number | undefined {
  const [maxHeight, setMaxHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const dock = ref.current;
    const column = dock?.parentElement;
    const form = column?.parentElement?.parentElement;
    if (!shown || !dock || !column || !form) {
      return;
    }
    const siblings = () => Array.from(column.children).filter((el) => el !== dock) as HTMLElement[];
    const outer = (el: Element) => {
      const style = getComputedStyle(el);
      return (
        el.getBoundingClientRect().height +
        parseFloat(style.marginTop) +
        parseFloat(style.marginBottom)
      );
    };
    const measure = () => {
      const ownStyle = getComputedStyle(dock);
      const island = islandShown
        ? document.querySelector<HTMLElement>('[data-testid="letibot-card-island"]')
        : null;
      const taken =
        parseFloat(getComputedStyle(form).marginBottom) +
        parseFloat(ownStyle.marginTop) +
        parseFloat(ownStyle.marginBottom) +
        siblings().reduce((sum, el) => sum + outer(el), 0) +
        (island ? island.getBoundingClientRect().height + ISLAND_GAP_PX : 0);
      setMaxHeight(
        Math.max(Math.round(window.innerHeight - HEADER_CLEAR_PX - taken), MIN_DOCK_HEIGHT_PX),
      );
    };
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    siblings().forEach((el) => observer?.observe(el));
    /* A sibling that arrives after this measurement (the status bar, a notice) grows the column they
       share and lifts the dock with it, so the column's own box is watched too. */
    observer?.observe(column);
    const pill = document.querySelector('[data-testid="letibot-card-island"]');
    if (pill) {
      observer?.observe(pill);
    }
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [ref, shown, islandShown]);
  return maxHeight;
}

export type LetibotCardDockProps = {
  conversationId?: string | null;
  endpoint?: string | null;
  model?: string | null;
  /** The conversation's turn is in flight; a card raised during it is listed once it ends. */
  generationActive?: boolean;
  /** The answer unblocked a turn that is still running: called so the chat streams the rest of it. */
  onFollow?: () => void;
};

/**
 * The waiting cards of a letibot session, pinned above the composer one at a time. Arrows skip
 * between cards; a choice, a digit or the card's own reply answers exactly the card on screen by
 * its `req_id`. The composer above stays a plain prompt box. A message's card line asks for one
 * card here: the dock shows it, and shows itself if it was hidden. Below md every control is a
 * 40x40 target for a finger; from md the same controls are compact.
 */
export default function LetibotCardDock({
  conversationId,
  endpoint,
  model,
  generationActive = false,
  onFollow,
}: LetibotCardDockProps) {
  const isLetibot = endpoint === LETIBOT_ENDPOINT;
  const active = isLetibot && !!conversationId && !!model;
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const { data, isLoading, dataUpdatedAt } = useLetibotCardsQuery(
    endpoint ?? '',
    model ?? '',
    active,
  );
  const answer = useAnswerLetibotCardMutation(endpoint ?? '', model ?? '');
  const request = useAtomValue(letibotCardRequestAtom);
  const clearRequest = useSetAtom(letibotCardRequestAtom);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);
  /* Folded to one line rather than put away: the cards still wait, and the line says so. */
  const [collapsed, setCollapsed] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  /* A card's value lives here and nowhere else: not in an atom, not in the query cache, not in
   * storage. The ref is what lets the field itself be emptied when this component goes away. */
  const [value, setValue] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [sending, setSending] = useState(false);
  const valueNode = useRef<HTMLInputElement | null>(null);
  /* A callback ref is the one moment the field exists and is leaving: React hands the node back
   * before it drops it, so the value goes with the node instead of resting in it until GC. */
  const valueRef = useCallback((node: HTMLInputElement | null) => {
    if (node != null) {
      valueNode.current = node;
      return;
    }
    if (valueNode.current != null) {
      valueNode.current.value = '';
    }
    valueNode.current = null;
  }, []);
  const dockRef = useRef<HTMLDivElement>(null);
  /* A card asked for from the header has to land under the keyboard. The region only mounts on the
   * render after the request is applied (the dock may have been a pill), so the focus waits. */
  const focusWhenShown = useRef(false);
  useEffect(() => {
    if (!focusWhenShown.current || dockRef.current == null) {
      return;
    }
    focusWhenShown.current = false;
    dockRef.current.focus();
  });
  const touchStart = useRef<number | null>(null);
  const wasGenerating = useRef(false);

  useEffect(() => {
    setSelectedId(null);
    setText('');
    setError('');
    setValue('');
    setRevealed(false);
    setHidden(conversationId ? isLetibotCardsHidden(conversationId) : false);
    setCollapsed(conversationId ? isLetibotCardsCollapsed(conversationId) : false);
  }, [conversationId]);

  /* A card the session raises inside a turn arrives as a fence in the stream, not as a notify
   * push: the turn ending is what tells the dock to look again. */
  useEffect(() => {
    if (wasGenerating.current && !generationActive && active && endpoint && model) {
      void queryClient.invalidateQueries(letibotCardsKey(endpoint, model));
      void queryClient.invalidateQueries([QueryKeys.letibotOpenCards]);
    }
    wasGenerating.current = generationActive;
  }, [generationActive, active, endpoint, model, queryClient]);

  const cards = useMemo(() => (active ? (data?.cards ?? []) : []), [active, data]);

  /* A card line clicked in a message: the list is read afresh from head-api, then the card is
   * shown. A request outlives its card (answered elsewhere, or raised inside a turn the dock has
   * not listed yet) and is dropped on the first list after the click that lacks it. */
  const mine = request != null && request.conversationId === conversationId;
  useEffect(() => {
    if (request && mine && active && endpoint && model) {
      void queryClient.invalidateQueries(letibotCardsKey(endpoint, model));
    }
  }, [request, mine, active, endpoint, model, queryClient]);

  useEffect(() => {
    if (!mine || !request || !active || !conversationId || dataUpdatedAt < request.at) {
      return;
    }
    const card = cards.find((entry) => isRequestedCard(entry, request));
    if (!card) {
      clearRequest(null);
      return;
    }
    setSelectedId(card.req_id);
    setLetibotCardsHidden(conversationId, false);
    setHidden(false);
    /* A clicked card line is a request to read that card, so a folded dock opens for it. */
    setLetibotCardsCollapsed(conversationId, false);
    setCollapsed(false);
    focusWhenShown.current = true;
    clearRequest(null);
  }, [mine, request, active, conversationId, dataUpdatedAt, cards, clearRequest]);

  const index = Math.max(
    0,
    cards.findIndex((card) => card.req_id === selectedId),
  );
  const current: LetibotHeadCard | undefined = cards[index];
  const currentId = current?.req_id;
  const busy = sending || (answer.isLoading && answer.variables?.req_id === currentId);
  const openCards = useAtomValue(letibotOpenCardsAtom);
  /* Cards waiting in another conversation raise the island under the header, over a tall dock's
   * top on a phone: its height is taken out of the dock's while it shows. */
  const islandShown = openCards.conversations.some(
    (entry) => entry.conversationId !== conversationId,
  );
  const maxHeight = useDockMaxHeight(
    dockRef,
    current != null && !hidden && !collapsed,
    islandShown,
  );

  useEffect(() => {
    setText('');
    setError('');
    setValue('');
    setRevealed(false);
  }, [currentId]);

  const move = useCallback(
    (step: number) => {
      if (cards.length < 2) {
        return;
      }
      const next = cards[(index + step + cards.length) % cards.length];
      setSelectedId(next.req_id);
    },
    [cards, index],
  );

  const submit = useCallback(
    (
      card: LetibotHeadCard,
      payload: Omit<LetibotAnswerPayload, 'endpoint' | 'model' | 'req_id' | 'conversation_id'>,
    ) => {
      if (!active || !endpoint || !model) {
        return;
      }
      const neighbour = cards.length > 1 ? cards[(index + 1) % cards.length].req_id : null;
      setError('');
      answer.mutate(
        {
          endpoint,
          model,
          req_id: card.req_id,
          ...(conversationId ? { conversation_id: conversationId } : {}),
          ...payload,
        },
        {
          onSuccess: (result) => {
            setText('');
            setSelectedId(neighbour && neighbour !== card.req_id ? neighbour : null);
            /* The server settled the message that held this card, so its line reads answered once
             * re-read. A turn in flight keeps its streaming messages as they are. */
            if (!generationActive && conversationId) {
              void queryClient.invalidateQueries([QueryKeys.messages, conversationId]);
            }
            if (result.answered && result.follow === true) {
              onFollow?.();
            }
          },
          onError: (mutationError) => setError(errorText(mutationError)),
        },
      );
    },
    [
      active,
      answer,
      cards,
      conversationId,
      endpoint,
      generationActive,
      index,
      model,
      onFollow,
      queryClient,
    ],
  );

  /**
   * Forward one value card's answer, or its refusal. The value is read from state at the moment of
   * the act, sent once, and dropped from state on the way out whether head-api took it or refused
   * it: nothing here keeps it, settles a message, or repeats it back.
   */
  const sendValue = useCallback(
    async (card: LetibotHeadCard, payload: { value?: string; refuse?: true }) => {
      if (!active || !endpoint || !model || sending) {
        return;
      }
      const neighbour = cards.length > 1 ? cards[(index + 1) % cards.length].req_id : null;
      setError('');
      setSending(true);
      const outcome = await submitLetibotCardSecret({
        endpoint,
        model,
        req_id: card.req_id,
        ...payload,
      });
      setValue('');
      setRevealed(false);
      setSending(false);
      if (!outcome.ok) {
        setError(outcome.status === 404 ? 'This request is no longer waiting' : outcome.error);
        return;
      }
      queryClient.setQueryData<LetibotCardsResponse>(
        letibotCardsKey(endpoint, model),
        (previous) =>
          previous == null
            ? previous
            : { cards: previous.cards.filter((entry) => entry.req_id !== card.req_id) },
      );
      void queryClient.invalidateQueries([QueryKeys.letibotOpenCards]);
      setSelectedId(neighbour && neighbour !== card.req_id ? neighbour : null);
    },
    [active, cards, endpoint, index, model, queryClient, sending],
  );

  if (isLoading || !current) {
    return null;
  }

  const hide = () => {
    if (conversationId) {
      setLetibotCardsHidden(conversationId, true);
      setLetibotCardsCollapsed(conversationId, false);
    }
    setHidden(true);
    setCollapsed(false);
  };

  const show = () => {
    if (conversationId) {
      setLetibotCardsHidden(conversationId, false);
      /* The pill was pressed to read the cards, so the dock opens rather than folds. */
      setLetibotCardsCollapsed(conversationId, false);
    }
    setHidden(false);
    setCollapsed(false);
  };

  const pillLabel = (count: number) => `${count} card${count === 1 ? '' : 's'}`;
  const marker = boardRowMarker(current);
  const title = cardTitle(current);
  /* With one card the arrows have nowhere to go; on a phone their 40px boxes are the title's. */
  const lone = cards.length < 2;

  /* Folding is a view change only: nothing here answers, forwards or settles a card. */
  const collapse = () => {
    if (conversationId) {
      setLetibotCardsCollapsed(conversationId, true);
    }
    setCollapsed(true);
  };

  const expand = () => {
    if (conversationId) {
      setLetibotCardsCollapsed(conversationId, false);
    }
    setCollapsed(false);
    focusWhenShown.current = true;
  };

  /* A hidden dock is a pill and has no fold to open, so hidden answers first. */
  if (collapsed && !hidden) {
    return (
      <div
        ref={dockRef}
        role="region"
        aria-label={marker.length > 0 ? `Waiting cards, ${marker}` : 'Waiting cards'}
        data-testid="letibot-card-dock"
        data-collapsed="true"
        data-count={cards.length}
        className="mx-4 mb-2"
      >
        <button
          type="button"
          data-testid="letibot-card-expand"
          aria-label={`Expand ${pillLabel(cards.length)}`}
          onClick={expand}
          className="border-border-medium bg-surface-secondary hover:bg-surface-tertiary text-text-primary flex min-h-10 w-full min-w-0 items-center gap-2 rounded-2xl border px-3 py-1.5 text-xs shadow-sm md:min-h-0"
        >
          <span
            className="bg-status-warning inline-block h-2 w-2 shrink-0 rounded-full"
            aria-hidden="true"
          />
          <span className="font-medium whitespace-nowrap">{pillLabel(cards.length)}</span>
          <span className="text-text-secondary min-w-0 flex-1 truncate" title={title}>
            {title}
          </span>
          <span className="text-text-secondary shrink-0" aria-hidden="true">
            <ChevronUp className="h-4 w-4" />
          </span>
        </button>
      </div>
    );
  }

  if (hidden) {
    return (
      <button
        type="button"
        data-testid="letibot-card-pill"
        aria-label={`Show ${pillLabel(cards.length)}`}
        onClick={show}
        className="border-border-medium bg-surface-secondary text-text-primary hover:bg-surface-tertiary mx-4 mb-2 inline-flex min-h-10 items-center gap-1.5 self-start rounded-full border px-3 py-1 text-xs font-medium shadow-sm md:min-h-0"
      >
        <span className="bg-status-warning inline-block h-2 w-2 rounded-full" aria-hidden="true" />
        {pillLabel(cards.length)}
      </button>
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
    if (busy) {
      return;
    }
    const digit = Number(event.key);
    if (Number.isInteger(digit) && digit >= 1 && digit <= 9) {
      const choice = current.choices[digit - 1];
      if (choice) {
        event.preventDefault();
        submit(current, { choice: choice.index });
      }
    }
  };

  const sendReply = () => {
    const trimmed = text.trim();
    if (!trimmed || busy) {
      return;
    }
    submit(current, { text: trimmed });
  };

  return (
    <div
      ref={dockRef}
      tabIndex={0}
      role="region"
      aria-label={marker.length > 0 ? `Waiting cards, ${marker}` : 'Waiting cards'}
      data-testid="letibot-card-dock"
      data-req-id={current.req_id}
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
      style={maxHeight == null ? undefined : { maxHeight }}
      className="border-border-medium bg-surface-secondary focus-visible:ring-text-primary mx-4 mb-2 flex flex-col overflow-hidden rounded-2xl border p-3 shadow-sm outline-hidden focus-visible:ring-2"
    >
      {marker.length > 0 && (
        <p
          data-testid="letibot-card-board"
          title={marker}
          className="text-text-secondary mb-1 truncate text-xs"
        >
          {marker}
        </p>
      )}
      <div className="flex items-center gap-2">
        {current.kind === 'sudo' || current.kind === 'secret' ? (
          <span
            className="text-status-warning inline-flex shrink-0"
            aria-hidden="true"
            data-testid="letibot-card-icon"
          >
            {current.kind === 'sudo' ? (
              <KeyRound className="h-4 w-4" />
            ) : (
              <Lock className="h-4 w-4" />
            )}
          </span>
        ) : (
          <span className="text-status-info text-sm" aria-hidden="true">
            {current.kind === 'permission' ? '!' : '?'}
          </span>
        )}
        <h3
          data-testid="letibot-card-title"
          className={cn(
            'text-text-primary min-w-0 flex-1 text-sm font-semibold',
            current.owner === 'board' ? 'line-clamp-2 break-words' : 'truncate',
          )}
        >
          {title}
        </h3>
        <span
          data-testid="letibot-card-count"
          className="text-text-secondary text-xs whitespace-nowrap"
        >
          {localize('com_ui_letibot_card_position', {
            current: index + 1,
            total: cards.length,
          })}
        </span>
        <button
          type="button"
          data-testid="letibot-card-prev"
          aria-label="Previous card"
          disabled={cards.length < 2}
          onClick={() => move(-1)}
          className={cn(
            'text-text-secondary hover:text-text-primary inline-flex h-10 min-w-10 items-center justify-center rounded-md text-lg leading-none md:h-7 md:min-w-7',
            lone && 'max-md:hidden',
            disabledInkClasses,
          )}
        >
          ‹
        </button>
        <button
          type="button"
          data-testid="letibot-card-next"
          aria-label="Next card"
          disabled={cards.length < 2}
          onClick={() => move(1)}
          className={cn(
            'text-text-secondary hover:text-text-primary inline-flex h-10 min-w-10 items-center justify-center rounded-md text-lg leading-none md:h-7 md:min-w-7',
            lone && 'max-md:hidden',
            disabledInkClasses,
          )}
        >
          ›
        </button>
        <button
          type="button"
          data-testid="letibot-card-collapse"
          aria-label="Collapse cards"
          onClick={collapse}
          className="text-text-secondary hover:text-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-md md:min-h-0 md:min-w-0"
        >
          <ChevronDown className="h-4 w-4" />
        </button>
        <button
          type="button"
          data-testid="letibot-card-hide"
          aria-label="Hide cards"
          onClick={hide}
          className="text-text-secondary hover:text-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-md md:min-h-0 md:min-w-0"
        >
          ×
        </button>
      </div>
      {/* What a long card holds scrolls under its title row; the side padding keeps a control's
          focus ring inside the scroll box. */}
      <div data-testid="letibot-card-dock-body" className="-mx-1 min-h-0 overflow-y-auto px-1">
        {current.body.length > 0 && (
          <p
            data-testid="letibot-card-body"
            className={cn(
              'text-text-primary mt-1.5 text-sm whitespace-pre-wrap',
              /* A command waiting for a password reads as a command, not as prose. */
              isValueCard(current) && 'font-mono text-xs',
            )}
          >
            {current.body}
          </p>
        )}
        {isValueCard(current) && (
          <div className="mt-2 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <input
                ref={valueRef}
                data-testid="letibot-secret-input"
                type={isMaskedCard(current) && !revealed ? 'password' : 'text'}
                aria-label={
                  isMaskedCard(current) ? 'Value for this request' : 'Answer to this card'
                }
                placeholder={isMaskedCard(current) ? 'Password…' : 'Type your answer…'}
                /* `new-password`, not `off`: a password manager honours the first and offers to save
                 * with the second. Nothing typed here is a password worth keeping. */
                autoComplete="new-password"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                value={value}
                disabled={busy}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!busy && value !== '') {
                      void sendValue(current, { value });
                    }
                  }
                }}
                className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm md:min-h-0"
              />
              {isMaskedCard(current) && (
                <button
                  type="button"
                  data-testid="letibot-secret-toggle"
                  aria-label={revealed ? 'Hide the value' : 'Show the value'}
                  aria-pressed={revealed}
                  disabled={busy}
                  onClick={() => setRevealed((shown) => !shown)}
                  className={cn(
                    'text-text-secondary hover:text-text-primary inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg md:h-7 md:w-7',
                    disabledInkClasses,
                  )}
                >
                  {revealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="letibot-secret-send"
                disabled={busy || value === ''}
                onClick={() => void sendValue(current, { value })}
                className={cn(
                  'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover min-h-10 rounded-lg px-3 py-1 text-sm font-medium md:min-h-0',
                  disabledInkClasses,
                )}
              >
                {localize('com_ui_letibot_send')}
              </button>
              <button
                type="button"
                data-testid="letibot-secret-cancel"
                disabled={busy}
                onClick={() => void sendValue(current, { refuse: true })}
                className={cn(
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0',
                  disabledInkClasses,
                )}
              >
                {localize('com_ui_cancel')}
              </button>
            </div>
          </div>
        )}
        {!isValueCard(current) && current.choices.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {current.choices.map((choice, position) => (
              <button
                key={choice.index}
                type="button"
                data-testid={`letibot-choice-${choice.index}`}
                disabled={busy}
                onClick={() => submit(current, { choice: choice.index })}
                className={cn(
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 min-w-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0 md:min-w-0',
                  disabledInkClasses,
                )}
              >
                {position + 1}. {choice.label}
              </button>
            ))}
          </div>
        )}
        {!isValueCard(current) && current.free_reply && (
          <div className="mt-2 flex items-center gap-2">
            <input
              type="text"
              data-testid="letibot-card-reply-input"
              aria-label="Reply to this card"
              placeholder="Reply to this card…"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.stopPropagation();
                  sendReply();
                }
              }}
              className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm md:min-h-0"
            />
            <button
              type="button"
              data-testid="letibot-card-reply-send"
              disabled={busy || text.trim() === ''}
              onClick={sendReply}
              className={cn(
                'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0',
                disabledInkClasses,
              )}
            >
              {localize('com_ui_letibot_reply')}
            </button>
          </div>
        )}
        {error.length > 0 && (
          <p
            role="alert"
            data-testid="letibot-card-error"
            className="text-status-error mt-2 text-xs"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
