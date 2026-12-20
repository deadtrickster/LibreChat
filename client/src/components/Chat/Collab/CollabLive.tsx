import { memo, useEffect, useRef } from 'react';
import { useWatch } from 'react-hook-form';
import { dataService } from 'librechat-data-provider';
import useCollabEvents from '~/hooks/Collab/useCollabEvents';
import { useLocalize } from '~/hooks';

const TYPING_REPORT_MS = 3_000;

/**
 * Live layer of a shared conversation: follows its events, reports this user's typing, and
 * shows who else is typing or about to speak. Renders nothing for an unshared conversation.
 */
function CollabLive({
  conversationId,
  shared,
}: {
  conversationId?: string | null;
  shared: boolean;
}) {
  const localize = useLocalize();
  const enabled = shared && !!conversationId && conversationId !== 'new';
  const typing = useCollabEvents(conversationId ?? undefined, enabled);
  const text = useWatch({ name: 'text' }) as string | undefined;
  const lastReportRef = useRef(0);

  useEffect(() => {
    if (!enabled || !conversationId || !text) {
      return;
    }
    const now = Date.now();
    if (now - lastReportRef.current < TYPING_REPORT_MS) {
      return;
    }
    lastReportRef.current = now;
    dataService.sendConversationTyping(conversationId).catch(() => undefined);
  }, [conversationId, enabled, text]);

  if (!enabled || typing.length === 0) {
    return null;
  }
  const names = typing.map((actor) => actor.name || localize('com_ui_collab_someone'));
  return (
    <div
      className="text-text-secondary px-4 pb-1 text-xs"
      role="status"
      aria-live="polite"
      data-testid="collab-typing"
    >
      {localize('com_ui_collab_typing', { 0: names.join(', ') })}
    </div>
  );
}

export default memo(CollabLive);
