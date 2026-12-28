import { useTranslation } from 'react-i18next';
import { ArrowLeft, Maximize2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { LiveState } from './List';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import { seatRefusal, useLetibotSeatMessagesQuery } from '~/data-provider/Letibot/seats';
import type { LetibotSeatMessage } from '~/data-provider/Letibot/seats';
import RoomText from '~/components/Letibot/Rooms/Text';
import { KIND_LABEL, isOwnLine } from '~/components/Letibot/Rooms/model';
import SeatComposer from './Composer';
import SeatBoard, { BoardElsewhere, boardBoxFrom } from './SeatBoard';

export { boardBoxFrom };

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

/** The page that shows one seat's board across the main pane. */
export const boardPagePath = (seatId: string) => `/boards?seat=${encodeURIComponent(seatId)}`;

/**
 * One seat's board and the operator's direct-message thread with it: the board as the `todos`
 * tool keeps it (rows, waits, questions) above the messages, with a composer under them.
 */
export default function SeatView({
  endpoint,
  seatId,
  title,
  box = '',
  remote = false,
  headingId,
  live,
  onBack,
  onOpenSeat,
}: {
  endpoint: string;
  seatId: string;
  title: string;
  /** Whether the coordinator holds a connection to the seat; unknown leaves the dot out. */
  live?: boolean;
  /** The seat's box, for the note a board on another box gets. */
  box?: string;
  /** head-api already said this store holds no board for the seat: none is asked for. */
  remote?: boolean;
  headingId: string;
  onBack: () => void;
  onOpenSeat: (seat: string) => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const thread = useLetibotSeatMessagesQuery(endpoint, seatId);
  const messages = thread.data?.messages ?? [];
  const threadRefusal = thread.isError ? seatRefusal(thread.error) : null;
  const iconButton =
    'text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2';

  return (
    <>
      <PanelHeader
        title={title}
        titleId={headingId}
        page
        meta={live != null ? <LiveState live={live} /> : undefined}
        action={
          <span className="flex shrink-0 items-center">
            {!remote && (
              <button
                type="button"
                data-testid="letibot-seat-wide"
                onClick={() => navigate(boardPagePath(seatId))}
                aria-label={localize('com_ui_letibot_board_open_wide')}
                title={localize('com_ui_letibot_board_open_wide')}
                className={iconButton}
              >
                <Maximize2 className="size-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              data-testid="letibot-seat-back"
              onClick={onBack}
              aria-label={localize('com_ui_letibot_boards_back')}
              className={iconButton}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </button>
          </span>
        }
      />
      <PanelContent isLoading={false} isEmpty={false} skeleton={null} empty={null}>
        <div data-testid="letibot-seat-board" className="px-3 pb-3">
          {remote ? (
            <BoardElsewhere box={box || localize('com_ui_letibot_rooms_unknown_box')} />
          ) : (
            <SeatBoard endpoint={endpoint} seatId={seatId} box={box} onOpenSeat={onOpenSeat} />
          )}
        </div>
        <div data-testid="letibot-seat-thread" className="border-border-light border-t px-2 pb-2">
          <h3 className="text-text-secondary px-1 pt-2 pb-1 text-xs font-medium">
            {localize('com_ui_letibot_boards_thread')}
          </h3>
          {thread.isError && (
            <div
              data-testid="letibot-seat-thread-failed"
              role="status"
              className="text-status-error flex items-center justify-between gap-2 px-1 py-1 text-xs"
            >
              <span className="break-words">
                {threadRefusal?.message || localize('com_ui_letibot_boards_thread_failed')}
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
              className="text-text-secondary px-1 py-1 text-xs"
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
      </PanelContent>
      <SeatComposer endpoint={endpoint} seatId={seatId} />
    </>
  );
}
