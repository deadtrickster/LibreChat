/**
 * The one card component, in two placements: the transcript's one-line record (`inline`) and the
 * pinned card above the composer (`pinned`). Both read a `CardPayload`, so a remote card and a
 * native ask/approval draw the same structure; the answer leaves as a `CardResolution` and the one
 * answer function (`useAnswerDecision`) decides where it goes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock } from 'lucide-react';
import { cn, disabledInkClasses } from '@librechat/client';
import { ASK_USER_DECLINED_ANSWER } from '@librechat/chat';
import type { CardChoice, CardPayload, CardQuestion } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useLocalize } from '~/hooks';
import {
  cardTitleOf,
  choiceLabelOf,
  lineTextOf,
  lineTooltipOf,
  oneLine,
  stateChipOf,
} from './model';
import type { CardResolution } from './model';

const kindInk = (kind: CardPayload['kind']): string =>
  kind === 'question' ? 'text-status-info' : 'text-status-warning';

function KindGlyph({ card }: { card: CardPayload }) {
  if (card.kind === 'value') {
    return card.variant === 'sudo' ? (
      <KeyRound className="h-4 w-4" />
    ) : (
      <Lock className="h-4 w-4" />
    );
  }
  return <>{card.kind === 'permission' ? '!' : '?'}</>;
}

export type CardLineProps = {
  card: CardPayload;
  streaming?: boolean;
  /** Open the pinned copy when the line is clicked; absent keeps the line inert. */
  onOpen?: () => void;
};

/** A card in a message is one compact line: an icon, what it asks cut to one line, and its state.
 *  An open line is a button that pins the card above the composer; a settled one is history. */
export function CardLine({ card, streaming = false, onOpen }: CardLineProps) {
  const settled = card.decision.status === 'answered';
  const text = lineTextOf(card);
  const chip = stateChipOf(card);
  const isStreaming = streaming || card.decision.status === 'streaming';

  const content = (
    <>
      <span className={cn('shrink-0 text-sm font-semibold', kindInk(card.kind))} aria-hidden="true">
        <KindGlyph card={card} />
      </span>
      <span data-testid="card-text" className="text-text-primary min-w-0 flex-1 truncate">
        {text}
      </span>
      <span
        data-testid="card-state"
        data-state={settled ? 'answered' : 'open'}
        title={card.decision.note}
        className={cn(
          'shrink-0 rounded-full px-2 py-0.5 text-xs whitespace-nowrap',
          settled
            ? 'bg-surface-tertiary text-text-secondary'
            : 'bg-status-warning/15 text-status-warning',
        )}
      >
        {chip}
      </span>
    </>
  );

  const identity = {
    'data-testid': 'card',
    'data-card-kind': card.kind,
    'data-settled': settled ? 'true' : 'false',
    'data-req-id': card.decision.id || undefined,
    'data-streaming': isStreaming ? 'true' : undefined,
    title: lineTooltipOf(card),
    className: 'not-prose my-1 flex min-h-10 w-full items-center gap-2 text-sm md:min-h-0',
  };

  if (settled || isStreaming || !onOpen) {
    return <div {...identity}>{content}</div>;
  }
  return (
    <button
      type="button"
      {...identity}
      aria-label={`Show the card: ${text}`}
      onClick={onOpen}
      className={cn(
        identity.className,
        'hover:bg-surface-tertiary -mx-2 rounded-lg px-2 py-0.5 text-left',
      )}
    >
      {content}
    </button>
  );
}

/** The answers a batch has collected so far, as the resume route takes them (values, joined). */
function answersOf(
  questions: CardQuestion[],
  selected: Record<string, number[]>,
  text: Record<string, string>,
): Record<string, string> {
  const answers: Record<string, string> = {};
  for (const question of questions) {
    const typed = (text[question.id] ?? '').trim();
    const picked = selected[question.id] ?? [];
    const values = picked
      .map((number) => question.options.find((option) => option.number === number))
      .filter((option): option is CardChoice => option != null)
      .map((option) => option.optionId ?? option.label)
      .filter((value) => value.length > 0);
    const combined = question.multiSelect ? [...values] : [];
    if (typed.length > 0) {
      combined.push(typed);
    } else if (!question.multiSelect && values[0] != null) {
      combined.push(values[0]);
    }
    if (combined.length > 0) {
      answers[question.id] = combined.join(', ');
    }
  }
  return answers;
}

type QuestionFormProps = {
  question: CardQuestion;
  selected: number[];
  text: string;
  busy: boolean;
  onToggle: (number: number) => void;
  onText: (value: string) => void;
  onEnter: () => void;
};

