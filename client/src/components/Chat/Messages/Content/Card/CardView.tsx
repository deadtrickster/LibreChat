/**
 * The one card component, in two placements: the transcript's one-line record (`inline`) and the
 * pinned card above the composer (`pinned`). Both read a `CardPayload`, so a remote card and a
 * native ask/approval draw the same structure; the answer leaves as a `CardResolution` and the one
 * answer function (`useAnswerDecision`) decides where it goes.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock } from 'lucide-react';
import { cn, disabledInkClasses } from '@librechat/client';
import { ASK_USER_DECLINED_ANSWER } from '@librechat/chat';
import type { CardChoice, CardPayload, CardQuestion } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useLocalize } from '~/hooks';
import {
  cardTitleOf,
  choiceLabelOf,
  isSteppedCalls,
  lineTextOf,
  lineTooltipOf,
  optionOpensField,
  stateChipOf,
} from './model';
import type { CardCallDecision, CardCallDraft, CardResolution } from './model';
import { AdviceBlock, AdviceChip } from './Advice';

/** The edited arguments when they parse as a plain object, the only shape the resume route takes. */
function parseArgs(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A batch's decisions without any typed value: a value never outlives its field. */
function withoutValues(
  decisions: Record<string, CardCallDecision>,
): Record<string, CardCallDecision> {
  return Object.fromEntries(
    Object.entries(decisions).filter(([, decision]) => decision.decision !== 'value'),
  );
}

/** Whether `onResolve` came back as a failure; a bare return or a rejection is decided by type. */
const failed = (result: unknown): boolean =>
  result != null && typeof result === 'object' && (result as { ok?: unknown }).ok === false;

/** The option a call's decision was made with, for its pressed state. */
function decisionOptionId(decision: CardCallDecision | undefined): string | null {
  if (decision == null || decision.decision === 'respond' || decision.decision === 'value') {
    return null;
  }
  return decision.decision;
}

const fieldButton =
  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0';
const primaryButton =
  'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover min-h-10 rounded-lg px-3 py-1 text-sm font-medium md:[@media(pointer:fine)]:min-h-0';
/** A long label wraps under its own text, left-aligned, with the number hanging before it. */
const optionButton =
  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary flex min-h-10 max-w-full min-w-10 items-center rounded-lg border px-2.5 py-1 text-start text-sm md:[@media(pointer:fine)]:min-h-0 md:[@media(pointer:fine)]:min-w-0';

/** Kept in view at the foot of a pinned card's scrolling body; the fill hides what scrolls under. */
const stickyActions = 'bg-surface-secondary sticky bottom-0 z-10';

const fieldInput =
  'border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0';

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
  const localize = useLocalize();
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
      {card.advice != null && <AdviceChip advice={card.advice} />}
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
    className:
      'not-prose my-1 flex min-h-10 w-full items-center gap-2 text-sm md:[@media(pointer:fine)]:min-h-0',
  };

  if (settled || isStreaming || !onOpen) {
    return <div {...identity}>{content}</div>;
  }
  return (
    <button
      type="button"
      {...identity}
      aria-label={localize('com_ui_card_show', { text })}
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
          className={cn(optionButton, disabledInkClasses)}
        >
          <span className="flex min-w-0 items-baseline gap-1">
            {(question.options.length > 0 || options.length > 1) && (
              <span className="shrink-0 tabular-nums">{position + 1}.</span>
            )}{' '}
            <span className="min-w-0 wrap-anywhere">{option.label}</span>
          </span>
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
  /** Pinned: the source no longer holds this request; `busy` keeps its decisions locked. */
  expired?: boolean;
  /** Pinned, expired: read the card's source again. */
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Pinned: a batch's decisions as the dock keeps them, so folding the dock loses none. */
  callDraft?: CardCallDraft;
  onCallDraft?: (draft: CardCallDraft) => void;
  /** Pinned: send the card's answer. */
  onResolve?: (resolution: CardResolution) => void | Promise<unknown>;
};

