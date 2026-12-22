import { useCallback, useId } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAtom } from 'jotai';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { letibotRoomsKey, roomRefusal, useLetibotRoomsQuery } from '~/data-provider/Letibot/rooms';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useLetibotRoomEvents from '~/hooks/Letibot/useLetibotRoomEvents';
import RoomList, { RoomListSkeleton } from './List';
import RoomView from './Room';
import { letibotOpenRoomAtom } from './state';

/** The refusal the panel answers by name; every other one shows the room's own sentence. */
const FAILURE_LABEL: Record<string, TranslationKeys> = {
  not_owner: 'com_ui_letibot_rooms_not_owner',
  room_unreachable: 'com_ui_letibot_rooms_unreachable',
};

/**
 * The box's rooms, in the sidebar: the rooms the operator's seat reads, the lines said in one, and
 * the composer that says a line as the operator. These are the BOX's rooms — the host room, the
 * project rooms, the ones the box was invited into — not one conversation's side channel.
 *
 * The area exists only for the owner: `GET /rooms` answers `403 not_owner` for any other key, which
 * is why the sidebar link is added only once that query has answered, and why a refusal here is a
 * sentence and not an empty list. Reading moves no cursor; the live stream is the one thing that
 * marks a line seen, so it is followed while this panel is open and not after it closes.
 */
export default function LetibotRoomsPanel() {
  const localize = useLocalize();
  const headingId = useId();
  const endpoint = useLetibotEndpoint();
  const [open, setOpen] = useAtom(letibotOpenRoomAtom);
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch } = useLetibotRoomsQuery(endpoint);

  const rooms = data?.rooms ?? [];
  const unread = rooms.reduce((total, room) => total + room.unread, 0);

  const refresh = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: letibotRoomsKey(endpoint) });
    queryClient.invalidateQueries({ queryKey: ['letibotRoomMessages', endpoint] });
  }, [queryClient, endpoint]);

  useLetibotRoomEvents(endpoint, true, refresh);

  const refusal = isError ? roomRefusal(error) : null;
  const failureKey: TranslationKeys =
    (refusal != null ? FAILURE_LABEL[refusal.code] : undefined) ?? 'com_ui_letibot_rooms_failed';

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
              unread > 0 ? (
                <span
                  data-testid="letibot-rooms-unread"
                  className="bg-status-warning-subtle text-status-warning shrink-0 rounded-full px-2 py-0.5 text-xs tabular-nums"
                >
                  {unread}
                </span>
              ) : undefined
            }
          />
          <PanelContent
            isLoading={isLoading}
            isEmpty={rooms.length === 0}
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
            <RoomList rooms={rooms} onOpen={(room) => setOpen({ room, thread: null })} />
          </PanelContent>
        </>
      ) : (
        <RoomView
          key={`${open.room}/${open.thread ?? ''}`}
          endpoint={endpoint}
          open={open}
          headingId={headingId}
          onBack={() => setOpen(open.thread == null ? null : { room: open.room, thread: null })}
          onOpenThread={(root) => setOpen({ room: open.room, thread: root })}
        />
      )}
    </div>
  );
}
