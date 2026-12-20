import { memo } from 'react';
import { Users } from 'lucide-react';
import { useLocalize } from '~/hooks';
import { useSocial } from './context';

/** Marks a sidebar row whose conversation has other members. */
function SharedMarker({ conversationId }: { conversationId: string | null | undefined }) {
  const localize = useLocalize();
  const { enabled, sharedIds } = useSocial();

  if (!enabled || !conversationId || !sharedIds.has(conversationId)) {
    return null;
  }
  const label = localize('com_social_shared_chat');
  return (
    <span
      title={label}
      data-testid="convo-social-marker"
      className="text-text-secondary me-1 flex shrink-0 items-center"
    >
      <Users className="icon-sm" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export default memo(SharedMarker);