/**
 * One card: `inline` draws the transcript's one-line record, `pinned` the actionable card the dock
 * holds above the composer. Same payload, same options, same keyboard, same settled state.
 */
export function CardView(props: CardViewProps) {
  if (props.placement === 'inline') {
    return <CardLine card={props.card} streaming={props.streaming} onOpen={props.onOpen} />;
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
  expired = false,
  onRefresh,
  refreshing = false,
  callDraft,
  onCallDraft,
  onResolve,
}: CardViewProps) {
  const localize = useLocalize();
  const invalidJsonId = useId();
  const [text, setText] = useState('');
  const [value, setValue] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState<Record<string, number[]>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  /** The argument editor's text while it is open. */
  const [editing, setEditing] = useState<string | null>(null);
  /** The always-allow rung being confirmed, with its rule as the person edits it. */
  const [ruleFor, setRuleFor] = useState<{ number: number; rule: string; text: string } | null>(
    null,
  );
  const [callStep, setCallStep] = useState(() => callDraft?.step ?? 0);
  const [callDecisions, setCallDecisions] = useState<Record<string, CardCallDecision>>(
    () => callDraft?.decisions ?? {},
  );
  const draftRef = useRef({ callDraft, onCallDraft });
  draftRef.current = { callDraft, onCallDraft };

  const cardKey = `${card.decision.id}\u0000${card.kind}\u0000${card.title}\u0000${card.body}`;
  /* The card whose batch the state holds: a report waits until a new card's draft is loaded. */
  const [loadedKey, setLoadedKey] = useState(cardKey);
  useEffect(() => {
    const draft = draftRef.current.callDraft;
    setLoadedKey(cardKey);
    setText('');
    setValue('');
    setRevealed(false);
    setStep(0);
    setSelected({});
    setDrafts({});
    setEditing(null);
    setRuleFor(null);
    setCallStep(draft?.step ?? 0);
    setCallDecisions(draft?.decisions ?? {});
  }, [cardKey]);

  useEffect(() => {
    if (loadedKey !== cardKey) {
      return;
    }
    draftRef.current.onCallDraft?.({ step: callStep, decisions: withoutValues(callDecisions) });
  }, [loadedKey, cardKey, callStep, callDecisions]);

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

  const settled = card.decision.status !== 'open';
  const calls = card.calls ?? [];
  const steppedCalls = isSteppedCalls(card);
  const callIndex = Math.min(callStep, Math.max(calls.length - 1, 0));
  const activeCall = steppedCalls ? calls[callIndex] : null;
  /* A stepped batch asks a value only on the call that needs one; that step's field holds it. */
  const callNeedsValue = activeCall != null && activeCall.value != null;
  const isValue = activeCall != null ? callNeedsValue : card.kind === 'value';
  const masked = activeCall != null ? activeCall.value?.masked !== false : isValue && card.masked;
  const questions = card.questions;
  const stepped = questions != null && (questions.length > 1 || questions[0].multiSelect === true);
  const questionCount = questions?.length ?? 1;
  /* A question card is its question, an answer box and buttons: no header word, no reason. A
   * board question keeps its title, which names the seat asking. */
  const isAsk =
    card.kind === 'question' && card.variant !== 'board' && (marker == null || marker === '');
  const activeIndex = questions != null ? Math.min(step, Math.max(questions.length - 1, 0)) : 0;
  const activeQuestion = stepped && questions != null ? questions[activeIndex] : null;

  /* A call with no description of its own says what it needs, not the first call's words. */
  const title =
    activeCall != null
      ? activeCall.title || cardTitleOf({ ...card, title: '' }, localize)
      : cardTitleOf(card, localize);
  const body = activeCall?.body ?? activeQuestion?.body ?? card.body;
  /* A permission's command shows once: three lines until opened, one line while the rule
     editor holds the full copy. */
  const clampsBody = card.kind === 'permission' && activeQuestion == null;
  const [bodyOpen, setBodyOpen] = useState(false);
  const [bodyClipped, setBodyClipped] = useState(false);
  const bodyRef = useRef<HTMLParagraphElement | null>(null);
  const ruleOpen = ruleFor != null && !settled;
  useLayoutEffect(() => {
    const node = bodyRef.current;
    if (!clampsBody || bodyOpen || node == null) {
      setBodyClipped(false);
      return;
    }
    setBodyClipped(
      node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1,
    );
  }, [body, clampsBody, bodyOpen, ruleOpen]);
  useEffect(() => setBodyOpen(false), [ruleOpen, body]);
  const because = activeQuestion?.because ?? card.because;
  const target = activeCall?.target ?? card.target;
  const options = (activeCall?.options ?? activeQuestion?.options ?? card.options).filter(
    (option) => !(callNeedsValue && option.optionId === 'approve'),
  );
  const otherLabel = activeQuestion?.otherLabel ?? card.otherLabel;
  const offersReply = activeCall != null ? activeCall.reply : card.reply;
  /* One sticky foot at a time: the reply holds the foot only when nothing else answers the card,
     so it never covers the options or an open editor's actions on a short screen. */
  const replyIsOnlyAction = editing == null && ruleFor == null && options.length === 0;
  const editArgs = editing != null ? parseArgs(editing) : null;

  const canResolve = !busy && !settled && onResolve != null;

  const resolve = useCallback(
    (resolution: CardResolution) => {
      if (!canResolve || onResolve == null) {
        return;
      }
      /* What was typed or decided is cleared only once the answer landed; a typed value never
       * outlives its send, whatever came back. */
      const settle = (ok: boolean) => {
        setValue('');
        if (!ok) {
          setCallDecisions((previous) => withoutValues(previous));
          return;
        }
        setCallDecisions({});
        setEditing(null);
        setRuleFor(null);
        if (resolution.kind === 'reply') {
          setText('');
        }
      };
      void Promise.resolve(onResolve(resolution)).then(
        (result) => settle(!failed(result)),
        () => settle(false),
      );
    },
    [canResolve, onResolve],
  );

  /** A batch call's decision; a plain pick moves on to the next call. */
  const decideCall = (decision: CardCallDecision | null) => {
    if (activeCall == null) {
      return;
    }
    setCallDecisions((previous) => {
      const next = { ...previous };
      if (decision == null) {
        delete next[activeCall.id];
      } else {
        next[activeCall.id] = decision;
      }
      return next;
    });
  };

  const sendChoice = (option: CardChoice) => {
    if (option.disabled || !canResolve) {
      return;
    }
    if (option.kind === 'decision' && option.optionId === 'edit') {
      setRuleFor(null);
      setEditing(activeCall?.args ?? calls[0]?.args ?? '{}');
      return;
    }
    if (optionOpensField(option)) {
      setEditing(null);
      setRuleFor({ number: option.number, rule: option.rule ?? '', text: option.rule ?? '' });
      return;
    }
    if (activeCall != null) {
      const id = option.optionId;
      if (id === 'approve' || id === 'approve_always' || id === 'reject') {
        decideCall({ decision: id });
        setEditing(null);
        if (callIndex < calls.length - 1) {
          setCallStep(callIndex + 1);
        }
      }
      return;
    }
    resolve({ kind: 'choice', number: option.number });
  };

  const sendEdit = () => {
    if (editArgs == null || !canResolve) {
      return;
    }
    if (activeCall != null) {
      decideCall({ decision: 'edit', args: editArgs });
      setEditing(null);
      if (callIndex < calls.length - 1) {
        setCallStep(callIndex + 1);
      }
      return;
    }
    resolve({ kind: 'edit', args: editArgs });
  };

  const sendRule = () => {
    if (ruleFor == null || !canResolve) {
      return;
    }
    const pattern = ruleFor.text.trim();
    if (pattern === '') {
      return;
    }
    resolve({
      kind: 'choice',
      number: ruleFor.number,
      ...(pattern !== ruleFor.rule ? { pattern } : {}),
    });
  };

  const callsReady = steppedCalls && calls.every((call) => callDecisions[call.id] != null);
  const submitCalls = () => {
    if (!callsReady || !canResolve) {
      return;
    }
    resolve({ kind: 'decisions', decisions: callDecisions });
  };

  const sendReply = () => {
    const trimmed = text.trim();
    if (!trimmed || !canResolve) {
      return;
    }
    if (activeCall != null) {
      decideCall({ decision: 'respond', text: trimmed });
      setText('');
      if (callIndex < calls.length - 1) {
        setCallStep(callIndex + 1);
      }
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
          aria-label={localize(masked ? 'com_ui_card_value_label' : 'com_ui_card_answer_label')}
          placeholder={localize(
            masked ? 'com_ui_card_password_placeholder' : 'com_ui_card_reply_placeholder',
          )}
          /* `new-password`, not `off`: a password manager honours the first and offers to save
           * with the second. Nothing typed here is a password worth keeping. */
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={value}
          disabled={busy || settled}
          onChange={(event) => {
            setValue(event.target.value);
            if (activeCall != null) {
              decideCall(
                event.target.value !== '' ? { decision: 'value', value: event.target.value } : null,
              );
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              if (activeCall != null) {
                if (value !== '' && callIndex < calls.length - 1) {
                  setCallStep(callIndex + 1);
                }
                return;
              }
              if (!busy && !settled && value !== '') {
                resolve({ kind: 'value', value });
              }
            }
          }}
          className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0"
        />
        {masked && (
          <button
            type="button"
            data-testid="card-value-toggle"
            aria-label={localize(revealed ? 'com_ui_card_value_hide' : 'com_ui_card_value_show')}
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
      <div className={cn('flex items-center gap-2', activeCall != null && 'hidden')}>
        <button
          type="button"
          data-testid="card-value-send"
          disabled={busy || settled || value === ''}
          onClick={() => resolve({ kind: 'value', value })}
          className={cn(
            'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover min-h-10 rounded-lg px-3 py-1 text-sm font-medium md:[@media(pointer:fine)]:min-h-0',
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
            'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0',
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
      {/* The actions wrap under the title where the row leaves the title less than 6rem. */}
      <div className="flex flex-wrap items-center gap-2">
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
            'text-text-primary min-w-24 flex-1 text-sm font-semibold',
            isAsk && 'break-words whitespace-pre-wrap',
            !isAsk &&
              (card.variant === 'board' || (marker != null && marker.length > 0)
                ? 'line-clamp-2 break-words'
                : 'truncate'),
          )}
        >
          {isAsk ? body || title : title}
        </h3>
        {headerActions}
      </div>
      {/* What a long card holds scrolls under its title row; the side padding keeps a control's
          focus ring inside the scroll box. */}
      <div data-testid="card-dock-body" className="-mx-1 min-h-0 overflow-y-auto px-1">
        {activeCall != null && (
          <p
            data-testid="card-call-position"
            className="text-text-secondary mt-1 text-xs font-medium"
          >
            {localize('com_ui_card_call_position', {
              current: callIndex + 1,
              total: calls.length,
            })}
          </p>
        )}
        {questionCount > 1 && activeQuestion != null && (
          <p
            data-testid="card-question-position"
            className="text-text-secondary mt-1 text-xs font-medium"
          >
            {localize('com_ui_letibot_card_position', {
              current: activeIndex + 1,
              total: questionCount,
            })}
          </p>
        )}
        {!isAsk && body.length > 0 && (
          <>
            <p
              ref={bodyRef}
              data-testid="card-body"
              className={cn(
                'text-text-primary mt-1.5 text-sm wrap-anywhere whitespace-pre-wrap',
                /* A command waiting for a password or a permission reads as a command, not prose. */
                (isValue || card.kind === 'permission') && 'font-mono text-xs',
                clampsBody && !bodyOpen && (ruleOpen ? 'truncate whitespace-pre' : 'line-clamp-3'),
              )}
            >
              {body}
            </p>
            {clampsBody && (bodyClipped || bodyOpen) && (
              <button
                type="button"
                data-testid="card-body-toggle"
                aria-expanded={bodyOpen}
                onClick={() => setBodyOpen((open) => !open)}
                className="text-text-secondary hover:text-text-primary min-h-10 text-xs underline-offset-2 hover:underline md:[@media(pointer:fine)]:min-h-0"
              >
                {localize(bodyOpen ? 'com_ui_show_less' : 'com_ui_show_more')}
              </button>
            )}
          </>
        )}
        {!isAsk && because.length > 0 && (
          <p data-testid="card-because" className="text-text-secondary mt-1 text-xs italic">
            {because}
          </p>
        )}
        {activeQuestion == null && target.length > 0 && (
          <p
            data-testid="card-target"
            className="text-text-secondary mt-1 font-mono text-xs wrap-anywhere"
          >
            {target}
          </p>
        )}
        {activeCall == null && activeQuestion == null && card.advice != null && (
          <AdviceBlock advice={card.advice} />
        )}
        {isValue && valueInput}
        {(!isValue || activeCall != null) &&
          activeQuestion == null &&
          !ruleOpen &&
          options.length > 0 && (
            <div data-testid="card-options" className="mt-2 flex flex-wrap gap-2">
              {options.map((option, position) => (
                <button
                  key={option.number}
                  type="button"
                  data-testid={`card-choice-${option.number}`}
                  aria-pressed={
                    activeCall != null
                      ? decisionOptionId(callDecisions[activeCall.id]) === option.optionId
                      : undefined
                  }
                  disabled={busy || settled || option.disabled}
                  onClick={() => sendChoice(option)}
                  className={cn(optionButton, disabledInkClasses)}
                >
                  <span className="flex min-w-0 items-baseline gap-1">
                    <span className="shrink-0 tabular-nums">{position + 1}.</span>{' '}
                    <span className="min-w-0 wrap-anywhere">{choiceLabelOf(option, localize)}</span>
                  </span>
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
        {editing != null && !settled && (
          <div data-testid="card-edit" className="mt-2 flex flex-col gap-2">
            <textarea
              data-testid="card-edit-input"
              aria-label={localize('com_ui_card_edit_arguments')}
              aria-invalid={editArgs == null}
              aria-describedby={editArgs == null ? invalidJsonId : undefined}
              value={editing}
              rows={Math.min(Math.max(editing.split('\n').length, 3), 12)}
              spellCheck={false}
              disabled={busy}
              onChange={(event) => setEditing(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  event.stopPropagation();
                  sendEdit();
                }
              }}
              className={cn(
                fieldInput,
                'w-full resize-y font-mono text-xs',
                editArgs == null && 'border-border-destructive',
              )}
            />
            {editArgs == null && (
              <p
                id={invalidJsonId}
                data-testid="card-edit-invalid"
                className="text-text-destructive text-xs"
              >
                {localize('com_ui_invalid_json')}
              </p>
            )}
            <div className={cn(stickyActions, 'flex flex-wrap items-center gap-2')}>
              <button
                type="button"
                data-testid="card-edit-send"
                disabled={busy || editArgs == null}
                onClick={sendEdit}
                className={cn(primaryButton, disabledInkClasses)}
              >
                {localize('com_ui_card_run_edited')}
              </button>
              <button
                type="button"
                data-testid="card-edit-cancel"
                disabled={busy}
                onClick={() => setEditing(null)}
                className={cn(fieldButton, disabledInkClasses)}
              >
                {localize('com_ui_cancel')}
              </button>
            </div>
          </div>
        )}
        {ruleFor != null && !settled && (
          <div data-testid="card-rule" className="mt-2 flex flex-col gap-2">
            <label className="text-text-secondary flex flex-col gap-1 text-xs">
              {localize('com_ui_card_rule_label')}
              {/* Wraps instead of clipping a long rule. Enter still sends, so it stays one line of
                  text. At rest it reads at the command's size; the 16px touch floor against iOS
                  focus zoom applies only while focused. */}
              <textarea
                rows={2}
                data-testid="card-rule-input"
                value={ruleFor.text}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                disabled={busy}
                onChange={(event) => setRuleFor({ ...ruleFor, text: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    event.stopPropagation();
                    sendRule();
                  }
                }}
                className={cn(
                  fieldInput,
                  '[field-sizing:content] max-h-32 resize-none font-mono text-xs wrap-anywhere not-focus:text-xs!',
                )}
              />
            </label>
            <div className={cn(stickyActions, 'flex flex-wrap items-center gap-2')}>
              <button
                type="button"
                data-testid="card-rule-send"
                disabled={busy || ruleFor.text.trim() === ''}
                onClick={sendRule}
                className={cn(primaryButton, disabledInkClasses)}
              >
                {localize('com_ui_card_allow_rule')}
              </button>
              <button
                type="button"
                data-testid="card-rule-cancel"
                disabled={busy}
                onClick={() => setRuleFor(null)}
                className={cn(fieldButton, disabledInkClasses)}
              >
                {localize('com_ui_cancel')}
              </button>
            </div>
          </div>
        )}
        {card.optionsNote.length > 0 && (
          <p data-testid="card-options-note" className="text-text-secondary mt-1 text-xs italic">
            {card.optionsNote}
          </p>
        )}
        {!isValue && !settled && (activeQuestion != null || offersReply) && (
          <div className={cn(replyIsOnlyAction && stickyActions, 'mt-2 flex items-center gap-2')}>
            <input
              type="text"
              data-testid="card-reply-input"
              aria-label={localize('com_ui_card_answer_label')}
              placeholder={
                otherLabel ??
                (card.variant === 'tool_approval'
                  ? localize('com_ui_tool_response_placeholder')
                  : localize('com_ui_card_reply_placeholder'))
              }
              value={activeQuestion != null ? (drafts[activeQuestion.id] ?? '') : text}
              disabled={busy}
              onChange={(event) =>
                activeQuestion != null
                  ? setQuestionText(activeQuestion, event.target.value)
                  : setText(event.target.value)
              }
              onKeyDown={onReplyKeyDown}
              className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0"
            />
            {activeQuestion == null && (
              <button
                type="button"
                data-testid="card-reply-send"
                disabled={busy || text.trim() === ''}
                onClick={sendReply}
                className={cn(
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0',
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
                'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0',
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
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0',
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
                  'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-tertiary min-h-10 rounded-lg border px-2.5 py-1 text-sm md:[@media(pointer:fine)]:min-h-0',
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
                  'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover min-h-10 rounded-lg px-3 py-1 text-sm font-medium md:[@media(pointer:fine)]:min-h-0',
                  disabledInkClasses,
                )}
              >
                {localize(questionCount > 1 ? 'com_ui_submit' : 'com_ui_letibot_reply')}
              </button>
            )}
          </div>
        )}
        {activeCall != null && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {callIndex > 0 && (
              <button
                type="button"
                data-testid="card-call-back"
                disabled={busy}
                onClick={() => {
                  setEditing(null);
                  setCallStep(callIndex - 1);
                }}
                className={cn(fieldButton, disabledInkClasses)}
              >
                {localize('com_ui_back')}
              </button>
            )}
            {callIndex < calls.length - 1 ? (
              <button
                type="button"
                data-testid="card-call-next"
                disabled={busy || callDecisions[activeCall.id] == null}
                onClick={() => {
                  setEditing(null);
                  setCallStep(callIndex + 1);
                }}
                className={cn(fieldButton, disabledInkClasses)}
              >
                {localize('com_ui_next')}
              </button>
            ) : (
              <button
                type="button"
                data-testid="card-call-submit"
                disabled={busy || !callsReady}
                onClick={submitCalls}
                className={cn(primaryButton, disabledInkClasses)}
              >
                {localize('com_ui_submit')}
              </button>
            )}
          </div>
        )}
        {error.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <p
              role="alert"
              data-testid="card-error"
              className="text-status-error min-w-0 flex-1 text-xs"
            >
              {error}
            </p>
            {expired && onRefresh != null && (
              <button
                type="button"
                data-testid="card-refresh"
                disabled={refreshing}
                onClick={onRefresh}
                className={cn(fieldButton, 'shrink-0', disabledInkClasses)}
              >
                {localize('com_ui_refresh')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default CardView;
