import { Skeleton } from '@librechat/client';
import { useLocalize } from '~/hooks';
import type { LetibotRoom } from '~/data-provider/Letibot/rooms';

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

function RoomRow({ room, onOpen }: { room: LetibotRoom; onOpen: (room: string) => void }) {
  const localize = useLocalize();
  return (
    <li data-testid="letibot-room-row" data-room={room.room} data-unread={room.unread}>
      <button
        type="button"
        onClick={() => onOpen(room.room)}
        className="hover:bg-surface-hover focus-visible:ring-text-primary flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left outline-hidden focus-visible:ring-2"
      >
        <span className="min-w-0 flex-1">
          <span className="text-text-primary block truncate text-sm font-medium">{room.room}</span>
          <span
            data-testid="letibot-room-members"
            className="text-text-secondary block truncate text-xs"
          >
            {localize('com_ui_letibot_rooms_members', { count: room.members })}
          </span>
        </span>
        {room.unread > 0 && (
          <span
            data-testid="letibot-room-unread"
            className="bg-status-warning-subtle text-status-warning shrink-0 rounded-full px-2 text-xs tabular-nums"
          >
            {room.unread}
          </span>
        )}
      </button>
    </li>
  );
}

/** Every room the operator's seat may read, with what has arrived in each since it last looked. */
export default function RoomList({
  rooms,
  onOpen,
}: {
  rooms: LetibotRoom[];
  onOpen: (room: string) => void;
}) {
  return (
    <ul data-testid="letibot-room-list" className="space-y-0.5 px-2 pb-2">
      {rooms.map((room) => (
        <RoomRow key={room.room} room={room} onOpen={onOpen} />
      ))}
    </ul>
  );
}
