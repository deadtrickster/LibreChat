import { memo, Suspense, useMemo } from 'react';
import { cn, DelayedRender } from '@librechat/client';
import { parseThinkingContent } from 'librechat-data-provider';
import {
  Thinking,
  Container,
  ErrorMessage,
  CollapsibleText,
  UnfinishedMessage,
  ContentFilterNotice,
  isContentFilteredMessage,
} from '@librechat/chat/components';
import { useMessagesHost, useMessagePartsHost } from '@librechat/chat/react';
import type { MessageBodySlotProps } from '@librechat/chat/react';
import type { TMessage } from 'librechat-data-provider';
/** Registers the key dialog and recovery actions an error draws through the host. */
import '~/components/Messages/Content/Error/register';
import AssistantMessageExtras from '~/components/Assistant/AssistantMessageExtras';
import SentSelection from '~/selection/SentSelection';
import { LetibotText } from './LetibotParts';
import MarkdownLite from './MarkdownLite';
import Markdown from './Markdown';

export { ErrorMessage, UnfinishedMessage };

const UNFINISHED_DELAY = 250;

type DisplayMessageProps = {
  text: string;
  message: TMessage;
  isCreatedByUser: boolean;
  showCursor?: boolean;
};

/**
 * A message's text, as the transcript shows it: the chat package's display, with a letibot reply
 * in its own text frame and a prompt drawn around the selection it was sent with.
 */
export function DisplayMessage({ text, message, showCursor, isCreatedByUser }: DisplayMessageProps) {
  const host = useMessagePartsHost();
  const { isSubmitting = false, isLatestMessage = false } = host.useMessage();
  const { enableUserMsgMarkdown, collapseLongUserMessages } = host.useUserTextPreferences();
  const smoothStreaming = host.useSmoothStreaming();

  /** The word fade itself shows a reply streaming, so the block cursor stands in only where the
   *  fade is off (the setting, or reduced motion). */
  const cursor = showCursor === true && isSubmitting && !(smoothStreaming && !isCreatedByUser);

  const content = useMemo(() => {
    if (!isCreatedByUser) {
      return (
        <LetibotText letibot={message?.endpoint === 'letibot'} isLast={isLatestMessage}>
          <Markdown content={text} isLatestMessage={isLatestMessage} />
        </LetibotText>
      );
    }
    return (
      <SentSelection
        text={text}
        render={(words) =>
          enableUserMsgMarkdown ? <MarkdownLite content={words} /> : <>{words}</>
        }
      />
    );
  }, [isCreatedByUser, enableUserMsgMarkdown, text, isLatestMessage, message]);

  return (
    <Container message={message}>
      <CollapsibleText enabled={isCreatedByUser && collapseLongUserMessages}>
        <div
          className={cn(
            'markdown prose message-content light w-full break-words',
            isSubmitting && 'submitting',
            cursor && text.length > 0 && 'result-streaming',
            isCreatedByUser && !enableUserMsgMarkdown && 'whitespace-pre-wrap',
            'text-text-primary',
          )}
        >
          {content}
        </div>
      </CollapsibleText>
    </Container>
  );
}

function Body({
  text,
  edit,
  error,
  unfinished,
  isSubmitting,
  isLast,
  ...props
}: MessageBodySlotProps) {
  const { message, isCreatedByUser } = props;
  const { messageId } = message;
  const { renderMessageEditor } = useMessagesHost();

  const { thinkingContent, regularContent } = useMemo(() => parseThinkingContent(text), [text]);
  /* A persona reply streaming over the live events is unfinished until it is saved. */
  const personaStreaming = unfinished === true && message.metadata?.personaId != null;

  const unfinishedMessage = useMemo(
    () =>
      !isSubmitting && unfinished && !personaStreaming ? (
        <Suspense>
          <DelayedRender delay={UNFINISHED_DELAY}>
            <UnfinishedMessage message={message} />
          </DelayedRender>
        </Suspense>
      ) : null,
    [isSubmitting, unfinished, personaStreaming, message],
  );

  if (error) {
    return <ErrorMessage message={message} text={text} />;
  }

  if (edit && renderMessageEditor != null) {
    return renderMessageEditor({ text, edit, error, unfinished, isSubmitting, isLast, ...props });
  }

  return (
    <>
      {thinkingContent.length > 0 && (
        <Thinking key={`thinking-${messageId}`}>{thinkingContent}</Thinking>
      )}
      {/* A reminder that rang is its card alone; the text stays for search and the transcript. */}
      {(message.metadata?.assistant as { reminder?: unknown } | undefined)?.reminder == null && (
        <DisplayMessage
          key={`display-${messageId}`}
          showCursor={(isLast && isSubmitting) || personaStreaming}
          text={regularContent}
          message={message}
          isCreatedByUser={isCreatedByUser}
        />
      )}
      {message.metadata?.assistant != null && <AssistantMessageExtras message={message} />}
      {unfinishedMessage}
      {!isSubmitting && !unfinished && isContentFilteredMessage(message) && (
        <Container message={message}>
          <ContentFilterNotice message={message} />
        </Container>
      )}
    </>
  );
}

/**
 * The body of a message with no content parts: the chat package's, with letibot's reply frame,
 * the selection a prompt carried, a persona's live reply and the assistant's reminder card.
 */
const MessageContent = memo(Body);
MessageContent.displayName = 'MessageContent';

export default MessageContent;
