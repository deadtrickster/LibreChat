import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import type { LetibotRoomMessagesResponse } from '~/data-provider/Letibot/rooms';
import type { LetibotRoomEvent } from '~/hooks/Letibot/useLetibotRoomEvents';
import type { LetibotRoomMark } from '~/data-provider/Letibot/rooms';
import type { TranslationKeys } from '~/hooks';
import {
  applyRoomMark,
  DM_PAGE,
  DM_ROOM,
  letibotRoomPinsKey,
  letibotRoomsKey,
  roomRefusal,
  useLetibotRoomMessagesQuery,
  useLetibotRoomsQuery,
  useLetibotRoomWhoQuery,
} from '~/data-provider/Letibot/rooms';
import {
  arrangeRooms,
  dmThreads,
  loadMarks,
  loadShowAll,
  marksQuery,
  roomUnread,
  saveShowAll,
  seatSections,
  unreadBadge,
} from './model';
import useLetibotRoomEvents from '~/hooks/Letibot/useLetibotRoomEvents';
import { planRoomEvents, withMark, withPushedLines } from './events';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import { PanelContent, PanelHeader } from '~/components/ui';
import RoomList, { RoomListSkeleton } from './List';
import useBackCloses from '~/hooks/useBackCloses';
import { letibotOpenRoomAtom } from './state';
import useReadMarks from './readMarks';
import { useLocalize } from '~/hooks';
import RoomView from './Room';

/** The refusal the panel answers by name; every other one shows the room's own sentence. */
const FAILURE_LABEL: Record<string, TranslationKeys> = {
  not_owner: 'com_ui_letibot_rooms_not_owner',
  room_unreachable: 'com_ui_letibot_rooms_unreachable',
};

/**
 * The box's rooms, in the sidebar: the people and agents a dm reaches, the dm conversations, the rooms by
 * their project names newest first, and the quiet ones folded away. Owner-only: `GET /rooms`
 * answers `403 not_owner` for any other key, so a refusal here is a sentence and not an empty list.
 *
 * Unread counts are the reader's: a mark per room and per dm peer, kept by the head so every device
 * of the account agrees, and moved when a line is on screen here. An older head keeps no marks, and
 * this browser's own stand in. The live stream is followed only while this panel is open, because the coordinator marks what it
 * pushes to the operator's seat as seen.
 */
