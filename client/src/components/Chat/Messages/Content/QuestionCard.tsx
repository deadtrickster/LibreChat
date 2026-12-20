import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import { disabledFillClasses } from '@librechat/client';
import type { TMessage } from 'librechat-data-provider';
import type { QuestionCard as Card, QuestionCardAnswer } from '~/data-provider/Cards/service';
import { answerQuestionCard } from '~/data-provider/Cards/service';
import { upsertMessage } from '~/hooks/Collab/useCollabEvents';
import { useAuthContext } from '~/hooks/AuthContext';
import { useMessageContext } from '~/Providers/MessageContext';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

export type CardPart = { type: 'card'; card: Card };

export function isCardPart(part: unknown): part is CardPart {
  const p = part as { type?: unknown; card?: { id?: unknown; choices?: unknown } } | null;
  return p?.type === 'card' && typeof p.card?.id === 'string' && Array.isArray(p.card?.choices);
}

const answerOf = (m: TMessage): QuestionCardAnswer | undefined =>
  (m.metadata as { cardAnswer?: QuestionCardAnswer } | undefined)?.cardAnswer;

/**
 * Every answer to one card, read from the conversation's cached messages, which live events keep
 * current. Subscribes to the cache only, so it never becomes the query's fetcher.
 */
function useAnswers(conversationId: string | null | undefined, cardId: string) {
  const queryClient = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) => queryClient.getQueryCache().subscribe(onChange),
    [queryClient],
  );
  const data = useSyncExternalStore(subscribe, () =>
    queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId ?? '']),
  );
  return useMemo(
    () => (data ?? []).map(answerOf).filter((a): a is QuestionCardAnswer => a?.cardId === cardId),
    [data, cardId],
  );
}

type ChoiceState = 'idle' | 'picked' | 'right' | 'wrong';

/**
 * A question card: big tap targets a child can hit, one tap answers (multi: pick, then submit).
 * The answer is posted as the tapping person's message; poll cards show who voted for what.
 */
export default function QuestionCard({
  card,
  conversationId,
}: {
  card: Card;
  conversationId?: string | null;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  const userId = user?.id;
  const answers = useAnswers(conversationId, card.id);
  const mine = answers.find((a) => a.by.id === userId);
  const [selected, setSelected] = useState<number[]>([]);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  const notMine = card.for != null && card.for.id !== userId;
  const locked = mine != null || notMine || sending || !conversationId;
  const revealed = mine != null && card.reveal && card.correct != null;
  const picks = mine?.choices ?? selected;

  const send = async (choices: number[]) => {
    if (!conversationId) {
      return;
    }
    setSending(true);
    setFailed(false);
    try {
      const message = await answerQuestionCard(conversationId, card.id, choices);
      queryClient.setQueryData<TMessage[]>([QueryKeys.messages, conversationId], (messages) =>
        upsertMessage(messages, message),
      );
    } catch {
      setFailed(true);
      if (card.mode !== 'multi') {
        setSelected([]);
      }
    } finally {
      setSending(false);
    }
  };

  const tap = (index: number) => {
    if (locked) {
      return;
    }
    if (card.mode === 'multi') {
      setSelected((prev) =>
        prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index],
      );
      return;
    }
    setSelected([index]);
    send([index]);
  };

  const stateOf = (index: number): ChoiceState => {
    if (revealed && index === card.correct) {
      return 'right';
    }
    if (revealed && picks.includes(index)) {
      return 'wrong';
    }
    return picks.includes(index) ? 'picked' : 'idle';
  };

  const voters = (index: number) => answers.filter((a) => a.choices.includes(index));
  const hasImages = card.choices.some((c) => c.image);

  return (
    <div
      className="border-border-medium bg-surface-secondary my-2 w-full max-w-xl rounded-2xl border p-3"
      data-testid="question-card"
      data-card-mode={card.mode}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="text-text-primary text-lg font-semibold sm:text-xl">{card.prompt}</p>
        {card.for && (
          <span
            className="bg-surface-tertiary text-text-secondary rounded-full px-2 py-0.5 text-sm"
            data-testid="question-card-for"
          >
            {localize('com_ui_card_for', { name: card.for.name })}
          </span>
        )}
      </div>
      <div className={cn('grid gap-2', card.choices.length > 1 && 'grid-cols-2')}>
        {card.choices.map((choice, index) => {
          const state = stateOf(index);
          const who = card.mode === 'poll' ? voters(index) : [];
          return (
            <button
              key={index}
              type="button"
              disabled={locked}
              aria-pressed={state !== 'idle'}
              onClick={() => tap(index)}
              data-testid="question-card-choice"
              data-state={state}
              className={cn(
                'flex min-h-[72px] flex-col items-center justify-center gap-1 rounded-xl border-2 p-2 text-center text-lg font-medium transition-colors',
                'text-text-primary disabled:cursor-default',
                state === 'idle' && 'border-border-medium bg-surface-primary',
                state === 'idle' && !locked && 'hover:bg-surface-hover active:scale-[0.98]',
                state === 'picked' && 'border-status-info-border bg-status-info-subtle',
                state === 'right' && 'border-status-success-border bg-status-success-subtle',
                state === 'wrong' && 'border-status-error-border bg-status-error-subtle',
              )}
            >
              {choice.image && (
                <img
                  src={choice.image}
                  alt=""
                  loading="lazy"
                  className="aspect-square w-full max-w-[160px] rounded-lg object-cover"
                />
              )}
              {!choice.image && choice.icon && (
                <span className="text-4xl leading-none" aria-hidden="true">
                  {choice.icon}
                </span>
              )}
              <span className={cn('break-words', hasImages && 'text-base')}>
                {choice.image && choice.icon ? `${choice.icon} ` : ''}
                {choice.label}
              </span>
              {state === 'right' && (
                <span className="text-status-success-strong text-sm">
                  {localize('com_ui_card_correct')}
                </span>
              )}
              {state === 'wrong' && (
                <span className="text-status-error-strong text-sm">
                  {localize('com_ui_card_wrong')}
                </span>
              )}
              {who.length > 0 && (
                <span className="text-text-secondary text-sm" data-testid="question-card-voters">
                  {who.length} · {who.map((a) => a.by.name).join(', ')}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {card.mode === 'multi' && mine == null && !notMine && (
        <button
          type="button"
          disabled={selected.length === 0 || sending}
          onClick={() => send([...selected].sort((a, b) => a - b))}
          className={cn(
            'bg-surface-submit hover:bg-surface-submit-hover mt-2 min-h-[56px] w-full rounded-xl text-lg font-semibold text-white disabled:opacity-40',
            disabledFillClasses,
          )}
          data-testid="question-card-submit"
        >
          {localize('com_ui_submit')}
        </button>
      )}
      {card.mode !== 'poll' && answers.length > 0 && (
        <p className="text-text-secondary mt-2 text-sm" data-testid="question-card-answered">
          {localize('com_ui_card_answered', { names: answers.map((a) => a.by.name).join(', ') })}
        </p>
      )}
      {failed && (
        <p className="text-status-error-strong mt-2 text-sm" role="alert">
          {localize('com_ui_card_failed')}
        </p>
      )}
    </div>
  );
}

/** The card of a `card` content part, in the conversation of the message it renders in. */
export function QuestionCardPart({ part }: { part: CardPart }) {
  const { conversationId } = useMessageContext();
  return <QuestionCard card={part.card} conversationId={conversationId} />;
}
