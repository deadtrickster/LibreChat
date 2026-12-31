import { useState } from 'react';
import { cn, Skeleton } from '@librechat/client';
import { ChevronRight, MessageSquare } from 'lucide-react';
import type { ReactNode } from 'react';
import type { LetibotRoom, LetibotSeat } from '~/data-provider/Letibot/rooms';
import type { DmThread, SeatEntry, SeatSections } from './model';
import {
  digestNumber,
  gatekeeperProject,
  infraKind,
  roomKey,
  roomName,
  roomUnread,
  seatBox,
  seatDetail,
  unreadBadge,
} from './model';
import { capabilityChip, capabilitySentence } from '~/data-provider/Letibot/capability';
import SeatCapability from '../SeatCapability';
import { useLocalize } from '~/hooks';

/** Stands in for the rows on their way: the shape of a row, without its words. */
export function RoomListSkeleton() {
  return (
    <li aria-hidden="true" className="flex items-center gap-2 px-2 py-2">
      <div className="flex-1">
        <Skeleton className="h-3.5 w-2/3 rounded" />
        <Skeleton className="mt-1 h-3 w-1/3 rounded" />
      </div>
    </li>
  );
}

const ROW =
  'hover:bg-surface-hover focus-visible:ring-text-primary flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-2 text-left outline-hidden focus-visible:ring-2';

function Badge({ count, testId }: { count: number; testId: string }) {
  const localize = useLocalize();
  const text = unreadBadge(count);
  if (text === '') {
    return null;
  }
  return (
    <span
      data-testid={testId}
      aria-label={localize('com_ui_letibot_rooms_unread_label', { count })}
      className="bg-status-warning-subtle text-status-warning shrink-0 rounded-full px-2 text-xs tabular-nums"
    >
      {text}
    </span>
  );
}

export function SectionHeading({ children, testId }: { children: string; testId: string }) {
  return (
    <h3
      data-testid={testId}
      className="text-text-secondary px-2 pt-3 pb-1 text-xs font-semibold tracking-wide uppercase"
    >
      {children}
    </h3>
  );
}

function RoomRow({
  room,
  newHead,
  onOpen,
}: {
  room: LetibotRoom;
  newHead: boolean;
  onOpen: (room: string) => void;
}) {
  const localize = useLocalize();
  const unread = roomUnread(room, newHead);
  const name = roomName(room);
  /* The project key is an id nobody reads: it stays in the name's tooltip. */
  const key = name !== room.room ? roomKey(room) : '';
  const detail = [
    room.room === 'host' ? localize('com_ui_letibot_rooms_host_detail') : '',
    localize('com_ui_letibot_rooms_members', { count: room.members }),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li data-testid="letibot-room-row" data-room={room.room} data-unread={unread}>
      <button type="button" onClick={() => onOpen(room.room)} className={ROW}>
        <span className="min-w-0 flex-1">
          <span
            data-testid="letibot-room-name"
            className="text-text-primary block truncate text-sm font-medium"
            title={key !== '' ? `${room.room} · ${key}` : room.room}
          >
            {name}
          </span>
          <span
            data-testid="letibot-room-members"
            className="text-text-secondary block truncate text-xs"
          >
            {detail}
          </span>
        </span>
        <Badge count={unread} testId="letibot-room-unread" />
      </button>
    </li>
  );
}

