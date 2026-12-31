import { useCallback, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { Skeleton } from '@librechat/client';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { useDocumentTitle, useLocalize } from '~/hooks';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useLetibotSeatEvents from '~/hooks/Letibot/useLetibotSeatEvents';
import {
  letibotSeatTodosKey,
  letibotSeatsKey,
  seatRefusal,
  useLetibotSeatsQuery,
} from '~/data-provider/Letibot/seats';
import type { LetibotSeat } from '~/data-provider/Letibot/seats';
import { cn } from '~/utils';
import BoardRow from './BoardRow';
import SeatBoard, {
  BoardElsewhere,
  BoardFilters,
  countWords,
  useBoardLinks,
  useMinuteClock,
} from './SeatBoard';
import { boardHere, boardsSeatBox } from './model';
import { boardCounts, visibleRows } from './rows';
import type { BoardCounts, BoardFilter } from './rows';

/** The overview reads open rows only, so it has no Done view. */
const OVERVIEW_FILTERS: readonly BoardFilter[] = ['for_you', 'doing', 'open', 'mine', 'quiet'];

/** How many rows one seat shows on the overview before its own page takes over. */
export const OVERVIEW_ROWS = 6;

/** The same seat by id or by printed handle, which is how a `todo` wait names another board. */
export function findSeat(seats: LetibotSeat[], seat: string): LetibotSeat | null {
  return seats.find((s) => s.id === seat || s.name === seat) ?? null;
}

function LiveDot({ live }: { live: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-block size-2 shrink-0 rounded-full',
        live ? 'bg-status-success' : 'bg-border-heavy',
      )}
    />
  );
}

function SeatHeading({ seat, counts }: { seat: LetibotSeat; counts?: BoardCounts }) {
  const localize = useLocalize();
  const box = boardsSeatBox(seat);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <LiveDot live={seat.live} />
      <span
        className="text-text-primary min-w-0 truncate text-sm font-semibold"
        title={seat.name || seat.id}
      >
        {seat.name || seat.id}
      </span>
      {box !== '' && (
        <span className="bg-surface-tertiary text-text-secondary rounded px-1.5 text-xs">
          {box}
        </span>
      )}
      {counts != null && (
        <span className="text-text-secondary text-xs tabular-nums">
          {countWords(localize, counts)}
        </span>
      )}
    </span>
  );
}

/** One seat on the overview: its heading, its first rows in the chosen view, and its own page. */
function SeatGroup({
  endpoint,
  seat,
  filter,
  now,
  onOpen,
}: {
  endpoint: string;
  seat: LetibotSeat;
  filter: BoardFilter;
  now: number;
  onOpen: (seat: string) => void;
}) {
  const localize = useLocalize();
  const rows = seat.open_rows ?? [];
  const counts = boardCounts(rows, now);
  const shown = visibleRows(rows, filter, '', now);
  const links = useBoardLinks(endpoint, onOpen, () => onOpen(seat.id), true);
  return (
    <section
      data-testid="letibot-boards-page-seat"
      data-seat={seat.id}
      className="bg-surface-primary border-border-light rounded-xl border p-3 shadow-sm"
    >
      <div className="mb-1 flex min-w-0 items-center justify-between gap-2">
        <SeatHeading seat={seat} counts={counts} />
        <button
          type="button"
          data-testid="letibot-boards-page-open-seat"
          onClick={() => onOpen(seat.id)}
          className="text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 shrink-0 items-center rounded-lg px-2 text-xs font-medium underline outline-hidden focus-visible:ring-2 md:min-h-7"
        >
          {localize('com_ui_letibot_board_open_board')}
        </button>
      </div>
      <ul className="min-w-0">
        {shown.slice(0, OVERVIEW_ROWS).map((row, index) => (
          <BoardRow
            key={`${row.content}-${index}`}
            endpoint={endpoint}
            seatId={seat.id}
            row={row}
            now={now}
            links={links}
          />
        ))}
      </ul>
      {shown.length > OVERVIEW_ROWS && (
        <button
          type="button"
          data-testid="letibot-boards-page-more"
          onClick={() => onOpen(seat.id)}
          className="text-text-secondary hover:text-text-primary mt-1 inline-flex min-h-10 items-center text-xs underline md:min-h-7"
        >
          {localize('com_ui_letibot_board_show_more', { count: shown.length - OVERVIEW_ROWS })}
        </button>
      )}
    </section>
  );
}

/**
 * Boards across the main pane. With `?seat=` one seat's whole board; without, every board this
 * box keeps, one view across all of them, so "what waits on me anywhere" is one screen.
 */
