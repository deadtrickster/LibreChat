import { useState } from 'react';
import type { ReactNode } from 'react';
import {
  Check,
  ClipboardList,
  Clock,
  CornerDownRight,
  GitMerge,
  HelpCircle,
  Link,
  Loader2,
  SquareTerminal,
} from 'lucide-react';
import { disabledInkClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import {
  openQuestions,
  seatRefusal,
  useAnswerLetibotSeatTodo,
  useMoveLetibotSeatTodo,
} from '~/data-provider/Letibot/seats';
import type {
  LetibotSeatAnswer,
  LetibotSeatAnswered,
  LetibotSeatQuestion,
  LetibotSeatTodo,
} from '~/data-provider/Letibot/seats';
import { cn } from '~/utils';
import {
  ageWords,
  chipWaits,
  rowIsDone,
  rowIsMine,
  rowWaitsOnYou,
  rowWords,
  waitChip,
} from './rows';
import type { WaitChip, WaitTarget } from './rows';

/** What a chip opens; the board that draws the row decides what each target does. */
export type BoardLinks = {
  open: (target: NonNullable<WaitTarget>) => void;
  /** Whether a target leads anywhere here: a session head-api does not list is plain words. */
  reachable: (target: NonNullable<WaitTarget>) => boolean;
  /** The words a child session reads by, when head-api lists it. */
  sessionTitle?: (id: string) => string | null;
};

const CHIP_ICON: Record<string, typeof Link> = {
  child: SquareTerminal,
  row: CornerDownRight,
  todo: ClipboardList,
  queue: GitMerge,
  external: Clock,
};

const STATUS_CHIP: Record<string, { key: TranslationKeys; tone: string }> = {
  in_progress: {
    key: 'com_ui_letibot_board_chip_doing',
    tone: 'bg-status-info-subtle text-status-info',
  },
  completed: {
    key: 'com_ui_letibot_board_chip_done',
    tone: 'bg-status-success-subtle text-status-success',
  },
  postponed: {
    key: 'com_ui_letibot_board_chip_aside',
    tone: 'bg-surface-tertiary text-text-secondary',
  },
  cancelled: {
    key: 'com_ui_letibot_board_chip_struck',
    tone: 'bg-surface-tertiary text-text-secondary',
  },
};

const CHIP_BASE =
  'inline-flex max-w-full min-w-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs leading-4';

function byWho(localize: ReturnType<typeof useLocalize>, by: string): string {
  if (by === 'operator') {
    return localize('com_ui_letibot_board_by_you');
  }
  if (by === 'model' || by === '') {
    return localize('com_ui_letibot_board_by_model');
  }
  return by;
}

function refusalWords(error: unknown, fallback: string): string {
  const message = seatRefusal(error).message;
  return message !== '' ? message : fallback;
}

/** The mark before a row: a tick the operator may press on their own row, a ring on any other. */
function StatusMark({
  row,
  busy,
  onToggle,
}: {
  row: LetibotSeatTodo;
  busy: boolean;
  onToggle: (() => void) | null;
}) {
  const localize = useLocalize();
  const finished = rowIsDone(row);
  const { title } = rowWords(row.content);
  const ring = cn(
    'flex size-5 items-center justify-center rounded-full border-2 md:size-4',
    finished && 'border-transparent bg-status-success text-white',
    !finished && row.status === 'in_progress' && 'border-status-info',
    !finished && row.status === 'postponed' && 'border-dashed border-border-heavy',
    !finished &&
      row.status !== 'in_progress' &&
      row.status !== 'postponed' &&
      'border-border-xheavy',
  );
  let glyph: ReactNode = null;
  if (finished) {
    glyph = <Check className="size-3" strokeWidth={3} />;
  } else if (row.status === 'in_progress') {
    glyph = <span className="bg-status-info size-2 rounded-full md:size-1.5" />;
  }
  if (onToggle == null) {
    return (
      <span
        aria-hidden="true"
        className="inline-flex size-10 shrink-0 items-center justify-center md:size-6"
      >
        <span className={ring}>{glyph}</span>
      </span>
    );
  }
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={finished}
      aria-label={localize(
        finished ? 'com_ui_letibot_boards_reopen' : 'com_ui_letibot_boards_mark_done',
        { row: title },
      )}
      data-testid="letibot-seat-todo-check"
      disabled={busy}
      onClick={onToggle}
      className="hover:bg-surface-active-alt focus-visible:ring-text-primary inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-hidden focus-visible:ring-2 md:size-6"
    >
      {busy ? (
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
      ) : (
        <span className={ring}>{glyph}</span>
      )}
    </button>
  );
}