export default function LetibotRoomsPanel() {
  const localize = useLocalize();
  const headingId = useId();
  const endpoint = useLetibotEndpoint();
  const [open, setOpen] = useAtom(letibotOpenRoomAtom);
  const queryClient = useQueryClient();
  /* Bumped when a view moved a mark, so the dm counts read the marks again. */
  const [marksTick, setMarksTick] = useState(0);
  const readMarks = useReadMarks(endpoint);
  const { marks, server: serverMarks, ready: marksReady, baseline } = readMarks;
  /* The head counts from the marks it keeps; only a browser's own marks ride the query. */
  const read = useCallback(
    () => (serverMarks ? '' : marksQuery(loadMarks(endpoint))),
    [serverMarks, endpoint],
  );
  /* Asked once the marks are known, so the first count is the head's and not this browser's. */
  const { data, isLoading, isError, error, refetch } = useLetibotRoomsQuery(endpoint, {
    read,
    enabled: marksReady,
  });
  /*
   * Whether this browser wants the whole roster. Folded away by default: the room's own machinery,
   * a seat nobody has heard from for a day, and a package under the seat that started it. The choice
   * is this browser's and is remembered; with it on the head is asked for `all=1` as well, so what
   * the person unhidden is the roster and not only what this browser was sent.
   */
  const [showAll, setShowAll] = useState(() => loadShowAll(endpoint));
  const who = useLetibotRoomWhoQuery(endpoint, { all: showAll });
  const dm = useLetibotRoomMessagesQuery(endpoint, DM_ROOM, { last: DM_PAGE });

  const rooms = useMemo(() => data?.rooms ?? [], [data]);
  const nowS = Math.floor(Date.now() / 1000);
  const { active, quiet, newHead } = arrangeRooms(rooms, nowS);
  const you = who.data?.you ?? '';

  useEffect(() => {
    if (endpoint !== '' && marksReady && (rooms.length > 0 || dm.data != null)) {
      baseline(rooms, dm.data?.last_seq ?? null);
    }
  }, [endpoint, marksReady, rooms, dm.data, baseline]);

  const dms = useMemo(
    () => dmThreads(dm.data?.messages ?? [], you, marks),
    // marksTick re-reads the marks a closed view just moved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dm.data, you, marks, marksTick],
  );
  const sections = who.isError ? null : seatSections(who.data?.seats ?? [], you, showAll);

  const unread =
    rooms.reduce((total, room) => total + roomUnread(room, newHead), 0) +
    dms.reduce((total, thread) => total + thread.unread, 0);

  /*
   * A pushed row names its room, so it is filed into the windows already read instead of reading
   * them again; only the list is reread, for its counts. A row with no room is an older head's.
   */
  const onRoomEvents = useCallback(
    (events?: LetibotRoomEvent[]) => {
      const plan = planRoomEvents(events);
      if (plan.refetch) {
        queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint) });
        queryClient.invalidateQueries({ queryKey: ['letibotRoomMessages', endpoint] });
        return;
      }
      const rooms = new Set([...plan.lines, ...plan.marks].map((e) => e.room));
      for (const room of rooms) {
        const lines = plan.lines.filter((l) => l.room === room);
        const marks = plan.marks.filter((m) => m.room === room);
        const cached = queryClient.getQueriesData<LetibotRoomMessagesResponse>({
          queryKey: ['letibotRoomMessages', endpoint, room],
        });
        for (const [key, data] of cached) {
          const thread = key[3];
          if (data == null || !Array.isArray(data.messages) || thread === 'pins') {
            continue;
          }
          const size = typeof key[4] === 'number' ? key[4] : 0;
          let next = withPushedLines(data, typeof thread === 'number' ? thread : null, size, lines);
          next = marks.reduce(withMark, next);
          if (next !== data) {
            queryClient.setQueryData(key, next);
          }
        }
        if (marks.length > 0) {
          queryClient.invalidateQueries({ queryKey: letibotRoomPinsKey(endpoint, room) });
        }
      }
      if (plan.lines.length > 0) {
        queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint) });
      }
    },
    [queryClient, endpoint],
  );

  const mark = useCallback(
    (event: LetibotRoomMark) => applyRoomMark(queryClient, endpoint, event),
    [queryClient, endpoint],
  );

  useLetibotRoomEvents(endpoint, true, onRoomEvents, mark);

  const closeTo = (level: number) => {
    if (open == null) {
      return;
    }
    if (level >= 1 && open.thread != null) {
      setOpen({ room: open.room, thread: null, peer: open.peer ?? null });
      return;
    }
    setOpen(null);
    setMarksTick((tick) => tick + 1);
    queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint) });
  };
  let depth = 0;
  if (open != null) {
    depth = open.thread != null ? 2 : 1;
  }
  const back = () => closeTo(depth - 1);
  /* A room and a thread are screens a person steps into, so Back steps out of them. */
  useBackCloses('letibot-room', depth, closeTo);

  const refusal = isError ? roomRefusal(error) : null;
  const failureKey: TranslationKeys =
    (refusal != null ? FAILURE_LABEL[refusal.code] : undefined) ?? 'com_ui_letibot_rooms_failed';
  const badge = unreadBadge(unread);

  return (
    <div
      role="region"
      aria-labelledby={headingId}
      data-testid="letibot-rooms-panel"
      className="letibot-ident flex h-full w-full flex-col overflow-hidden pt-2"
    >
      {open == null ? (
        <>
          <PanelHeader
            title={localize('com_ui_letibot_rooms')}
            titleId={headingId}
            action={
              badge !== '' ? (
                <span
                  data-testid="letibot-rooms-unread"
                  aria-label={localize('com_ui_letibot_rooms_unread_label', { count: unread })}
                  className="bg-status-warning-subtle text-status-warning shrink-0 rounded-full px-2 py-0.5 text-xs tabular-nums"
                >
                  {badge}
                </span>
              ) : undefined
            }
          />
          <PanelContent
            isLoading={isLoading}
            isEmpty={
              isError ||
              (rooms.length === 0 &&
                !sections?.people.length &&
                !sections?.agents.length &&
                dms.length === 0)
            }
            skeleton={
              <ul aria-hidden="true">
                {Array.from({ length: 3 }, (_, index) => (
                  <RoomListSkeleton key={index} />
                ))}
              </ul>
            }
            empty={
              <div className="space-y-2 px-3 py-2">
                <p data-testid="letibot-rooms-empty" className="text-text-secondary text-xs">
                  {isError ? localize(failureKey) : localize('com_ui_letibot_rooms_empty')}
                </p>
                {isError && refusal != null && refusal.message !== '' && (
                  <p data-testid="letibot-rooms-refusal" className="text-text-secondary text-xs">
                    {refusal.message}
                  </p>
                )}
                {isError && (
                  <button
                    type="button"
                    data-testid="letibot-rooms-retry"
                    onClick={() => void refetch()}
                    className="text-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-md px-2 text-xs font-medium underline"
                  >
                    {localize('com_ui_letibot_rooms_retry')}
                  </button>
                )}
              </div>
            }
          >
            <RoomList
              rooms={active}
              quiet={quiet}
              newHead={newHead}
              sections={sections}
              peopleLoaded={who.isSuccess}
              dms={dm.isError ? [] : dms}
              showAll={showAll}
              onToggleShowAll={() => {
                const next = !showAll;
                setShowAll(next);
                saveShowAll(endpoint, next);
              }}
              onOpen={(room) => setOpen({ room, thread: null, peer: null })}
              onOpenDm={(peer) => setOpen({ room: DM_ROOM, thread: null, peer })}
            />
          </PanelContent>
        </>
      ) : (
        <RoomView
          key={`${open.room}/${open.thread ?? ''}/${open.peer ?? ''}`}
          endpoint={endpoint}
          open={open}
          title={
            open.peer != null
              ? open.peer
              : rooms.find((room) => room.room === open.room)?.label || open.room
          }
          you={you}
          seats={who.data?.seats ?? []}
          members={
            open.peer != null
              ? null
              : (rooms.find((room) => room.room === open.room)?.members ?? null)
          }
          headingId={headingId}
          onBack={back}
          onOpenThread={(root) => setOpen({ room: open.room, thread: root, peer: null })}
        />
      )}
    </div>
  );
}
