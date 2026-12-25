import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { Skeleton } from '@librechat/client';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { todoStatusLabel } from '~/components/Letibot/Board';
import {
  seatRefusal,
  useLetibotSeatMessagesQuery,
  useLetibotSeatTodosQuery,
} from '~/data-provider/Letibot/seats';
import type { LetibotSeatMessage, LetibotSeatTodo } from '~/data-provider/Letibot/seats';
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

function TodoRow({ todo }: { todo: LetibotSeatTodo }) {
  const localize = useLocalize();
  const finished = todo.status === 'completed' || todo.status === 'cancelled';
  return (
    <li
      data-testid="letibot-seat-todo-row"
      data-status={todo.status}
      data-by={todo.by}
      className="flex items-start gap-2 rounded-lg px-2 py-1.5"
    >
      <span
        aria-hidden="true"
        className={
          finished
            ? 'bg-status-success mt-1 inline-block size-2 shrink-0 rounded-full'
            : 'bg-status-info mt-1 inline-block size-2 shrink-0 rounded-full'
        }
      />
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
          {todo.needs.length > 0 && (
            <span data-testid="letibot-seat-todo-needs" className="text-status-warning min-w-0">
              {localize('com_ui_letibot_todo_waiting_on', {
                rows: todo.needs.map(needWords).join(', '),
              })}
            </span>
          )}
        </span>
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
              <TodoRow key={`${todo.content}-${index}`} todo={todo} />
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
