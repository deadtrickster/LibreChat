import { memo, useMemo } from 'react';
import { MessageFiles } from '@librechat/chat/components';
import type { TMessage } from 'librechat-data-provider';
import { MessageContext, useMessageContext } from '~/Providers/MessageContext';
import '~/Providers/MessagePartsHostContext';

/** A message's files sit beside its body, outside the body's message context: give them one. */
const Files = ({ message }: { message?: TMessage }) => {
  const outer = useMessageContext();
  const value = useMemo(
    () => ({
      ...outer,
      isExpanded: outer.isExpanded ?? false,
      messageId: outer.messageId ?? message?.messageId ?? '',
      conversationId: outer.conversationId ?? message?.conversationId,
    }),
    [outer, message?.messageId, message?.conversationId],
  );
  return (
    <MessageContext.Provider value={value}>
      <MessageFiles files={message?.files} />
    </MessageContext.Provider>
  );
};

export default memo(Files);
