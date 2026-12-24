import { cn } from '@librechat/client';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { capabilityChip, capabilitySentence } from '~/data-provider/Letibot/capability';
import type { CapabilityChip, LetibotSeatCapability } from '~/data-provider/Letibot/capability';

const WORD_KEY: Record<CapabilityChip['word'], TranslationKeys> = {
  working: 'com_ui_letibot_seat_working',
  idle: 'com_ui_letibot_seat_idle',
  rate_limited: 'com_ui_letibot_seat_rate_limited',
  provider_out: 'com_ui_letibot_seat_provider_out',
  at_wall: 'com_ui_letibot_seat_at_wall',
  waiting: 'com_ui_letibot_seat_waiting',
  stopped: 'com_ui_letibot_seat_stopped',
  unknown: 'com_ui_letibot_seat_unknown',
};

const TONE: Record<CapabilityChip['tone'], string> = {
  warn: 'bg-status-warning-subtle text-status-warning',
  busy: 'bg-surface-tertiary text-text-primary',
  quiet: 'bg-surface-tertiary text-text-secondary',
};

/** The chip's words: the state, with the time left on a limit or what a wait is on. */
export function useCapabilityWords(chip: CapabilityChip): string {
  const localize = useLocalize();
  const word = localize(WORD_KEY[chip.word]);
  if (chip.minutesLeft != null) {
    return localize('com_ui_letibot_seat_left', { word, minutes: chip.minutesLeft });
  }
  if (chip.on != null) {
    return localize('com_ui_letibot_seat_waiting_on', { on: chip.on });
  }
  return word;
}

/**
 * Whether the seat can act: a short chip for the roster rows, the coordinator's sentence as its
 * title. A seat the head derived nothing for draws no chip and keeps its presence alone.
 */
export default function SeatCapability({
  seat,
  now = Date.now(),
  className,
}: {
  seat: LetibotSeatCapability;
  now?: number;
  className?: string;
}) {
  const chip = capabilityChip(seat, now);
  if (chip == null) {
    return null;
  }
  return <Chip chip={chip} title={capabilitySentence(seat)} className={className} />;
}

function Chip({
  chip,
  title,
  className,
}: {
  chip: CapabilityChip;
  title: string;
  className?: string;
}) {
  const words = useCapabilityWords(chip);
  return (
    <span
      data-testid="letibot-seat-capability"
      data-word={chip.word}
      data-tone={chip.tone}
      title={title || words}
      className={cn(
        'inline-block max-w-[12rem] shrink-0 truncate rounded-full px-2 py-0.5 text-xs whitespace-nowrap',
        TONE[chip.tone],
        className,
      )}
    >
      {words}
    </span>
  );
}