function SeatRow({
  seat,
  title,
  onMessage,
  trailing,
  as: Tag = 'li',
}: {
  seat: LetibotSeat;
  /** A readable name for a seat whose handle is an id; the handle stays the dm address. */
  title?: string;
  /** Absent for plumbing: nobody talks to a room coordinator or a digest. */
  onMessage?: (seat: string) => void;
  /** What sits beside the row and stays clickable: the tap area covers the row, not it. */
  trailing?: ReactNode;
  /** `div` when the row lives inside the `li` of the parent it is folded under. */
  as?: 'li' | 'div';
}) {
  const localize = useLocalize();
  /* A seat that cannot act says why on its second line; one that can says what it is doing. */
  const chip = capabilityChip(seat, Date.now());
  const sentence = chip?.tone === 'warn' ? capabilitySentence(seat) : '';
  const seen = seatDetail(seat);
  /* A seat named by its session title has nothing more to say under it. */
  const detail = sentence || (seen === title ? '' : seen);
  return (
    <Tag
      data-testid="letibot-seat-row"
      data-seat={seat.name}
      data-kind={seat.kind}
      data-can-act={seat.can_act == null ? undefined : String(seat.can_act)}
      className={cn(
        'flex min-w-0 items-center gap-2 px-2 py-1',
        onMessage != null && 'hover:bg-surface-hover relative rounded-lg',
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="text-text-primary block truncate text-sm font-medium" title={seat.name}>
          {title ?? seat.name}
        </span>
        {/* The handle keeps its line; the chip leads the second one, before what it is doing. */}
        {(chip != null || detail !== '') && (
          <span className="flex min-w-0 items-center gap-1.5">
            <SeatCapability seat={seat} />
            {detail !== '' && (
              <span className="text-text-secondary min-w-0 truncate text-xs" title={detail}>
                {detail}
              </span>
            )}
          </span>
        )}
      </span>
      {trailing}
      {onMessage != null && (
        <button
          type="button"
          data-testid="letibot-seat-message"
          onClick={() => onMessage(seat.name)}
          aria-label={localize('com_ui_letibot_rooms_message_seat', { seat: seat.name })}
          /* Its tap area covers the row: a tap anywhere on the seat opens the dm. */
          className="border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-medium outline-hidden after:absolute after:inset-0 after:content-[''] focus-visible:ring-2"
        >
          <MessageSquare className="size-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{localize('com_ui_letibot_rooms_message')}</span>
        </button>
      )}
    </Tag>
  );
}

/**
 * One agent row with the packages it started folded under it: the seat's own line, a count of what
 * hangs off it, and those seats on lines of their own once the count is tapped. A seat with nothing
 * under it is an ordinary row.
 */
function SeatEntryRow({
  entry,
  onMessage,
}: {
  entry: SeatEntry;
  onMessage: (seat: string) => void;
}) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const { seat, children } = entry;
  const title = sessionSeatTitle(seat, localize);
  if (children.length === 0) {
    return <SeatRow seat={seat} title={title} onMessage={onMessage} />;
  }
  return (
    <li
      data-testid="letibot-seat-entry"
      data-seat={seat.name}
      data-children={children.length}
      data-open={open}
      className="min-w-0"
    >
      <SeatRow
        as="div"
        seat={seat}
        title={title}
        onMessage={onMessage}
        trailing={
          <button
            type="button"
            data-testid="letibot-seat-children"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            aria-label={localize('com_ui_letibot_rooms_children', { count: children.length })}
            /* Above the row's tap area, so the count opens the packages instead of a dm. */
            className="text-text-secondary hover:text-text-primary focus-visible:ring-text-primary relative z-10 inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-1.5 text-xs tabular-nums outline-hidden focus-visible:ring-2"
          >
            <ChevronRight
              className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
              aria-hidden="true"
            />
            {children.length}
          </button>
        }
      />
      {open && (
        <ul
          data-testid="letibot-seat-children-list"
          className="border-border-medium ml-3 space-y-0.5 border-l pl-1"
        >
          {children.map((child) => (
            <SeatRow
              key={child.name}
              seat={child}
              title={sessionSeatTitle(child, localize)}
              onMessage={onMessage}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/** A folded group: its heading is the button, and what it holds renders only when open. */
export function Fold({
  label,
  testId,
  defaultOpen = false,
  children,
}: {
  label: string;
  testId: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <li data-testid={testId} data-open={open}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="text-text-secondary hover:text-text-primary focus-visible:ring-text-primary flex min-h-10 w-full items-center gap-1 rounded-lg px-2 text-left text-xs font-medium outline-hidden focus-visible:ring-2"
      >
        <ChevronRight
          className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
          aria-hidden="true"
        />
        <span className="truncate">{label}</span>
      </button>
      {open && <ul className="space-y-0.5">{children}</ul>}
    </li>
  );
}

function DmRow({ thread, onOpen }: { thread: DmThread; onOpen: (peer: string) => void }) {
  return (
    <li data-testid="letibot-dm-row" data-peer={thread.peer} data-unread={thread.unread}>
      <button type="button" onClick={() => onOpen(thread.peer)} className={ROW}>
        <span className="min-w-0 flex-1">
          <span className="text-text-primary block truncate text-sm font-medium">
            {thread.peer}
          </span>
          <span className="text-text-secondary block truncate text-xs">{thread.last.text}</span>
        </span>
        <Badge count={thread.unread} testId="letibot-dm-unread" />
      </button>
    </li>
  );
}

/** A session seat whose handle is its id (`s-8c1d@box1`): it reads by its title, else as untitled. */
export function sessionSeatTitle(
  seat: LetibotSeat,
  localize: ReturnType<typeof useLocalize>,
): string | undefined {
  if (!/^s-[0-9a-f]{4,}(?:@|$)/i.test(seat.name)) {
    return undefined;
  }
  const label = seat.label.trim();
  if (label !== '') {
    return label;
  }
  return localize('com_ui_letibot_rooms_untitled_session', {
    box: seatBox(seat) || localize('com_ui_letibot_rooms_unknown_box'),
  });
}

/** A readable name for a plumbing seat, with its box: its handle is an id nobody reads. */
export function infraTitle(seat: LetibotSeat, localize: ReturnType<typeof useLocalize>): string {
  const box = seatBox(seat) || localize('com_ui_letibot_rooms_unknown_box');
  switch (infraKind(seat)) {
    case 'coordinator':
      return localize('com_ui_letibot_rooms_infra_coordinator', { box });
    case 'digest':
      return localize('com_ui_letibot_rooms_infra_digest', { number: digestNumber(seat), box });
    case 'gatekeeper':
      return localize('com_ui_letibot_rooms_infra_gatekeeper', {
        project: gatekeeperProject(seat),
        box,
      });
    default:
      return seat.name;
  }
}

/**
 * The rooms area's list: people and agents to message, the dm conversations, the rooms in use
 * newest first, and the quiet rooms folded under them. An older head sends no seats, and both go.
 */
export default function RoomList({
  rooms,
  quiet,
  newHead,
  sections,
  peopleLoaded,
  dms,
  showAll,
  onToggleShowAll,
  onOpen,
  onOpenDm,
}: {
  rooms: LetibotRoom[];
  quiet: LetibotRoom[];
  newHead: boolean;
  sections: SeatSections | null;
  peopleLoaded: boolean;
  dms: DmThread[];
  /** The whole roster, plumbing and day-silent seats included; this browser's choice, remembered. */
  showAll: boolean;
  onToggleShowAll: () => void;
  onOpen: (room: string) => void;
  onOpenDm: (peer: string) => void;
}) {
  const localize = useLocalize();
  return (
    <div data-testid="letibot-room-list" className="px-2 pb-2">
      {sections != null && sections.people.length > 0 && (
        <section data-testid="letibot-people">
          <SectionHeading testId="letibot-people-heading">
            {localize('com_ui_letibot_rooms_people')}
          </SectionHeading>
          <ul className="space-y-0.5">
            {sections.people.map((seat) => (
              <SeatRow key={seat.name} seat={seat} onMessage={onOpenDm} />
            ))}
          </ul>
        </section>
      )}
      {sections != null && (
        <section data-testid="letibot-agents">
          <SectionHeading testId="letibot-agents-heading">
            {localize('com_ui_letibot_rooms_agents')}
          </SectionHeading>
          {peopleLoaded && sections.agents.length === 0 && (
            <p className="text-text-secondary px-2 py-1 text-xs">
              {localize('com_ui_letibot_rooms_no_people')}
            </p>
          )}
          <ul className="space-y-0.5">
            {sections.agents.map((group) =>
              group.home ? (
                group.entries.map((entry) => (
                  <SeatEntryRow key={entry.seat.name} entry={entry} onMessage={onOpenDm} />
                ))
              ) : (
                <Fold
                  key={group.box}
                  testId="letibot-agents-box"
                  label={localize('com_ui_letibot_rooms_other_box', {
                    box:
                      group.box === '' ? localize('com_ui_letibot_rooms_unknown_box') : group.box,
                    count: group.entries.reduce((n, entry) => n + 1 + entry.children.length, 0),
                  })}
                >
                  {group.entries.map((entry) => (
                    <SeatEntryRow key={entry.seat.name} entry={entry} onMessage={onOpenDm} />
                  ))}
                </Fold>
              ),
            )}
            {sections.infra.length > 0 && (
              <Fold
                testId="letibot-agents-infra"
                label={localize('com_ui_letibot_rooms_infra', { count: sections.infra.length })}
              >
                {sections.infra.map((seat) => (
                  <SeatRow key={seat.name} seat={seat} title={infraTitle(seat, localize)} />
                ))}
              </Fold>
            )}
            {/*
             * The head folds its own machinery and a day-silent seat out of the list it sends, so
             * asking is the only way to see them. Offered only when the head sent the verdicts that
             * fold: an older one lists everything already, and a control that does nothing is a lie.
             */}
            {sections.foldable && (
              <li>
                <button
                  type="button"
                  data-testid="letibot-agents-show-all"
                  aria-pressed={showAll}
                  onClick={onToggleShowAll}
                  className="text-text-secondary hover:text-text-primary focus-visible:ring-text-primary flex min-h-10 w-full items-center gap-1 rounded-lg px-2 text-left text-xs font-medium outline-hidden focus-visible:ring-2"
                >
                  <ChevronRight
                    className={cn('size-3.5 shrink-0 transition-transform', showAll && 'rotate-90')}
                    aria-hidden="true"
                  />
                  <span className="truncate">
                    {localize(
                      showAll
                        ? 'com_ui_letibot_rooms_show_only_live'
                        : 'com_ui_letibot_rooms_show_all',
                    )}
                  </span>
                  {!showAll && sections.folded > 0 && (
                    <>
                      {/* Without the mark the two read as one sentence: "show hidden seats 2 …". */}
                      <span aria-hidden="true" className="text-text-secondary shrink-0">
                        ·
                      </span>
                      <span
                        data-testid="letibot-agents-folded"
                        className="text-text-secondary shrink-0 tabular-nums"
                      >
                        {localize('com_ui_letibot_rooms_folded_count', { count: sections.folded })}
                      </span>
                    </>
                  )}
                </button>
              </li>
            )}
          </ul>
        </section>
      )}
      {dms.length > 0 && (
        <section data-testid="letibot-dms">
          <SectionHeading testId="letibot-dms-heading">
            {localize('com_ui_letibot_rooms_dms')}
          </SectionHeading>
          <ul className="space-y-0.5">
            {dms.map((thread) => (
              <DmRow key={thread.peer} thread={thread} onOpen={onOpenDm} />
            ))}
          </ul>
        </section>
      )}
      <section data-testid="letibot-rooms-section">
        <SectionHeading testId="letibot-rooms-heading">
          {localize('com_ui_letibot_rooms_rooms')}
        </SectionHeading>
        <ul className="space-y-0.5">
          {rooms.map((room) => (
            <RoomRow key={room.room} room={room} newHead={newHead} onOpen={onOpen} />
          ))}
          {quiet.length > 0 && (
            <Fold
              testId="letibot-rooms-quiet"
              label={localize('com_ui_letibot_rooms_quiet', { count: quiet.length })}
              defaultOpen={rooms.length === 0}
            >
              {quiet.map((room) => (
                <RoomRow key={room.room} room={room} newHead={newHead} onOpen={onOpen} />
              ))}
            </Fold>
          )}
        </ul>
      </section>
    </div>
  );
}
