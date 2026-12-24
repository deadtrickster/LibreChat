import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAtom } from 'jotai';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import {
  DM_PAGE,
  DM_ROOM,
  letibotRoomsKey,
  roomRefusal,
  useLetibotRoomMessagesQuery,
  useLetibotRoomsQuery,
  useLetibotRoomWhoQuery,
} from '~/data-provider/Letibot/rooms';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useLetibotRoomEvents from '~/hooks/Letibot/useLetibotRoomEvents';
import {
  arrangeRooms,
  dmThreads,
  loadMarks,
  marksQuery,
  roomUnread,
  seatGroups,
  unreadBadge,
} from './model';
import useReadMarks from './readMarks';
import RoomList, { RoomListSkeleton } from './List';
import RoomView from './Room';
import { letibotOpenRoomAtom } from './state';

/** The refusal the panel answers by name; every other one shows the room's own sentence. */
const FAILURE_LABEL: Record<string, TranslationKeys> = {
  not_owner: 'com_ui_letibot_rooms_not_owner',
  room_unreachable: 'com_ui_letibot_rooms_unreachable',
};

/**
 * The box's rooms, in the sidebar: the people a dm reaches, the dm conversations, the rooms by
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
  const who = useLetibotRoomWhoQuery(endpoint);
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
  const groups = who.isError ? null : seatGroups(who.data?.seats ?? [], you);

  const unread =
    rooms.reduce((total, room) => total + roomUnread(room, newHead), 0) +
    dms.reduce((total, thread) => total + thread.unread, 0);

  const refresh = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint) });
    queryClient.invalidateQueries({ queryKey: ['letibotRoomMessages', endpoint] });
  }, [queryClient, endpoint]);

  useLetibotRoomEvents(endpoint, true, refresh);

  const back = () => {
    if (open?.thread != null) {
      setOpen({ room: open.room, thread: null, peer: open.peer ?? null });
      return;
    }
    setOpen(null);
    setMarksTick((tick) => tick + 1);
    queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint) });
  };

  const refusal = isError ? roomRefusal(error) : null;
  const failureKey: TranslationKeys =
    (refusal != null ? FAILURE_LABEL[refusal.code] : undefined) ?? 'com_ui_letibot_rooms_failed';
  const badge = unreadBadge(unread);

  return (
    <div
      role="region"
      aria-labelledby={headingId}
      data-testid="letibot-rooms-panel"
      className="flex h-full w-full flex-col overflow-hidden pt-2"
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
            isEmpty={isError || (rooms.length === 0 && !groups?.length && dms.length === 0)}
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
              groups={groups}
              peopleLoaded={who.isSuccess}
              dms={dm.isError ? [] : dms}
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
          headingId={headingId}
          onBack={back}
          onOpenThread={(root) => setOpen({ room: open.room, thread: root, peer: null })}
        />
      )}
    </div>
  );
}