export default function BoardsPage() {
  const localize = useLocalize();
  useDocumentTitle(`${localize('com_ui_letibot_boards')} | letichat`);
  const isSmallScreen = useDrawerViewport();
  const endpoint = useLetibotEndpoint();
  const [params, setParams] = useSearchParams();
  const seatParam = params.get('seat');
  const queryClient = useQueryClient();
  const seatsQuery = useLetibotSeatsQuery(endpoint);
  const seats = useMemo(() => seatsQuery.data?.seats ?? [], [seatsQuery.data]);
  const now = useMinuteClock();
  const [chosen, setChosen] = useState<BoardFilter | null>(null);

  const onEvent = useCallback(
    (event: { type: 'message' } | { type: 'board'; seat: string }) => {
      queryClient.invalidateQueries({ queryKey: letibotSeatsKey(endpoint) });
      if (event.type === 'board') {
        queryClient.invalidateQueries({ queryKey: letibotSeatTodosKey(endpoint, event.seat) });
      }
    },
    [queryClient, endpoint],
  );
  const live = useLetibotSeatEvents(endpoint, true, onEvent);

  const openSeat = (seat: string) => {
    const found = findSeat(seats, seat);
    setParams({ seat: found?.id ?? seat });
  };

  const local = seats.filter((seat) => boardHere(seat) && seat.subagent !== true);
  const allRows = local.flatMap((seat) => seat.open_rows ?? []);
  const counts = boardCounts(allRows, now);
  const filter: BoardFilter = chosen ?? (counts.for_you > 0 ? 'for_you' : 'open');
  const groups = local
    .map((seat) => ({ seat, n: visibleRows(seat.open_rows ?? [], filter, '', now).length }))
    .filter((group) => group.n > 0)
    .sort((a, b) => b.n - a.n);
  const selected = seatParam != null ? findSeat(seats, seatParam) : null;
  const refusal = seatsQuery.isError ? seatRefusal(seatsQuery.error) : null;

  return (
    <div
      data-testid="letibot-boards-page"
      data-live={live}
      className="letibot-ident bg-surface-primary-alt text-text-primary flex h-full w-full min-w-0 flex-col"
    >
      <header className="z-20 flex min-h-14 w-full shrink-0 items-center gap-2 px-3 py-2 md:px-6">
        {isSmallScreen && <OpenSidebar />}
        {seatParam != null && (
          <button
            type="button"
            data-testid="letibot-boards-page-back"
            onClick={() => setParams({})}
            aria-label={localize('com_ui_letibot_board_all_boards')}
            title={localize('com_ui_letibot_board_all_boards')}
            className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex size-10 shrink-0 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </button>
        )}
        <h1 className="min-w-0 truncate text-base font-semibold">
          {selected != null ? selected.name || selected.id : localize('com_ui_letibot_boards')}
        </h1>
        <span
          data-testid="letibot-boards-page-live"
          className="text-text-secondary ms-auto inline-flex shrink-0 items-center gap-1 text-xs"
        >
          <LiveDot live={live} />
          {localize(live ? 'com_ui_letibot_boards_live' : 'com_ui_letibot_board_not_live')}
        </span>
      </header>
      {/* The pane scrolls only when a tab's rows pass the fold; without a stable gutter the
          centred card moves by half the scrollbar band when a tab changes the height. */}
      <div className="scrollbar-gutter-stable min-h-0 flex-1 overflow-y-auto px-3 pb-8 md:px-6">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
          {seatsQuery.isLoading && <Skeleton className="h-24 w-full rounded-xl" />}
          {refusal != null && (
            <p
              role="status"
              data-testid="letibot-boards-page-failed"
              className="text-status-error text-sm"
            >
              {refusal.message || localize('com_ui_letibot_boards_failed')}
            </p>
          )}
          {seatParam != null && (
            <section
              data-testid="letibot-boards-page-board"
              className="bg-surface-primary border-border-light rounded-xl border p-3 shadow-sm"
            >
              {selected != null && (
                <div className="mb-2">
                  <SeatHeading seat={selected} />
                </div>
              )}
              {selected != null && !boardHere(selected) ? (
                <BoardElsewhere box={boardsSeatBox(selected)} />
              ) : (
                <SeatBoard
                  endpoint={endpoint}
                  seatId={selected?.id ?? seatParam}
                  box={selected != null ? boardsSeatBox(selected) : ''}
                  onOpenSeat={openSeat}
                />
              )}
            </section>
          )}
          {seatParam == null && seatsQuery.isSuccess && (
            <>
              <BoardFilters
                counts={{ ...counts, done: 0 }}
                doneKnown={false}
                value={filter}
                onChange={setChosen}
                filters={OVERVIEW_FILTERS}
              />
              {groups.length === 0 && (
                <p data-testid="letibot-boards-page-empty" className="text-text-secondary text-sm">
                  {localize('com_ui_letibot_board_page_empty')}
                </p>
              )}
              {groups.map(({ seat }) => (
                <SeatGroup
                  key={seat.id}
                  endpoint={endpoint}
                  seat={seat}
                  filter={filter}
                  now={now}
                  onOpen={openSeat}
                />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
