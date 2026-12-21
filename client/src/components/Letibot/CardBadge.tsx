import { useAtomValue } from 'jotai';
import { letibotOpenCardsAtom } from './state';

/** The sidebar row's open-card count of one letibot conversation; nothing on any other row. */
export default function LetibotCardBadge({ conversationId }: { conversationId?: string | null }) {
  const { conversations } = useAtomValue(letibotOpenCardsAtom);
  const conversation = conversations.find((row) => row.conversationId === conversationId);
  if (!conversation || conversation.count <= 0) {
    return null;
  }
  const label = `${conversation.count} open card${conversation.count === 1 ? '' : 's'}`;
  return (
    <span
      data-testid="letibot-card-badge"
      data-count={conversation.count}
      aria-label={label}
      title={label}
      className="bg-surface-tertiary text-text-primary me-1 inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-xs font-semibold"
    >
      {conversation.count}
    </span>
  );
}