function Chip({ chip, links }: { chip: WaitChip; links: BoardLinks }) {
  const localize = useLocalize();
  const Icon = CHIP_ICON[chip.kind] ?? Link;
  const titled =
    chip.target?.type === 'session' ? (links.sessionTitle?.(chip.target.id) ?? null) : null;
  const label = titled ?? chip.label;
  const age = chip.ageMs != null ? ageWords(chip.ageMs) : '';
  const tooltip = `${localize('com_ui_letibot_board_waits_on')} ${chip.full}${age !== '' ? ` (${age})` : ''}`;
  const body = (
    <>
      <Icon className="size-3 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{label}</span>
      {age !== '' && <span className="text-text-tertiary shrink-0 tabular-nums">{age}</span>}
    </>
  );
  const tone = 'bg-surface-tertiary text-text-secondary';
  if (chip.target != null && links.reachable(chip.target)) {
    const target = chip.target;
    return (
      <button
        type="button"
        data-testid="letibot-board-wait"
        data-kind={chip.kind}
        title={tooltip}
        onClick={(event) => {
          event.stopPropagation();
          links.open(target);
        }}
        className="group focus-visible:ring-text-primary inline-flex min-h-10 max-w-full min-w-0 items-center rounded-full outline-hidden focus-visible:ring-2 md:min-h-0"
      >
        {/* The pill stays small; the button around it is a phone's tap target. */}
        <span
          className={cn(
            CHIP_BASE,
            tone,
            'group-hover:bg-surface-hover underline-offset-2 group-hover:underline',
          )}
        >
          {body}
        </span>
      </button>
    );
  }
  return (
    <span
      data-testid="letibot-board-wait"
      data-kind={chip.kind}
      title={tooltip}
      className={cn(CHIP_BASE, tone)}
    >
      {body}
    </span>
  );
}

/**
 * One question a row waits on, answered only here: by one of its options or by its own reply box.
 * Text typed anywhere else, the DM composer included, never reaches this route.
 */
