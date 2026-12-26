import { memo, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { defaultContext } from '@tanstack/react-query';
import type { SelectionContainer } from 'librechat-data-provider';
import { textNameOf } from './adapters/text';
import TextSelectionSurface from './TextSelectionSurface';
import { useMessageContext } from '~/Providers';
import { useLocalize } from '~/hooks';

/**
 * A reply's text part as selectable text: `{message, part}` is its container. Where no query
 * client is mounted (a part drawn outside a chat) the text is drawn as it is.
 */
function MessageTextSurface({ text, children }: { text: string; children: ReactNode }) {
  const localize = useLocalize();
  const { messageId, partIndex, conversationId, isSubmitting, isLatestMessage } =
    useMessageContext();
  /* A reply still being written moves under a span; it becomes selectable once it settles. */
  const streaming = isSubmitting === true && isLatestMessage === true;
  const hasStore = useContext(defaultContext) != null;
  const container = useMemo<SelectionContainer>(
    () => ({ message: messageId ?? '', part: partIndex ?? 0 }),
    [messageId, partIndex],
  );
  if (!hasStore) {
    return <>{children}</>;
  }
  /* The same element with or without an id yet: a wrapper that appears later remounts the reply,
   * and a remounted diagram takes the next block number and no longer matches its fence. */
  return (
    <TextSelectionSurface
      /* The message column lays its parts out at their own width: the surface keeps to it. */
      className="max-w-full min-w-0"
      conversationId={conversationId}
      container={container}
      source={text}
      name={textNameOf(text, localize('com_ui_selection_reply'))}
      enabled={!streaming && !!messageId}
    >
      {children}
    </TextSelectionSurface>
  );
}

export default memo(MessageTextSurface);
