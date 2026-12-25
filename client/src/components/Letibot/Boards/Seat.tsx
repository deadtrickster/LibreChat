import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check, Loader2 } from 'lucide-react';
import { Skeleton, disabledInkClasses } from '@librechat/client';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { todoStatusLabel } from '~/components/Letibot/Board';
import {
  openQuestions,
  otherWaits,
  seatRefusal,
  seatTodoIsDone,
  seatTodoIsMine,
  useAnswerLetibotSeatTodo,
  useLetibotSeatMessagesQuery,
  useLetibotSeatTodosQuery,
  useMoveLetibotSeatTodo,
} from '~/data-provider/Letibot/seats';
import type {
  LetibotSeatAnswer,
  LetibotSeatAnswered,
  LetibotSeatMessage,
  LetibotSeatQuestion,
  LetibotSeatTodo,
} from '~/data-provider/Letibot/seats';
import { cn } from '~/utils';
import RoomText from '~/components/Letibot/Rooms/Text';
import { KIND_LABEL, isOwnLine } from '~/components/Letibot/Rooms/model';
import SeatComposer from './Composer';

/** The room's epoch, in either unit. */
function lineDate(ts: number): Date | null {
  if (!Number.isFinite(ts) || ts <= 0) {
    return null;
  }
  return new Date(ts < 1e11 ? ts * 1000 : ts);
}

/** When the line was said: the clock time today, the date on any older one. */
function lineTime(ts: number, locale: string): string {
  const date = lineDate(ts);
  if (date === null) {
    return '';
  }
  const sameDay = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: '2-digit', minute: '2-digit' }
      : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
  ).format(date);
}

