import { cn } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { avatarTone, initials, shortName } from './timeline';
import type { Presence } from './timeline';

/* The theme's chart series, spelled whole so Tailwind generates them; light and dark both. */
const TONES = [
  'bg-series-1',
  'bg-series-2',
  'bg-series-3',
  'bg-series-4',
  'bg-series-5',
  'bg-series-6',
  'bg-series-7',
  'bg-series-8',
];

const PRESENCE_DOT: Record<Presence, string> = {
  live: 'bg-status-success',
  held: 'bg-status-warning',
  asleep: 'bg-text-tertiary',
};

/**
 * A seat's initials on a colour hashed from its handle: the same seat is the same colour in every
 * room. Decorative: the name beside it is what a screen reader reads.
 */
export function RoomAvatar({
  handle,
  size = 'md',
  presence = null,
  className,
}: {
  handle: string;
  size?: 'sm' | 'md';
  presence?: Presence | null;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-testid="letibot-room-avatar"
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white select-none',
        TONES[avatarTone(handle)],
        size === 'sm' ? 'text-3xs size-6' : 'size-8 text-xs',
        className,
      )}
    >
      {initials(handle)}
      {presence != null && (
        <span
          data-testid="letibot-room-presence-dot"
          data-presence={presence}
          className={cn(
            'ring-surface-primary absolute end-0 bottom-0 size-2.5 rounded-full ring-2',
            PRESENCE_DOT[presence],
          )}
        />
      )}
    </span>
  );
}

/** The small word that tells an agent from a person. People carry none. */
export function AgentBadge() {
  const localize = useLocalize();
  return (
    <span
      data-testid="letibot-room-agent-badge"
      className="border-border-medium text-text-secondary text-3xs shrink-0 rounded border px-1 leading-4 font-medium"
    >
      {localize('com_ui_letibot_rooms_agent')}
    </span>
  );
}

/** The newest voices of a group room, overlapped. */
export function Facepile({ handles }: { handles: string[] }) {
  if (handles.length === 0) {
    return null;
  }
  return (
    <span
      data-testid="letibot-room-facepile"
      title={handles.map(shortName).join(', ')}
      className="flex shrink-0 -space-x-1.5"
    >
      {handles.map((handle) => (
        <RoomAvatar
          key={handle}
          handle={handle}
          size="sm"
          className="ring-surface-primary ring-2"
        />
      ))}
    </span>
  );
}