function QuestionOptions({
  question,
  options,
  selected,
  busy,
  multiSelect,
  onToggle,
}: {
  question: CardQuestion;
  options: CardChoice[];
  selected: number[];
  busy: boolean;
  multiSelect: boolean;
  onToggle: (number: number) => void;
}) {
  if (options.length === 0) {
    return null;
  }
  return (
    <div data-testid="card-options" className="mt-2 flex flex-wrap gap-2">
      {options.map((option, position) => (
        <button
          key={option.number}
          type="button"
          data-testid={`card-choice-${option.number}`}
          data-selected={multiSelect ? selected.includes(option.number) : undefined}
          aria-pressed={multiSelect ? selected.includes(option.number) : undefined}
          disabled={busy || option.disabled}
          onClick={() => onToggle(option.number)}
          className={cn(
            'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 min-w-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0 md:min-w-0',
            disabledInkClasses,
          )}
        >
          {question.options.length > 0 || options.length > 1 ? `${position + 1}. ` : ''}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export type CardViewProps = {
  card: CardPayload;
  placement: 'inline' | 'pinned';
  /** Inline: the card line's click opens the pinned copy. */
  onOpen?: () => void;
  /** Inline: the fence is still streaming. */
  streaming?: boolean;
  /** Pinned: the dock's own controls beside the title (count, arrows, hide, collapse). */
  headerActions?: ReactNode;
  /** Pinned: a quiet line above the title (a board row). */
  marker?: string;
  /** Pinned: lock every control while an answer is on its way. */
  busy?: boolean;
  /** Pinned: what went wrong sending the answer. */
  error?: string;
  /** Pinned: send the card's answer. */
  onResolve?: (resolution: CardResolution) => void | Promise<unknown>;
};

/**
 * One card: `inline` draws the transcript's one-line record, `pinned` the actionable card the dock
 * holds above the composer. Same payload, same options, same keyboard, same settled state.
 */
export function CardView(props: CardViewProps) {
  if (props.placement === 'inline') {
    return (
      <CardLine card={props.card} streaming={props.streaming} onOpen={props.onOpen} />
    );
  }
  return <PinnedCard {...props} />;
}

/** The pinned card: title row, body, options, reply or value field, and its error line. */
function PinnedCard({
  card,
  headerActions,
  marker,
  busy = false,
  error = '',
  onResolve,
}: CardViewProps) {
  const localize = useLocalize();
  const [text, setText] = useState('');
  const [value, setValue] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState<Record<string, number[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  const cardKey = `${card.decision.id}\u0000${card.kind}\u0000${card.title}\u0000${card.body}`;
  useEffect(() => {
    setText('');
    setValue('');
    setRevealed(false);
    setStep(0);
    setSelected({});
    setDrafts({});
  }, [cardKey]);

  /* A value lives here and nowhere else. The callback ref is the one moment the node is leaving:
   * React hands it back before it drops it, so the value goes with the node. */
  const valueNode = useRef<HTMLInputElement | null>(null);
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

  const isValue = card.kind === 'value';
  const masked = isValue && card.masked;
  const settled = card.decision.status !== 'open';
  const questions = card.questions;
  const stepped =
    questions != null && (questions.length > 1 || questions[0].multiSelect === true);
  const activeIndex = questions != null ? Math.min(step, Math.max(questions.length - 1, 0)) : 0;
  const activeQuestion = stepped && questions != null ? questions[activeIndex] : null;

  const title = cardTitleOf(card, localize);
  const body = activeQuestion?.body ?? card.body;
  const because = activeQuestion?.because ?? card.because;
  const options = activeQuestion?.options ?? card.options;
  const otherLabel = activeQuestion?.otherLabel ?? card.otherLabel;

  const canResolve = !busy && !settled && onResolve != null;

  const resolve = useCallback(
    (resolution: CardResolution) => {
      if (!canResolve || onResolve == null) {
        return;
      }
      void Promise.resolve(onResolve(resolution)).finally(() => {
        if (resolution.kind === 'value' || resolution.kind === 'refuse') {
          setValue('');
          return;
        }
        if (resolution.kind === 'reply') {
          setText('');
        }
      });
    },
    [canResolve, onResolve],
  );

  const sendChoice = (option: CardChoice) => {
    if (option.disabled) {
      return;
    }
    resolve({ kind: 'choice', number: option.number });
  };

  const sendReply = () => {
    const trimmed = text.trim();
    if (!trimmed || !canResolve) {
      return;
    }
    resolve({ kind: 'reply', text: trimmed });
  };

  /** A stepped/batch question's picked rows and typed text. */
  const toggleQuestionOption = (question: CardQuestion, number: number) => {
    setSelected((previous) => {
      const current = previous[question.id] ?? [];
      if (question.multiSelect) {
        return {
          ...previous,
          [question.id]: current.includes(number)
            ? current.filter((entry) => entry !== number)
            : [...current, number],
        };
      }
      setDrafts((old) => ({ ...old, [question.id]: '' }));
      return { ...previous, [question.id]: [number] };
    });
  };

  const setQuestionText = (question: CardQuestion, next: string) => {
    setDrafts((previous) => ({ ...previous, [question.id]: next }));
    if (next.trim().length > 0) {
      setSelected((previous) => ({ ...previous, [question.id]: [] }));
    }
  };

  const batchAnswers = useMemo(
    () => (questions != null ? answersOf(questions, selected, drafts) : {}),
    [questions, selected, drafts],
  );
  const batchReady =
    questions != null && questions.every((question) => (batchAnswers[question.id] ?? '') !== '');

  const submitBatch = () => {
    if (!batchReady || !canResolve) {
      return;
    }
    resolve({ kind: 'answers', answers: batchAnswers });
  };

  const skipBatch = () => {
    if (!canResolve || questions == null) {
      return;
    }
    resolve({
      kind: 'answers',
      answers: Object.fromEntries(
        questions.map((question) => [question.id, ASK_USER_DECLINED_ANSWER]),
      ),
    });
  };

  const onReplyKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (activeQuestion != null) {
      if (activeIndex < (questions?.length ?? 1) - 1) {
        setStep(activeIndex + 1);
        return;
      }
      submitBatch();
      return;
    }
    sendReply();
  };

  const valueInput = (
    <div className="mt-2 flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <input
          ref={valueRef}
          data-testid="card-value-input"
          type={masked && !revealed ? 'password' : 'text'}
          aria-label={masked ? 'Value for this request' : 'Answer to this card'}
          placeholder={masked ? 'Password…' : 'Type your answer…'}
          /* `new-password`, not `off`: a password manager honours the first and offers to save
           * with the second. Nothing typed here is a password worth keeping. */
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={value}
          disabled={busy || settled}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              if (!busy && !settled && value !== '') {
                resolve({ kind: 'value', value });
              }
            }
          }}
          className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm md:min-h-0"
        />
        {masked && (
          <button
            type="button"
            data-testid="card-value-toggle"
            aria-label={revealed ? 'Hide the value' : 'Show the value'}
            aria-pressed={revealed}
            disabled={busy || settled}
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
          data-testid="card-value-send"
          disabled={busy || settled || value === ''}
          onClick={() => resolve({ kind: 'value', value })}
          className={cn(
            'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover min-h-10 rounded-lg px-3 py-1 text-sm font-medium md:min-h-0',
            disabledInkClasses,
          )}
        >
          {localize('com_ui_letibot_send')}
        </button>
        <button
          type="button"
          data-testid="card-value-cancel"
          disabled={busy || settled}
          onClick={() => resolve({ kind: 'refuse' })}
          className={cn(
            'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0',
            disabledInkClasses,
          )}
        >
          {localize('com_ui_cancel')}
        </button>
      </div>
    </div>
  );

  return (
    <div
      data-testid="card-panel"
      data-card-kind={card.kind}
      data-state={card.decision.status}
      className="flex min-h-0 flex-col"
    >
      {marker != null && marker.length > 0 && (
        <p
          data-testid="card-board"
          title={marker}
          className="text-text-secondary mb-1 truncate text-xs"
        >
          {marker}
        </p>
      )}
      <div className="flex items-center gap-2">
        <span
          className={cn('inline-flex shrink-0', kindInk(card.kind))}
          aria-hidden="true"
          data-testid="card-icon"
        >
          <KindGlyph card={card} />
        </span>
        <h3
          data-testid="card-title"
          className={cn(
            'text-text-primary min-w-0 flex-1 text-sm font-semibold',
            card.variant === 'board' || (marker != null && marker.length > 0)
              ? 'line-clamp-2 break-words'
              : 'truncate',
          )}
        >
          {title}
        </h3>
        {headerActions}
      </div>
      {/* What a long card holds scrolls under its title row; the side padding keeps a control's
          focus ring inside the scroll box. */}
      <div data-testid="card-dock-body" className="-mx-1 min-h-0 overflow-y-auto px-1">
        {body.length > 0 && (
          <p
            data-testid="card-body"
            className={cn(
              'text-text-primary mt-1.5 text-sm whitespace-pre-wrap',
              /* A command waiting for a password reads as a command, not as prose. */
              isValue && 'font-mono text-xs',
            )}
          >
            {body}
          </p>
        )}
        {because.length > 0 && (
          <p data-testid="card-because" className="text-text-secondary mt-1 text-xs italic">
            {because}
          </p>
        )}
        {activeQuestion == null && card.target.length > 0 && (
          <p data-testid="card-target" className="text-text-secondary mt-1 font-mono text-xs">
            {card.target}
          </p>
        )}
        {activeQuestion != null && activeQuestion.header.length > 0 && (
          <p data-testid="card-question-header" className="text-text-secondary mt-1 text-xs font-medium">
            {activeQuestion.header}
          </p>
        )}
        {isValue && valueInput}
        {!isValue && activeQuestion == null && options.length > 0 && (
          <div data-testid="card-options" className="mt-2 flex flex-wrap gap-2">
            {options.map((option, position) => (
              <button
                key={option.number}
                type="button"
                data-testid={`card-choice-${option.number}`}
                disabled={busy || settled || option.disabled}
                onClick={() => sendChoice(option)}
                className={cn(
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 min-w-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0 md:min-w-0',
                  disabledInkClasses,
                )}
              >
                {position + 1}. {choiceLabelOf(option, localize)}
              </button>
            ))}
          </div>
        )}
        {!isValue && activeQuestion != null && (
          <QuestionOptions
            question={activeQuestion}
            options={activeQuestion.options}
            selected={selected[activeQuestion.id] ?? []}
            busy={busy || settled}
            multiSelect={activeQuestion.multiSelect}
            onToggle={(number) => toggleQuestionOption(activeQuestion, number)}
          />
        )}
        {card.optionsNote.length > 0 && (
          <p data-testid="card-options-note" className="text-text-secondary mt-1 text-xs italic">
            {card.optionsNote}
          </p>
        )}
        {!isValue && !settled && (activeQuestion != null || card.reply) && (
          <div className="mt-2 flex items-center gap-2">
            <input
              type="text"
              data-testid="card-reply-input"
              aria-label="Reply to this card"
              placeholder={otherLabel ?? 'Reply to this card…'}
              value={activeQuestion != null ? (drafts[activeQuestion.id] ?? '') : text}
              disabled={busy}
              onChange={(event) =>
                activeQuestion != null
                  ? setQuestionText(activeQuestion, event.target.value)
                  : setText(event.target.value)
              }
              onKeyDown={onReplyKeyDown}
              className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm md:min-h-0"
            />
            {activeQuestion == null && (
              <button
                type="button"
                data-testid="card-reply-send"
                disabled={busy || text.trim() === ''}
                onClick={sendReply}
                className={cn(
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0',
                  disabledInkClasses,
                )}
              >
                {localize('com_ui_letibot_reply')}
              </button>
            )}
          </div>
        )}
        {activeQuestion != null && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="card-question-skip"
              disabled={busy}
              onClick={skipBatch}
              className={cn(
                'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0',
                disabledInkClasses,
              )}
            >
              {localize('com_ui_skip')}
            </button>
            {activeIndex > 0 && (
              <button
                type="button"
                data-testid="card-question-back"
                disabled={busy}
                onClick={() => setStep(activeIndex - 1)}
                className={cn(
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0',
                  disabledInkClasses,
                )}
              >
                {localize('com_ui_back')}
              </button>
            )}
            {activeIndex < (questions?.length ?? 1) - 1 ? (
              <button
                type="button"
                data-testid="card-question-next"
                disabled={busy || (batchAnswers[activeQuestion.id] ?? '') === ''}
                onClick={() => setStep(activeIndex + 1)}
                className={cn(
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:min-h-0',
                  disabledInkClasses,
                )}
              >
                {localize('com_ui_next')}
              </button>
            ) : (
              <button
                type="button"
                data-testid="card-question-submit"
                disabled={busy || !batchReady}
                onClick={submitBatch}
                className={cn(
                  'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover min-h-10 rounded-lg px-3 py-1 text-sm font-medium md:min-h-0',
                  disabledInkClasses,
                )}
              >
                {localize('com_ui_submit')}
              </button>
            )}
          </div>
        )}
        {error.length > 0 && (
          <p
            role="alert"
            data-testid="card-error"
            className="text-status-error mt-2 text-xs"
          >
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

export default CardView;
