import { Skeleton } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { todoStatusLabel } from '~/components/Letibot/Board';
import type { LetibotSeat } from '~/data-provider/Letibot/seats';
import { capabilityChip, capabilitySentence } from '~/data-provider/Letibot/capability';
import SeatCapability from '../SeatCapability';

/** Stands in for the rows on their way: the shape of a row, without its words. */
export function SeatListSkeleton() {
  return (
    <li aria-hidden="true" className="flex items-center gap-2 px-2 py-2">
      <div className="flex-1">
        <Skeleton className="h-3.5 w-2/3 rounded" />
        <Skeleton className="mt-1 h-3 w-1/3 rounded" />
      </div>
    </li>
  );
}

/** The live dot and its word: a seat the coordinator holds a connection to, or one it does not. */
function LiveState({ live }: { live: boolean }) {
  const localize = useLocalize();
  return (
    <span
      data-testid="letibot-seat-live"
      data-live={live}
      className="text-text-secondary inline-flex shrink-0 items-center gap-1 text-xs"
    >
      <span
        aria-hidden="true"
        className={
          live
            ? 'bg-status-success inline-block size-2 rounded-full'
            : 'bg-border-heavy inline-block size-2 rounded-full'
        }
      />
      {localize(live ? 'com_ui_letibot_boards_live' : 'com_ui_letibot_boards_offline')}
    </span>
  );
}

function SeatRow({ seat, onOpen }: { seat: LetibotSeat; onOpen: (seatId: string) => void }) {
  const localize = useLocalize();
  const rows = seat.open_rows;
  const chip = capabilityChip(seat, Date.now());
  const says = chip?.tone === 'warn' ? capabilitySentence(seat) : '';
  return (
    <li
      data-testid="letibot-seat-row"
      data-seat={seat.id}
      data-live={seat.live}
      data-kind={seat.kind}
      data-can-act={seat.can_act == null ? undefined : String(seat.can_act)}
    >
      <button
        type="button"
        onClick={() => onOpen(seat.id)}
        className="hover:bg-surface-hover focus-visible:ring-text-primary flex w-full flex-col gap-0.5 rounded-lg px-2 py-2 text-left outline-hidden focus-visible:ring-2"
      >
        <span className="flex w-full items-center gap-2">
          <span className="text-text-primary min-w-0 flex-1 truncate text-sm font-medium">
            {seat.name || seat.id}
          </span>
          <LiveState live={seat.live} />
        </span>
        {chip != null && (
          <span className="flex w-full min-w-0 items-center gap-1.5">
            <SeatCapability seat={seat} />
            {says !== '' && (
              <span
                data-testid="letibot-seat-says"
                className="text-status-warning min-w-0 truncate text-xs"
                title={says}
              >
                {says}
              </span>
            )}
          </span>
        )}
        {seat.who !== '' && seat.who !== seat.name && (
          <span
            data-testid="letibot-seat-who"
            className="text-text-secondary block w-full truncate text-xs"
          >
            {seat.who}
          </span>
        )}
        {rows == null ? (
          <span data-testid="letibot-seat-elsewhere" className="text-text-secondary block text-xs">
            {localize('com_ui_letibot_boards_board_elsewhere', { box: seat.box })}
          </span>
        ) : (
          <>
            <span
              data-testid="letibot-seat-row-count"
              className="text-text-secondary block text-xs tabular-nums"
            >
              {localize('com_ui_letibot_boards_rows', { count: rows.length })}
            </span>
            {rows.slice(0, 2).map((row, index) => (
              <span
                key={`${row.content}-${index}`}
                data-testid="letibot-seat-open-row"
                data-status={row.status}
                className="text-text-primary block w-full truncate text-xs"
              >
                <span aria-hidden="true" className="text-text-secondary">
                  ·{' '}
                </span>
                {row.content}
                <span className="text-text-secondary">
                  {' '}
                  · {todoStatusLabel(localize, row.status)}
                </span>
              </span>
            ))}
          </>
        )}
      </button>
    </li>
  );
}

/** Every seat the coordinator knows across boxes, with its live state and open board rows. */
export default function SeatList({
  seats,
  onOpen,
}: {
  seats: LetibotSeat[];
  onOpen: (seatId: string) => void;
}) {
  return (
    <ul data-testid="letibot-seat-list" className="space-y-0.5 px-2 pb-2">
      {seats.map((seat) => (
        <SeatRow key={seat.id} seat={seat} onOpen={onOpen} />
      ))}
    </ul>
  );
}