/** The box head-api's `no_board` sentence names: `... is on \`box\`; ...`. */
export function boardBoxFrom(message: string): string {
  return /is on `([^`]+)`/.exec(message)?.[1] ?? '';
}

/** Who put the row on the board, in the words a person reads. */
function byWho(localize: (key: TranslationKeys) => string, by: string): string {
  if (by === 'operator') {
    return localize('com_ui_letibot_todo_by_you');
  }
  if (by === 'model') {
    return localize('com_ui_letibot_todo_by_model');
  }
  return by;
}

/** A wait's words: the row, child, job or question it names, else its kind. */
function needWords(need: { kind: string; content: string }): string {
  return need.content !== '' ? need.content : need.kind;
}

/** A route's refusal in its own words, else ours: the operator reads what head-api said. */
function refusalWords(error: unknown, fallback: string): string {
  const message = seatRefusal(error).message;
  return message !== '' ? message : fallback;
}

/**
 * One question a row waits on, answered only here: by one of its options or by its own reply box.
 * Text typed anywhere else, the DM composer included, never reaches this route.
 */
function SeatQuestion({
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
      className="border-border-medium bg-surface-secondary mt-1 flex min-w-0 flex-col gap-1.5 rounded-lg border p-2"
    >
      <p className="text-text-primary text-sm font-medium break-words" dir="auto">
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
                'border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary',
                'inline-flex min-h-10 max-w-full items-center rounded-lg border px-2.5 text-left text-sm break-words outline-hidden focus-visible:ring-2 md:min-h-8',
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

export function TodoRow({
  endpoint,
  seatId,
  todo,
}: {
  endpoint: string;
  seatId: string;
  todo: LetibotSeatTodo;
}) {
  const localize = useLocalize();
  const move = useMoveLetibotSeatTodo(endpoint, seatId);
  const finished = seatTodoIsDone(todo);
  const mine = seatTodoIsMine(todo);
  const questions = openQuestions(todo);
  const waits = otherWaits(todo);
  const answered = todo.needs.filter((need) => need.kind === 'answered' && need.reply != null);

  const toggle = () => {
    if (!mine || move.isLoading) {
      return;
    }
    move.mutate({ content: todo.content, status: finished ? 'pending' : 'completed' });
  };

  return (
    <li
      data-testid="letibot-seat-todo-row"
      data-status={todo.status}
      data-by={todo.by}
      data-mine={mine}
      className="flex items-start gap-2 rounded-lg px-2 py-1.5"
    >
      {mine ? (
        /* The operator's own row: the same tick the session board and the TUI's `x` give. */
        <button
          type="button"
          role="checkbox"
          aria-checked={finished}
          aria-label={localize(
            finished ? 'com_ui_letibot_boards_reopen' : 'com_ui_letibot_boards_mark_done',
            { row: todo.content },
          )}
          data-testid="letibot-seat-todo-check"
          disabled={move.isLoading}
          onClick={toggle}
          className="focus-visible:ring-text-primary hover:bg-surface-active-alt -my-1 -ml-1 inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-hidden focus-visible:ring-2 md:size-6"
        >
          {move.isLoading ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <span
              aria-hidden="true"
              className={cn(
                'flex size-5 items-center justify-center rounded-full border md:size-4',
                finished
                  ? 'bg-status-success border-transparent text-white'
                  : 'border-border-xheavy',
              )}
            >
              {finished && <Check className="size-3.5" strokeWidth={3} />}
            </span>
          )}
        </button>
      ) : (
        <span
          aria-hidden="true"
          className={
            finished
              ? 'bg-status-success mt-1 inline-block size-2 shrink-0 rounded-full'
              : 'bg-status-info mt-1 inline-block size-2 shrink-0 rounded-full'
          }
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          className={
            finished
              ? 'text-text-secondary min-w-0 text-sm break-words line-through'
              : 'text-text-primary min-w-0 text-sm break-words'
          }
          dir="auto"
        >
          {todo.content}
        </span>
        <span className="text-text-tertiary flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          <span data-testid="letibot-seat-todo-status">
            {todoStatusLabel(localize, todo.status)}
          </span>
          {todo.by !== '' && (
            <span data-testid="letibot-seat-todo-by">{byWho(localize, todo.by)}</span>
          )}
          {waits.length > 0 && (
            <span data-testid="letibot-seat-todo-needs" className="text-status-warning min-w-0">
              {localize('com_ui_letibot_todo_waiting_on', {
                rows: waits.map(needWords).join(', '),
              })}
            </span>
          )}
        </span>
        {answered.map((need) => (
          <span
            key={`answered-${need.content}`}
            data-testid="letibot-seat-todo-answered"
            className="text-text-secondary min-w-0 text-xs break-words"
            title={need.content}
          >
            {localize('com_ui_letibot_boards_answered', { reply: need.reply ?? '' })}
          </span>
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
            todo={todo}
            question={question}
          />
        ))}
      </span>
    </li>
  );
}

function BoardSkeleton() {
  return (
    <ul aria-hidden="true" className="px-2">
      {Array.from({ length: 2 }, (_, index) => (
        <li key={index} className="px-2 py-2">
          <Skeleton className="h-3.5 w-3/4 rounded" />
          <Skeleton className="mt-1 h-3 w-1/2 rounded" />
        </li>
      ))}
    </ul>
  );
}

function MessageRow({ message }: { message: LetibotSeatMessage }) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const kindKey = KIND_LABEL[message.kind] ?? 'com_ui_letibot_rooms_kind_external';
  return (
    <li
      data-testid="letibot-seat-message"
      data-seq={message.seq}
      data-kind={message.kind}
      className="border-border-light border-b py-2 last:border-b-0"
    >
      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span
          data-testid="letibot-seat-author"
          className="text-text-primary min-w-0 truncate text-xs font-medium"
          title={`${message.author} · ${localize(kindKey)}`}
        >
          {isOwnLine(message.author, '') ? localize('com_ui_letibot_rooms_you') : message.author}
        </span>
        <time className="text-text-secondary shrink-0 text-xs tabular-nums">
          {lineTime(message.ts, i18n.language)}
        </time>
      </div>
      <div className="text-text-primary mt-0.5 text-sm break-words whitespace-pre-wrap">
        <RoomText text={message.text} />
      </div>
    </li>
  );
}

/**
 * One seat's board and the operator's direct-message thread with it: the rows the `todos` tool
 * shows (status, author, what each waits on) above the messages, with a composer under them.
 */
export default function SeatView({
  endpoint,
  seatId,
  title,
  box = '',
  remote = false,
  headingId,
  onBack,
}: {
  endpoint: string;
  seatId: string;
  title: string;
  /** The seat's box, for the note a board on another box gets. */
  box?: string;
  /** head-api already said this store holds no board for the seat: none is asked for. */
  remote?: boolean;
  headingId: string;
  onBack: () => void;
}) {
  const localize = useLocalize();
  const [showDone, setShowDone] = useState(false);
  const board = useLetibotSeatTodosQuery(endpoint, seatId, { enabled: !remote, all: showDone });
  const thread = useLetibotSeatMessagesQuery(endpoint, seatId);
  const rows = board.data?.rows ?? [];
  const messages = thread.data?.messages ?? [];
  const boardRefusal = board.isError ? seatRefusal(board.error) : null;
  /* Until boards cross boxes, a board elsewhere is a fact about where it lives, not a failure. */
  const elsewhere = remote || boardRefusal?.code === 'no_board';
  const elsewhereBox =
    box ||
    boardBoxFrom(boardRefusal?.message ?? '') ||
    localize('com_ui_letibot_rooms_unknown_box');
  const threadRefusal = thread.isError ? seatRefusal(thread.error) : null;

  return (
    <>
      <PanelHeader
        title={title}
        titleId={headingId}
        action={
          <button
            type="button"
            data-testid="letibot-seat-back"
            onClick={onBack}
            aria-label={localize('com_ui_letibot_boards_back')}
            className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </button>
        }
      />
      <PanelContent
        isLoading={!remote && board.isLoading}
        isEmpty={false}
        skeleton={<BoardSkeleton />}
        empty={null}
      >
        <div data-testid="letibot-seat-board" className="px-2 pb-2">
          <div className="flex items-center justify-between gap-2 px-2 pt-1 pb-1">
            <h3 className="text-text-secondary text-xs font-medium">
              {localize('com_ui_letibot_boards_board')}
            </h3>
            {!elsewhere && !board.isError && (
              <button
                type="button"
                data-testid="letibot-seat-show-done"
                aria-pressed={showDone}
                onClick={() => setShowDone((shown) => !shown)}
                className="text-text-secondary hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 items-center rounded-md px-2 text-xs underline outline-hidden focus-visible:ring-2 md:min-h-7"
              >
                {localize(
                  showDone ? 'com_ui_letibot_boards_hide_done' : 'com_ui_letibot_boards_show_done',
                )}
              </button>
            )}
          </div>
          {elsewhere && (
            <p
              data-testid="letibot-seat-board-remote"
              data-box={elsewhereBox}
              className="text-text-secondary px-2 py-1 text-xs break-words"
            >
              {localize('com_ui_letibot_boards_board_remote', { box: elsewhereBox })}
            </p>
          )}
          {board.isError && !elsewhere && (
            <div
              data-testid="letibot-seat-board-failed"
              role="status"
              className="text-status-error flex items-center justify-between gap-2 px-2 py-1 text-xs"
            >
              <span className="break-words">
                {boardRefusal?.message !== ''
                  ? boardRefusal?.message
                  : localize('com_ui_letibot_boards_board_failed')}
              </span>
              <button
                type="button"
                data-testid="letibot-seat-board-retry"
                onClick={() => void board.refetch()}
                className="text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md px-2 text-xs underline"
              >
                {localize('com_ui_letibot_boards_retry')}
              </button>
            </div>
          )}
          {!board.isError && !elsewhere && rows.length === 0 && (
            <p
              data-testid="letibot-seat-board-empty"
              className="text-text-secondary px-2 py-1 text-xs"
            >
              {localize('com_ui_letibot_boards_no_rows')}
            </p>
          )}
          <ul data-testid="letibot-seat-todos">
            {rows.map((todo, index) => (
              <TodoRow
                key={`${todo.content}-${index}`}
                endpoint={endpoint}
                seatId={seatId}
                todo={todo}
              />
            ))}
          </ul>
        </div>
        <div data-testid="letibot-seat-thread" className="px-2 pb-2">
          <h3 className="text-text-secondary px-2 pt-1 pb-1 text-xs font-medium">
            {localize('com_ui_letibot_boards_thread')}
          </h3>
          {thread.isError && (
            <div
              data-testid="letibot-seat-thread-failed"
              role="status"
              className="text-status-error flex items-center justify-between gap-2 px-2 py-1 text-xs"
            >
              <span className="break-words">
                {threadRefusal?.message !== ''
                  ? threadRefusal?.message
                  : localize('com_ui_letibot_boards_thread_failed')}
              </span>
              <button
                type="button"
                data-testid="letibot-seat-thread-retry"
                onClick={() => void thread.refetch()}
                className="text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md px-2 text-xs underline"
              >
                {localize('com_ui_letibot_boards_retry')}
              </button>
            </div>
          )}
          {!thread.isError && messages.length === 0 && (
            <p
              data-testid="letibot-seat-thread-empty"
              className="text-text-secondary px-2 py-1 text-xs"
            >
              {localize('com_ui_letibot_boards_no_messages')}
            </p>
          )}
          <ul data-testid="letibot-seat-messages" data-seat={seatId}>
            {messages.map((message) => (
              <MessageRow key={message.seq} message={message} />
            ))}
          </ul>
        </div>
        {board.isFetching && (
          <span className="sr-only" role="status">
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          </span>
        )}
      </PanelContent>
      <SeatComposer endpoint={endpoint} seatId={seatId} />
    </>
  );
}