export function SeatQuestion({
  endpoint,
  seatId,
  todo,
  question,
}: {
  endpoint: string;
  seatId: string;
  todo: LetibotSeatTodo;
  question: LetibotSeatQuestion;
}) {
  const localize = useLocalize();
  const answer = useAnswerLetibotSeatTodo(endpoint, seatId);
  const [text, setText] = useState('');
  const [settled, setSettled] = useState<LetibotSeatAnswered | null>(null);
  const busy = answer.isLoading;

  const send = (payload: LetibotSeatAnswer) => {
    if (busy) {
      return;
    }
    setSettled(null);
    answer.mutate(payload, {
      onSuccess: (result) => {
        setSettled(result);
        if ('text' in payload) {
          setText('');
        }
      },
    });
  };

  const submitText = () => {
    const words = text.trim();
    if (words === '') {
      return;
    }
    send({ content: todo.content, question: question.question, text: words });
  };

  return (
    <div
      data-testid="letibot-seat-question"
      data-question={question.question}
      className="border-status-warning/40 bg-status-warning-subtle/40 mt-1.5 flex min-w-0 flex-col gap-2 rounded-lg border p-2"
    >
      <p className="text-text-primary text-sm font-medium break-words" dir="auto">
        <HelpCircle
          className="text-status-warning me-1 inline size-4 align-[-3px]"
          aria-hidden="true"
        />
        {question.question}
      </p>
      {question.options.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {question.options.map((option, index) => (
            <button
              key={`${option}-${index}`}
              type="button"
              data-testid="letibot-seat-question-option"
              disabled={busy}
              onClick={() =>
                send({ content: todo.content, question: question.question, choice: index + 1 })
              }
              className={cn(
                'border-border-medium bg-surface-primary text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary',
                'inline-flex min-h-10 max-w-full items-center rounded-lg border px-3 text-left text-sm break-words outline-hidden focus-visible:ring-2 md:min-h-8',
                disabledInkClasses,
              )}
            >
              {option}
            </button>
          ))}
        </div>
      )}
      <form
        className="flex min-w-0 items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          submitText();
        }}
      >
        <input
          type="text"
          data-testid="letibot-seat-question-input"
          value={text}
          disabled={busy}
          onChange={(event) => setText(event.target.value)}
          placeholder={localize('com_ui_letibot_boards_answer_placeholder')}
          aria-label={localize('com_ui_letibot_boards_answer_label', {
            question: question.question,
          })}
          className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2 text-sm md:min-h-8"
        />
        <button
          type="submit"
          data-testid="letibot-seat-question-send"
          disabled={busy || text.trim() === ''}
          className={cn(
            'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover focus-visible:ring-text-primary',
            'inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-lg px-3 text-sm font-medium outline-hidden focus-visible:ring-2 md:min-h-8',
            disabledInkClasses,
          )}
        >
          {busy && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
          {localize(busy ? 'com_ui_letibot_boards_answering' : 'com_ui_letibot_boards_answer')}
        </button>
      </form>
      {answer.isError && (
        <p
          data-testid="letibot-seat-question-error"
          data-code={seatRefusal(answer.error).code}
          role="status"
          className="text-status-error text-xs break-words"
        >
          {refusalWords(answer.error, localize('com_ui_letibot_boards_answer_failed'))}
        </p>
      )}
      {settled?.already === true && (
        <p
          data-testid="letibot-seat-question-already"
          role="status"
          className="text-text-secondary text-xs break-words"
        >
          {localize('com_ui_letibot_boards_already_answered', { reply: settled.reply })}
        </p>
      )}
    </div>
  );
}

/**
 * One board row: its mark, its title, and one line of chips (state, waits, author). The detail
 * after the TUI's separator and every wait in full unfold on a tap. A question for the operator is always open,
 * with its options, because it is the reason the operator came.
 */
