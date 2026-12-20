import type { TPersona } from 'librechat-data-provider';
import { cn } from '~/utils';

const SIZES = {
  sm: 'size-5 min-w-5 text-[10px]',
  md: 'size-6 min-w-6 text-xs',
  lg: 'size-7 min-w-7 text-xs',
} as const;

export default function PersonaAvatar({
  persona,
  size = 'lg',
}: {
  persona: Pick<TPersona, 'name' | 'avatar'>;
  size?: keyof typeof SIZES;
}) {
  if (persona.avatar) {
    return (
      <img src={persona.avatar} alt="" className={cn(SIZES[size], 'rounded-full object-cover')} />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        SIZES[size],
        'bg-surface-tertiary text-text-primary flex items-center justify-center rounded-full font-semibold uppercase',
      )}
    >
      {persona.name.slice(0, 1)}
    </span>
  );
}
