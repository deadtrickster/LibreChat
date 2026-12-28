import { useState } from 'react';
import type { ReactNode } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import { ArrowLeft, GitBranch, Plus, X } from 'lucide-react';
import { Skeleton } from '@librechat/client';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import { seatRefusal } from '~/data-provider/Letibot/seats';
import { useLetibotProjectQuery } from '~/data-provider/Letibot/projects';
import type {
  LetibotPackageStarted,
  LetibotProject,
  LetibotProjectRoom,
} from '~/data-provider/Letibot/projects';
import type { LetibotSeat as WhoSeat } from '~/data-provider/Letibot/rooms';
import { SessionRow } from '../Sessions';
import BoardRow from '../Boards/BoardRow';
import type { BoardLinks } from '../Boards/BoardRow';

/* The project page draws a board's rows read-only for links: a chip there leads nowhere. */
const NO_LINKS: BoardLinks = { open: () => undefined, reachable: () => false };
import { useOpenBoard } from '../Rooms/Marks';
import { letibotOpenRoomAtom } from '../Rooms/state';
import { roomName, roomUnread, unreadBadge } from '../Rooms/model';
import { claudeSeats, projectSessions, seatBoardId, seatPresence } from './model';
import NewSession from './NewSession';
import NewPackage from './NewPackage';
import { letibotStartedPackagesAtom } from './state';

const OPEN_FORM =
  'text-text-primary hover:bg-surface-hover border-border-medium focus-visible:ring-text-primary inline-flex min-h-10 min-w-0 flex-1 basis-40 items-center justify-center gap-1 rounded-lg border px-3 text-sm font-medium outline-hidden focus-visible:ring-2';

const ROW =
  'hover:bg-surface-hover focus-visible:ring-text-primary flex min-h-10 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-hidden focus-visible:ring-2';

function Section({
  title,
  testId,
  empty,
  children,
}: {
  title: string;
  testId: string;
  /** Shown instead of the rows when there are none; null hides the section. */
  empty: string | null;
  children: ReactNode[];
}) {
  if (children.length === 0 && empty === null) {
    return null;
  }
  return (
    <section data-testid={testId} className="px-1 pb-3">
      <h3 className="text-text-secondary px-2 pb-1 text-xs font-medium">{title}</h3>
      {children.length === 0 ? (
        <p className="text-text-secondary px-2 text-xs">{empty}</p>
      ) : (
        <ul className="space-y-0.5">{children}</ul>
      )}
    </section>
  );
}

/** A Claude Code seat: presence only. Opening it is the seat's board and DM thread. */
function SeatRow({ seat }: { seat: WhoSeat }) {
  const openBoard = useOpenBoard();
  const presence = seatPresence(seat);
  return (
    <li data-testid="letibot-project-seat" data-seat={seatBoardId(seat)} data-live={seat.connected}>
      <button type="button" onClick={() => openBoard(seatBoardId(seat))} className={ROW}>
        <span
          aria-hidden="true"
          className={cn(
            'size-2 shrink-0 rounded-full',
            seat.connected ? 'bg-status-success' : 'bg-border-light',
          )}
        />
        <span className="text-text-primary min-w-0 flex-1 truncate text-sm" title={presence}>
          {presence}
        </span>
      </button>
    </li>
  );
}

