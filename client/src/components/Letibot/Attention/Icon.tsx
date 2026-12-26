import { BellRing } from 'lucide-react';
import { useLocalize } from '~/hooks';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import { useAttentionBadge } from './Panel';

/** The list's rail icon, with what is waiting counted on it: the badge a glance at the phone reads. */
export default function LetibotAttentionIcon({ className }: { className?: string }) {
  const localize = useLocalize();
  const endpoint = useLetibotEndpoint();
  const count = useAttentionBadge(endpoint, endpoint !== '');
  return (
    <span className="relative inline-flex">
      <BellRing className={className} aria-hidden="true" />
      {count > 0 && (
        <span
          data-testid="letibot-attention-badge"
          aria-label={localize('com_ui_letibot_attention_count', { count })}
          className="bg-surface-destructive text-3xs pointer-events-none absolute -top-1.5 -right-2 min-w-4 rounded-full px-1 text-center leading-4 font-semibold text-white tabular-nums"
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </span>
  );
}
