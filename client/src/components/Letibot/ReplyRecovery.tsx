import { useCallback, useContext, useEffect, useState } from 'react';
import { LETIBOT_ENDPOINT, findMessageById, lostLetibotReply } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import {
  useMessagesIsSubmitting,
  useIsMessagesViewReadOnly,
  useOptionalMessagesOperations,
  useOptionalMessagesConversation,
} from '~/Providers/MessagesViewContext';
import { ErrorAction, ErrorActions } from '~/components/Messages/Content/Error/parts';
import { recoverLetibotReply } from '~/data-provider/Letibot/recover';
import { useMessageContext } from '~/Providers/MessageContext';
import { ChatContext } from '~/Providers/ChatContext';
import { useLocalize } from '~/hooks';

type Phase = 'idle' | 'loading' | 'missing' | 'running' | 'failed';

/** Replies already asked for on open in this page: a missing one is not asked again per render. */
const askedOnOpen = new Set<string>();

/** Test seam: forget which replies were asked for on open. */
export function resetReplyRecovery() {
  askedOnOpen.clear();
}

function Recovery({ message, conversationId }: { message: TMessage; conversationId: string }) {
  const localize = useLocalize();
  const isSubmitting = useMessagesIsSubmitting();
  const { getMessages, setMessages } = useOptionalMessagesOperations();
  const [phase, setPhase] = useState<Phase>('idle');
  const { messageId } = message;

  const load = useCallback(async () => {
    setPhase('loading');
    try {
      const answer = await recoverLetibotReply({ conversationId, messageId });
      if (answer.state !== 'found') {
        setPhase(answer.state);
        return;
      }
      const messages = getMessages() ?? [];
      setMessages(
        messages.map((row) => (row.messageId === messageId ? { ...row, ...answer.message } : row)),
      );
    } catch {
      setPhase('failed');
    }
  }, [conversationId, messageId, getMessages, setMessages]);

  /* On open the reply is fetched once without a tap: the stored ending is known to be stale. */
  useEffect(() => {
    if (isSubmitting || askedOnOpen.has(messageId)) {
      return;
    }
    askedOnOpen.add(messageId);
    void load();
  }, [isSubmitting, messageId, load]);

  const said: Record<Phase, string> = {
    idle: localize('com_ui_letibot_reply_lost'),
    loading: localize('com_ui_letibot_reply_loading'),
    missing: localize('com_ui_letibot_reply_missing'),
    running: localize('com_ui_letibot_reply_running'),
    failed: localize('com_ui_letibot_reply_failed'),
  };

  return (
    <div
      className="mt-2 flex flex-col gap-2"
      data-testid="letibot-reply-recovery"
      data-phase={phase}
    >
      <p className="text-text-secondary" role="status">
        {said[phase]}
      </p>
      <ErrorActions>
        <ErrorAction onClick={() => void load()} disabled={phase === 'loading' || isSubmitting}>
          {localize('com_ui_letibot_reply_load')}
        </ErrorAction>
      </ErrorActions>
    </div>
  );
}

/**
 * Offers the session's real reply in place of a stored ending that lost it to a stream deadline:
 * the old deadline error, or a `turn_continues` notice nothing followed. Only a live, writable
 * letibot chat can replace a message, so anywhere else this draws nothing.
 */
export default function LetibotReplyRecovery({ messageId: rowMessageId }: { messageId?: string }) {
  const chat = useContext(ChatContext);
  const readOnly = useIsMessagesViewReadOnly();
  const { conversation } = useOptionalMessagesConversation();
  const { getMessages } = useOptionalMessagesOperations();
  const { messageId: contextMessageId } = useMessageContext();

  const endpoint: string | null | undefined = conversation?.endpoint;
  if (chat == null || readOnly || endpoint !== LETIBOT_ENDPOINT) {
    return null;
  }
  const message = findMessageById(getMessages() ?? [], rowMessageId ?? contextMessageId);
  const conversationId = message?.conversationId ?? conversation?.conversationId;
  if (message == null || !conversationId || lostLetibotReply(message) == null) {
    return null;
  }
  return <Recovery message={message} conversationId={conversationId} />;
}
