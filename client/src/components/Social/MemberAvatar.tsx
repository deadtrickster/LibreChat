import { memo } from 'react';
import { Bot } from 'lucide-react';
import type { TSocialMemberRole } from 'librechat-data-provider';
import { cn } from '~/utils';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('') || '?';

/** Personas get a square bot mark so they never read as a person in a row of avatars. */
function MemberAvatar({
  name,
  role,
  className,
}: {
  name: string;
  role?: TSocialMemberRole;
  className?: string;
}) {
  const persona = role === 'persona';
  return (
    <span
      aria-hidden="true"
      className={cn(
        'bg-avatar-fill text-avatar-text ring-surface-primary text-3xs flex size-6 shrink-0 items-center justify-center font-semibold ring-2',
        persona ? 'rounded-md' : 'rounded-full',
        className,
      )}
    >
      {persona ? <Bot className="size-3.5" /> : initials(name)}
    </span>
  );
}

export default memo(MemberAvatar);