/** One box's room of the project: head-api sends the room and its box; counts when it has them. */
function RoomRow({ room, project }: { room: LetibotProjectRoom; project: string }) {
  const localize = useLocalize();
  const setRoom = useSetAtom(letibotOpenRoomAtom);
  const setActive = useSetAtom(activePanelAtom);
  const unread = roomUnread(room, room.last_ts !== undefined);
  const open = () => {
    setRoom({ room: room.room, thread: null, peer: null });
    setActive('letibot-rooms');
  };
  const name = room.label?.trim() ? roomName(room) : project;
  const detail = [
    room.box ?? '',
    room.members > 0 ? localize('com_ui_letibot_rooms_members', { count: room.members }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li data-testid="letibot-project-room" data-room={room.room} data-box={room.box ?? ''}>
      <button type="button" onClick={open} className={ROW}>
        <span className="min-w-0 flex-1">
          <span className="text-text-primary block truncate text-sm font-medium" title={room.room}>
            {name}
          </span>
          {detail !== '' && (
            <span className="text-text-secondary block truncate text-xs">{detail}</span>
          )}
        </span>
        {unread > 0 && (
          <span className="bg-surface-submit shrink-0 rounded-full px-1.5 text-xs text-white tabular-nums">
            {unreadBadge(unread)}
          </span>
        )}
      </button>
    </li>
  );
}

/** The package just started: its branch and worktree, until dismissed. */
function PackageStarted({
  started,
  onDismiss,
}: {
  started: LetibotPackageStarted;
  onDismiss: () => void;
}) {
  const localize = useLocalize();
  const { package: pkg } = started;
  return (
    <div
      data-testid="letibot-project-package-started"
      data-package={pkg.package}
      role="status"
      className="border-border-light mx-2 mb-2 flex items-start gap-2 rounded-lg border p-2"
    >
      <GitBranch className="text-text-secondary mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-text-primary text-sm">
          {localize('com_ui_letibot_projects_package_started', { package: pkg.package })}
        </p>
        <p
          data-testid="letibot-project-package-branch"
          className="text-text-primary font-mono text-xs break-all"
        >
          {pkg.branch}
        </p>
        {pkg.worktree !== '' && (
          <p className="text-text-secondary text-xs break-all" title={pkg.worktree}>
            {pkg.worktree}
          </p>
        )}
      </div>
      <button
        type="button"
        data-testid="letibot-project-package-dismiss"
        onClick={onDismiss}
        aria-label={localize('com_ui_close')}
        className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary -m-1 inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md outline-hidden focus-visible:ring-2"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

function PageSkeleton() {
  return (
    <div aria-hidden="true" className="space-y-2 px-3 py-2">
      {[0, 1, 2].map((slot) => (
        <Skeleton key={slot} className="h-8 w-full rounded" />
      ))}
    </div>
  );
}

/**
 * One project on one screen: its sessions (open, wake), its Claude Code seats as presence, its
 * rooms on every box, the open rows of its boards, and a new session in its folder. Where a
 * session runs is a detail of its row; the page is the project, not a box.
 */
export default function ProjectView({
  endpoint,
  name,
  row,
  headingId,
  onBack,
}: {
  endpoint: string;
  name: string;
  /** The list's row, drawn while the page's own read is on its way. */
  row: LetibotProject | null;
  headingId: string;
  onBack: () => void;
}) {
  const localize = useLocalize();
  const [starting, setStarting] = useState<'session' | 'package' | null>(null);
  const [startedPackages, setStartedPackages] = useAtom(letibotStartedPackagesAtom);
  const started = startedPackages[name] ?? null;
  const setStarted = (next: LetibotPackageStarted | null) =>
    setStartedPackages((all) => {
      const rest = { ...all };
      delete rest[name];
      return next == null ? rest : { ...rest, [name]: next };
    });
  const { data, isLoading, isError, error, refetch } = useLetibotProjectQuery(endpoint, name);
  const project = data ?? row;
  const refusal = isError ? seatRefusal(error) : null;
  const folders = Object.entries(project?.folders ?? {});

  return (
    <>
      <PanelHeader
        page
        title={name}
        titleId={headingId}
        action={
          <button
            type="button"
            data-testid="letibot-project-back"
            onClick={onBack}
            aria-label={localize('com_ui_letibot_projects_back')}
            className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </button>
        }
      />
      <PanelContent
        isLoading={isLoading && project == null}
        isEmpty={false}
        skeleton={<PageSkeleton />}
        empty={null}
      >
        <div data-testid="letibot-project-page" data-project={name}>
          {folders.length > 0 && (
            <ul data-testid="letibot-project-folders" className="px-3 pb-2">
              {folders.map(([box, path]) => (
                <li key={box} className="text-text-secondary truncate text-xs" title={path}>
                  <span className="text-text-primary">{box}</span> {path}
                </li>
              ))}
            </ul>
          )}
          {isError && (
            <div
              data-testid="letibot-project-failed"
              role="status"
              className="text-status-error flex items-center justify-between gap-2 px-3 pb-2 text-xs"
            >
              <span className="break-words">
                {refusal?.message || localize('com_ui_letibot_projects_failed')}
              </span>
              <button
                type="button"
                onClick={() => void refetch()}
                className="text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md px-2 underline"
              >
                {localize('com_ui_letibot_sessions_retry')}
              </button>
            </div>
          )}
          {started != null && (
            <PackageStarted started={started} onDismiss={() => setStarted(null)} />
          )}
          {project != null && folders.length > 0 && starting == null && (
            <div className="flex flex-wrap gap-2 px-2 pb-2">
              <button
                type="button"
                data-testid="letibot-project-new"
                onClick={() => setStarting('session')}
                className={OPEN_FORM}
              >
                <Plus className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{localize('com_ui_letibot_projects_new_session')}</span>
              </button>
              <button
                type="button"
                data-testid="letibot-project-new-package-open"
                onClick={() => setStarting('package')}
                className={OPEN_FORM}
              >
                <GitBranch className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{localize('com_ui_letibot_projects_new_package')}</span>
              </button>
            </div>
          )}
          {project != null && starting === 'session' && (
            <NewSession endpoint={endpoint} project={project} onDone={() => setStarting(null)} />
          )}
          {project != null && starting === 'package' && (
            <NewPackage
              endpoint={endpoint}
              project={project}
              onStarted={(next) => {
                setStarted(next);
                setStarting(null);
              }}
              onDone={() => setStarting(null)}
            />
          )}
          {data?.rooms_error != null && (
            <p
              data-testid="letibot-project-rooms-error"
              role="status"
              className="text-status-warning px-3 pb-2 text-xs break-words"
            >
              {localize('com_ui_letibot_projects_rooms_error', { why: data.rooms_error })}
            </p>
          )}
          {data != null && (
            <>
              <Section
                title={localize('com_ui_letibot_projects_sessions')}
                testId="letibot-project-sessions"
                empty={localize('com_ui_letibot_projects_no_sessions')}
              >
                {projectSessions(data.sessions_list).map((session) => (
                  <SessionRow key={session.id} endpoint={endpoint} session={session} showBox />
                ))}
              </Section>
              <Section
                title={localize('com_ui_letibot_projects_seats')}
                testId="letibot-project-seats"
                empty={null}
              >
                {claudeSeats(data.seats_list).map((seat) => (
                  <SeatRow key={seat.id || seat.name} seat={seat} />
                ))}
              </Section>
              <Section
                title={localize('com_ui_letibot_projects_rooms')}
                testId="letibot-project-rooms"
                empty={null}
              >
                {data.rooms.map((room) => (
                  <RoomRow key={`${room.box ?? ''}/${room.room}`} room={room} project={name} />
                ))}
              </Section>
              <Section
                title={localize('com_ui_letibot_projects_board')}
                testId="letibot-project-board"
                empty={localize('com_ui_letibot_boards_no_rows')}
              >
                {data.boards.map((board) => (
                  <li
                    key={board.seat}
                    data-testid="letibot-project-board-seat"
                    data-seat={board.seat}
                  >
                    <p className="text-text-secondary truncate px-2 pt-1 text-xs">
                      {board.name || board.seat}
                    </p>
                    <ul>
                      {board.rows.map((todo, index) => (
                        <BoardRow
                          key={`${todo.content}-${index}`}
                          endpoint={endpoint}
                          seatId={board.seat}
                          row={todo}
                          now={Date.now()}
                          links={NO_LINKS}
                        />
                      ))}
                    </ul>
                  </li>
                ))}
              </Section>
            </>
          )}
        </div>
      </PanelContent>
    </>
  );
}