export default function BoardRow({
  endpoint,
  seatId,
  row,
  now,
  links,
  flash = false,
}: {
  endpoint: string;
  seatId: string;
  row: LetibotSeatTodo;
  now: number;
  links: BoardLinks;
  flash?: boolean;
}) {
  const localize = useLocalize();
  const [unfolded, setUnfolded] = useState(false);
  const move = useMoveLetibotSeatTodo(endpoint, seatId);
  const finished = rowIsDone(row);
  const mine = rowIsMine(row);
  const forYou = rowWaitsOnYou(row);
  const { title, detail } = rowWords(row.content);
  const chips = chipWaits(row)
    .filter((need) => need.kind !== 'operator')
    .map((need) => waitChip(need, now));
  const questions = finished ? [] : openQuestions(row);
  const answered = row.needs.filter((need) => need.kind === 'answered' && need.reply != null);
  const status = STATUS_CHIP[row.status];

  const moveTo = (next: string) => {
    if (!move.isLoading) {
      move.mutate({ content: row.content, status: next });
    }
  };
  const toggle = mine ? () => moveTo(finished ? 'pending' : 'completed') : null;
  let asideAct: { key: TranslationKeys; status: string } | null = null;
  if (!finished && !mine) {
    asideAct =
      row.status === 'postponed'
        ? { key: 'com_ui_letibot_board_lift', status: 'pending' }
        : { key: 'com_ui_letibot_board_set_aside', status: 'postponed' };
  }

  const hasMore =
    asideAct != null || detail !== '' || chips.some((c) => c.full.length > c.label.length);

  return (
    <li
      data-testid="letibot-seat-todo-row"
      data-status={row.status}
      data-by={row.by}
      data-mine={mine}
      data-for-you={forYou}
      data-content={row.content}
      className={cn(
        'border-border-light flex items-start gap-1.5 border-b py-1.5 ps-0.5 pe-1 last:border-b-0',
        forYou && 'border-s-status-warning border-s-2 ps-1',
        flash && 'bg-surface-active-alt transition-colors',
      )}
    >
      <StatusMark row={row} busy={move.isLoading} onToggle={toggle} />
      <div className="flex min-w-0 flex-1 flex-col gap-1 pt-0.5 md:pt-0">
        <button
          type="button"
          data-testid="letibot-board-row-title"
          aria-expanded={hasMore ? unfolded : undefined}
          disabled={!hasMore}
          onClick={() => setUnfolded((was) => !was)}
          className={cn(
            'text-text-primary focus-visible:ring-text-primary min-h-10 min-w-0 rounded text-start text-sm leading-5 break-words outline-hidden focus-visible:ring-2 disabled:cursor-text md:min-h-0',
            !unfolded && 'line-clamp-2',
            finished && 'text-text-secondary line-through',
            row.status === 'postponed' && 'text-text-secondary',
          )}
          dir="auto"
          title={unfolded ? undefined : title}
        >
          {title}
        </button>
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {status != null && (
            <span
              data-testid="letibot-seat-todo-status"
              data-status={row.status}
              className={cn(CHIP_BASE, status.tone)}
            >
              {localize(status.key)}
            </span>
          )}
          {forYou && (
            <span
              data-testid="letibot-board-for-you"
              className={cn(CHIP_BASE, 'bg-status-warning-subtle text-status-warning font-medium')}
            >
              {localize('com_ui_letibot_board_chip_you')}
            </span>
          )}
          {chips.map((chip, index) => (
            <Chip key={`${chip.kind}-${chip.full}-${index}`} chip={chip} links={links} />
          ))}
          <span
            data-testid="letibot-seat-todo-by"
            className="text-text-tertiary ms-auto shrink-0 ps-1 text-xs"
          >
            {byWho(localize, row.by)}
          </span>
        </div>
        {unfolded && (
          <div
            data-testid="letibot-board-row-detail"
            className="text-text-secondary flex min-w-0 flex-col gap-1 text-xs break-words"
            dir="auto"
          >
            {detail !== '' && <p className="text-text-primary whitespace-pre-wrap">{detail}</p>}
            {chips.map((chip, index) => (
              <p key={`full-${index}`}>
                {localize('com_ui_letibot_board_waits_on')} {chip.full}
                {chip.ageMs != null ? ` (${ageWords(chip.ageMs)})` : ''}
              </p>
            ))}
            {asideAct != null && (
              <button
                type="button"
                data-testid="letibot-board-aside"
                data-to={asideAct.status}
                disabled={move.isLoading}
                onClick={() => moveTo(asideAct.status)}
                title={localize(asideAct.key)}
                aria-label={`${localize(asideAct.key)}: ${title}`}
                className={cn(
                  'border-border-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 shrink-0 items-center self-start rounded-md border px-2 text-xs outline-hidden focus-visible:ring-2 md:min-h-7',
                  disabledInkClasses,
                )}
              >
                {localize(asideAct.key)}
              </button>
            )}
          </div>
        )}
        {answered.map((need) => (
          <p
            key={`answered-${need.content}`}
            data-testid="letibot-seat-todo-answered"
            title={need.content}
            className="text-text-secondary min-w-0 text-xs break-words"
            dir="auto"
          >
            {localize('com_ui_letibot_boards_answered', { reply: need.reply ?? '' })}
          </p>
        ))}
        {move.isError && (
          <span
            data-testid="letibot-seat-todo-move-error"
            data-code={seatRefusal(move.error).code}
            role="status"
            className="text-status-error min-w-0 text-xs break-words"
          >
            {refusalWords(move.error, localize('com_ui_letibot_boards_move_failed'))}
          </span>
        )}
        {questions.map((question) => (
          <SeatQuestion
            key={question.question}
            endpoint={endpoint}
            seatId={seatId}
            todo={row}
            question={question}
          />
        ))}
      </div>
    </li>
  );
}
