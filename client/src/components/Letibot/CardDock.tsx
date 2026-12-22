import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAtomValue, useSetAtom } from 'jotai';
import { cn, disabledInkClasses } from '@librechat/client';
import { LETIBOT_ENDPOINT, QueryKeys } from 'librechat-data-provider';
import type { LetibotAnswerPayload, LetibotHeadCard } from 'librechat-data-provider';
import {
  letibotCardsKey,
  useAnswerLetibotCardMutation,
  useLetibotCardsQuery,
} from '~/data-provider/Letibot/cards';
import { useLocalize } from '~/hooks';
import { isLetibotCardsHidden, setLetibotCardsHidden } from './storage';
import { isRequestedCard, letibotCardRequestAtom } from './state';

const SWIPE_MIN_PX = 40;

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

export type LetibotCardDockProps = {
  conversationId?: string | null;
  endpoint?: string | null;
  model?: string | null;
  /** The conversation's turn is in flight; a card raised during it is listed once it ends. */
  generationActive?: boolean;
};

/**
 * The waiting cards of a letibot session, pinned above the composer one at a time. Arrows skip
 * between cards; a choice, a digit or the card's own reply answers exactly the card on screen by
 * its `req_id`. The composer above stays a plain prompt box. A message's card line asks for one
 * card here: the dock shows it, and shows itself if it was hidden.
 */
export default function LetibotCardDock({
  conversationId,
  endpoint,
  model,
  generationActive = false,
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
  const [text, setText] = useState('');
  const [error, setError] = useState('');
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
    setHidden(conversationId ? isLetibotCardsHidden(conversationId) : false);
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
    focusWhenShown.current = true;
    clearRequest(null);
  }, [mine, request, active, conversationId, dataUpdatedAt, cards, clearRequest]);

  const index = Math.max(
    0,
    cards.findIndex((card) => card.req_id === selectedId),
  );
  const current: LetibotHeadCard | undefined = cards[index];
  const currentId = current?.req_id;
  const busy = answer.isLoading && answer.variables?.req_id === currentId;

  useEffect(() => {
    setText('');
    setError('');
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
          onSuccess: () => {
            setText('');
            setSelectedId(neighbour && neighbour !== card.req_id ? neighbour : null);
            /* The server settled the message that held this card, so its line reads answered once
             * re-read. A turn in flight keeps its streaming messages as they are. */
            if (!generationActive && conversationId) {
              void queryClient.invalidateQueries([QueryKeys.messages, conversationId]);
            }
          },
          onError: (mutationError) => setError(errorText(mutationError)),
        },
      );
    },
    [active, answer, cards, conversationId, endpoint, generationActive, index, model, queryClient],
  );

  if (isLoading || !current) {
    return null;
  }

  const hide = () => {
    if (conversationId) {
      setLetibotCardsHidden(conversationId, true);
    }
    setHidden(true);
  };

  const show = () => {
    if (conversationId) {
      setLetibotCardsHidden(conversationId, false);
    }
    setHidden(false);
  };

  const pillLabel = (count: number) => `${count} card${count === 1 ? '' : 's'}`;
  const marker = boardRowMarker(current);
  const title = cardTitle(current);

  if (hidden) {
    return (
      <button
        type="button"
        data-testid="letibot-card-pill"
        aria-label={`Show ${pillLabel(cards.length)}`}
        onClick={show}
        className="border-border-medium bg-surface-secondary text-text-primary hover:bg-surface-tertiary mx-4 mb-2 inline-flex items-center gap-1.5 self-start rounded-full border px-3 py-1 text-xs font-medium shadow-sm"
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
      className="border-border-medium bg-surface-secondary focus-visible:ring-text-primary mx-4 mb-2 rounded-2xl border p-3 shadow-sm outline-hidden focus-visible:ring-2"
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
        <span className="text-status-info text-sm" aria-hidden="true">
          {current.kind === 'permission' ? '!' : '?'}
        </span>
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
            'text-text-secondary hover:text-text-primary inline-flex h-7 min-w-7 items-center justify-center rounded-md text-lg leading-none',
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
            'text-text-secondary hover:text-text-primary inline-flex h-7 min-w-7 items-center justify-center rounded-md text-lg leading-none',
            disabledInkClasses,
          )}
        >
          ›
        </button>
        <button
          type="button"
          data-testid="letibot-card-hide"
          aria-label="Hide cards"
          onClick={hide}
          className="text-text-secondary hover:text-text-primary"
        >
          ×
        </button>
      </div>
      {current.body.length > 0 && (
        <p className="text-text-primary mt-1.5 text-sm whitespace-pre-wrap">{current.body}</p>
      )}
      {current.choices.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {current.choices.map((choice, position) => (
            <button
              key={choice.index}
              type="button"
              data-testid={`letibot-choice-${choice.index}`}
              disabled={busy}
              onClick={() => submit(current, { choice: choice.index })}
              className={cn(
                'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary rounded-lg border px-2.5 py-1 text-sm',
                disabledInkClasses,
              )}
            >
              {position + 1}. {choice.label}
            </button>
          ))}
        </div>
      )}
      {current.free_reply && (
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
            className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm"
          />
          <button
            type="button"
            data-testid="letibot-card-reply-send"
            disabled={busy || text.trim() === ''}
            onClick={sendReply}
            className={cn(
              'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary rounded-lg border px-2.5 py-1 text-sm',
              disabledInkClasses,
            )}
          >
            {localize('com_ui_letibot_reply')}
          </button>
        </div>
      )}
      {error.length > 0 && (
        <p role="alert" data-testid="letibot-card-error" className="text-status-error mt-2 text-xs">
          {error}
        </p>
      )}
    </div>
  );
}
