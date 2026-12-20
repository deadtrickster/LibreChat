import { memo, useEffect, useRef } from 'react';
import { useWatch } from 'react-hook-form';
import type { Control } from 'react-hook-form';
import { dataService } from 'librechat-data-provider';
import { useConversationMembersQuery } from 'librechat-data-provider/react-query';
import { useSocialEnabled } from '~/data-provider/Social';
import useCollabEvents from '~/hooks/Collab/useCollabEvents';
import type { ChatFormValues } from '~/common';
import { useLocalize } from '~/hooks';

const TYPING_REPORT_MS = 3_000;

/** Follows a conversation's events, reports typing in a shared chat, shows who else is typing. */
function LiveLayer({
  conversationId,
  control,
  shared,
}: {
  conversationId: string;
  /** The composer's control: this band renders outside any react-hook-form provider. */
  control: Control<ChatFormValues>;
  shared: boolean;
}) {
  const localize = useLocalize();
  const typing = useCollabEvents(conversationId, true);
  const text = useWatch({ control, name: 'text' }) as string | undefined;
  const lastReportRef = useRef(0);

  useEffect(() => {
    if (!shared || !text) {
      return;
    }
    const now = Date.now();
    if (now - lastReportRef.current < TYPING_REPORT_MS) {
      return;
    }
    lastReportRef.current = now;
    dataService.sendConversationTyping(conversationId).catch(() => undefined);
  }, [conversationId, text, shared]);

  if (typing.length === 0) {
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

/**
 * Live layer of a shared conversation, and of a letibot chat (cards posted by the session's
 * head-api): a chat with nobody else in it still follows its own live messages.
 */
function CollabLive({
  conversationId,
  shared,
  endpoint,
  control,
}: {
  conversationId?: string | null;
  shared: boolean;
  endpoint?: string | null;
  control: Control<ChatFormValues>;
}) {
  const socialEnabled = useSocialEnabled();
  const routed = !!conversationId && conversationId !== 'new';
  /* The owner's conversation becomes shared on the first invite, before it is refetched. */
  const { data: members = [] } = useConversationMembersQuery(conversationId ?? '', {
    enabled: socialEnabled && routed,
  });
  const letibot = endpoint === 'letibot';
  if (!routed || (!letibot && (!socialEnabled || !(shared || members.length > 1)))) {
    return null;
  }
  return (
    <LiveLayer
      conversationId={conversationId as string}
      control={control}
      shared={shared || members.length > 1}
    />
  );
}

export default memo(CollabLive);
