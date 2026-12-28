import { Skeleton } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { todoStatusLabel } from '~/components/Letibot/Board';
import { Fold, SectionHeading, infraTitle } from '~/components/Letibot/Rooms/List';
import type { LetibotSeat } from '~/data-provider/Letibot/seats';
import { asRoomSeat, boardDetail, boardSections, operatorRows } from './model';
import { rowWords, sortRows } from './rows';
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
export function LiveState({ live }: { live: boolean }) {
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

/** How many open rows wait on the operator; nothing when none do. */
function ForYou({ count }: { count: number }) {
  const localize = useLocalize();
  if (count <= 0) {
    return null;
  }
  return (
    <span
      data-testid="letibot-seat-for-you"
      aria-label={localize('com_ui_letibot_boards_for_you_label', { count })}
      className="bg-status-warning-subtle text-status-warning shrink-0 rounded-full px-2 text-xs tabular-nums"
    >
      {localize('com_ui_letibot_boards_for_you', { count })}
    </span>
  );
}

function SeatRow({
  seat,
  title,
  onOpen,
}: {
  seat: LetibotSeat;
  /** A readable name for a plumbing seat whose handle is an id. */
  title?: string;
  onOpen: (seatId: string) => void;
}) {
  const localize = useLocalize();
  const rows = seat.open_rows;
  const detail = boardDetail(seat);
  /* A seat whose daemon reports no facts says nothing here, rather than "unknown". */
  const chip = seat.state === 'unknown' ? null : capabilityChip(seat, Date.now());
  const says = chip?.tone === 'warn' ? capabilitySentence(seat) : '';
  /* The newest work first: questions, rows in progress, then the newest open rows. */
  const preview = sortRows(rows ?? []).slice(0, 2);
  const doing = (rows ?? []).filter((row) => row.status === 'in_progress').length;
  return (
    <li
      data-testid="letibot-seat-row"
      data-seat={seat.id}
      data-live={seat.live}
      data-kind={seat.kind}
      data-for-you={operatorRows(seat)}
      data-can-act={seat.can_act == null ? undefined : String(seat.can_act)}
    >
      <button
        type="button"
        onClick={() => onOpen(seat.id)}
        className="hover:bg-surface-hover focus-visible:ring-text-primary flex min-h-10 w-full flex-col justify-center gap-0.5 rounded-lg px-2 py-2 text-left outline-hidden focus-visible:ring-2"
      >
        <span className="flex w-full items-center gap-2">
          <span
            className="text-text-primary min-w-0 flex-1 truncate text-sm font-medium"
            title={seat.name || seat.id}
          >
            {title ?? (seat.name || seat.id)}
          </span>
          <ForYou count={operatorRows(seat)} />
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
        {detail !== '' && detail !== says && !(chip != null && detail === seat.says) && (
          <span
            data-testid="letibot-seat-who"
            className="text-text-secondary block w-full truncate text-xs"
          >
            {detail}
          </span>
        )}
        {rows == null || rows.length === 0 ? null : (
          <>
            <span className="text-text-secondary block text-xs tabular-nums">
              <span data-testid="letibot-seat-row-count">
                {localize('com_ui_letibot_boards_rows', { count: rows.length })}
              </span>
              {doing > 0 && (
                <span data-testid="letibot-seat-row-doing">
                  {` · ${localize('com_ui_letibot_board_doing_count', { count: doing })}`}
                </span>
              )}
            </span>
            {preview.map((row, index) => (
              <span
                key={`${row.content}-${index}`}
                data-testid="letibot-seat-open-row"
                data-status={row.status}
                className="text-text-primary block w-full truncate text-xs"
              >
                <span aria-hidden="true" className="text-text-secondary">
                  ·{' '}
                </span>
                {rowWords(row.content).title}
                <span className="text-text-secondary">
                  {' '}
                  · {todoStatusLabel(localize, row.status)}
                </span>
              </span>
            ))}
            {rows.length > 2 && (
              <span
                data-testid="letibot-seat-more-rows"
                className="text-text-secondary block text-xs"
              >
                {localize('com_ui_letibot_boards_more', { count: rows.length - 2 })}
              </span>
            )}
          </>
        )}
      </button>
    </li>
  );
}

/**
 * Every seat the coordinator knows, most useful first: boards with open rows, this box's seats,
 * other boxes folded by box, and the plumbing folded under them.
 */
export default function SeatList({
  seats,
  onOpen,
}: {
  seats: LetibotSeat[];
  onOpen: (seatId: string) => void;
}) {
  const localize = useLocalize();
  const sections = boardSections(seats);
  const plumbingTitle = (seat: LetibotSeat) => infraTitle(asRoomSeat(seat), localize);
  return (
    <div data-testid="letibot-seat-list" className="px-2 pb-2">
      {sections.open.length > 0 && (
        <section data-testid="letibot-boards-open">
          <SectionHeading testId="letibot-boards-open-heading">
            {localize('com_ui_letibot_boards_open')}
          </SectionHeading>
          <ul className="space-y-0.5">
            {sections.open.map((seat) => (
              <SeatRow key={seat.id} seat={seat} onOpen={onOpen} />
            ))}
          </ul>
        </section>
      )}
      {sections.here.length + sections.elsewhere.length + sections.infra.length > 0 && (
        <section data-testid="letibot-boards-seats">
          <SectionHeading testId="letibot-boards-seats-heading">
            {localize('com_ui_letibot_boards_seats')}
          </SectionHeading>
          <ul className="space-y-0.5">
            {sections.here.map((seat) => (
              <SeatRow key={seat.id} seat={seat} onOpen={onOpen} />
            ))}
            {sections.elsewhere.map((group) => (
              <Fold
                key={group.box}
                testId="letibot-boards-box"
                label={localize('com_ui_letibot_rooms_other_box', {
                  box: group.box === '' ? localize('com_ui_letibot_rooms_unknown_box') : group.box,
                  count: group.seats.length,
                })}
              >
                {group.seats.map((seat) => (
                  <SeatRow key={seat.id} seat={seat} onOpen={onOpen} />
                ))}
              </Fold>
            ))}
            {sections.infra.length > 0 && (
              <Fold
                testId="letibot-boards-infra"
                label={localize('com_ui_letibot_rooms_infra', { count: sections.infra.length })}
              >
                {sections.infra.map((seat) => (
                  <SeatRow key={seat.id} seat={seat} title={plumbingTitle(seat)} onOpen={onOpen} />
                ))}
              </Fold>
            )}
          </ul>
        </section>
      )}
    </div>
  );
}
