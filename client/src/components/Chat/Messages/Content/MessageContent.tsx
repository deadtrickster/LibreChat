import { memo, Suspense, useMemo } from 'react';
import { Notice } from '@librechat/chat/components';
import { Thinking } from '@librechat/chat/components';
import { Alert, DelayedRender } from '@librechat/client';
import { Constants, parseThinkingContent } from 'librechat-data-provider';
import {
  EmptyText,
  CollapsibleText,
  ToolCallLimitNotice,
  Container,
} from '@librechat/chat/components';
import type { TMessage } from 'librechat-data-provider';
import type { TMessageContentProps, TDisplayProps } from '~/common';
import AttachmentRecoveryActions from '~/components/Messages/Content/Error/recovery';
import FallbackSwitchActions from '~/components/Messages/Content/Error/fallback';
import ErrorFixActions from '~/components/Messages/Content/Error/actions';
import LetibotReplyRecovery from '~/components/Letibot/ReplyRecovery';
import { useMessagePartsHost } from '~/Providers/MessagePartsHostContext';
import useSmoothStreaming from '~/hooks/Messages/useSmoothStreaming';
import Error from '~/components/Messages/Content/Error';
import { useLocalize, useOnline } from '~/hooks';
import LetibotMessage from './LetibotMessage';
import { letibotReqIdOf } from '~/components/Letibot/legacyCard';
import MarkdownLite from './MarkdownLite';
import EditMessage from './EditMessage';
import Markdown from './Markdown';
import { cn } from '~/utils';
import SentSelection from '~/selection/SentSelection';
import AssistantMessageExtras from '~/components/Assistant/AssistantMessageExtras';

const ERROR_CONNECTION_TEXT = 'Error connecting to server, try refreshing the page.';
const DELAYED_ERROR_TIMEOUT = 5500;
const UNFINISHED_DELAY = 250;

const LoadingFallback = () => (
  <div className="mb-[0.625rem]">
    <EmptyText underHeaderIcon />
  </div>
);

/**
 * A failed turn is the darkest level of the one notice component: the same box, the same icon, the
 * same role, and below the sentence the host puts what it knows - the classified provider failure
 * and whatever can be done about it. A remote session's `turn_failed` notice and a native failure
 * are therefore the same structure, which is what the shared-UI spec asserts.
 */
export const ErrorMessage = ({
  text,
  message,
  className = '',
}: Pick<TDisplayProps, 'text' | 'className'> & { message?: TMessage }) => {
  if (text === ERROR_CONNECTION_TEXT) {
    return <ConnectionError message={message} />;
  }

  return (
    <Container message={message}>
      <Notice level="error" placement="inline" text={text} className={className}>
        <Error text={text} message={message} />
        <AttachmentRecoveryActions text={text} messageId={message?.messageId} />
        <FallbackSwitchActions text={text} />
        <ErrorFixActions text={text} messageId={message?.messageId} />
        <LetibotReplyRecovery messageId={message?.messageId} />
      </Notice>
    </Container>
  );
};

const ConnectionError = ({ message }: { message?: TMessage }) => {
  const localize = useLocalize();
  const online = useOnline();

  return (
    <Suspense fallback={<LoadingFallback />}>
      <DelayedRender delay={DELAYED_ERROR_TIMEOUT}>
        <Container message={message}>
          {/* `text-text-secondary` overrides the variant's `text-status-error`: this card sits in
              the transcript beside the error notice, and every other failure there states itself in
              the ordinary copy color. The red border and fill still mark it as an error. */}
          <Alert
            variant="error"
            icon={false}
            elevation="raised"
            className="text-text-secondary mt-2 transition-all"
          >
            {localize(online ? 'com_ui_error_connection' : 'com_ui_error_offline')}
          </Alert>
        </Container>
      </DelayedRender>
    </Suspense>
  );
};

export const DisplayMessage = ({ text, isCreatedByUser, message, showCursor }: TDisplayProps) => {
  const { useMessage, useUserTextPreferences } = useMessagePartsHost();
  const { isSubmitting = false, isLatestMessage = false } = useMessage();
  const { enableUserMsgMarkdown, collapseLongUserMessages } = useUserTextPreferences();
  const smoothStreaming = useSmoothStreaming();

  // The word fade itself indicates streaming, so the trailing block cursor
  // only shows when the fade is unavailable (setting off or reduced motion).
  const showCursorState = useMemo(
    () => showCursor === true && isSubmitting && !(smoothStreaming && !isCreatedByUser),
    [showCursor, isSubmitting, smoothStreaming, isCreatedByUser],
  );

  const content = useMemo(() => {
    if (!isCreatedByUser) {
      return (
        <LetibotMessage
          text={text}
          isLetibot={message?.endpoint === 'letibot'}
          isSubmitting={isSubmitting}
          isLatestMessage={isLatestMessage}
          reqId={letibotReqIdOf(message)}
          renderMarkdown={(segment) => (
            <Markdown content={segment} isLatestMessage={isLatestMessage} />
          )}
        />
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
  }, [isCreatedByUser, enableUserMsgMarkdown, text, isLatestMessage, isSubmitting, message]);

  return (
    <Container message={message}>
      <CollapsibleText enabled={isCreatedByUser && collapseLongUserMessages}>
        <div
          className={cn(
            'markdown prose message-content light w-full break-words',
            isSubmitting && 'submitting',
            showCursorState && text.length > 0 && 'result-streaming',
            isCreatedByUser && !enableUserMsgMarkdown && 'whitespace-pre-wrap',
            'text-text-primary',
          )}
        >
          {content}
        </div>
      </CollapsibleText>
    </Container>
  );
};

export const UnfinishedMessage = ({ message }: { message: TMessage }) => {
  const localize = useLocalize();

  /** Ran out of steps, not broken: a distinct, actionable card rather than the
   *  generic "something went wrong, try again" warning. */
  if (message.finish_reason === Constants.TOOL_CALL_LIMIT_FINISH_REASON) {
    return (
      <Container message={message}>
        <ToolCallLimitNotice message={message} />
      </Container>
    );
  }

  /**
   * Copy this app authored, not a persisted failure. It is still a notice - the run saying what
   * happened to the turn - so it wears the same box a failure wears.
   */
  return (
    <Container message={message}>
      <Notice level="error" placement="inline" text={localize('com_ui_response_incomplete')} />
    </Container>
  );
};

const MessageContent = ({
  text,
  edit,
  error,
  unfinished,
  isSubmitting,
  isLast,
  ...props
}: TMessageContentProps) => {
  const { message } = props;
  const { messageId } = message;

  const { thinkingContent, regularContent } = useMemo(() => parseThinkingContent(text), [text]);
  /* A persona reply streaming over the live events is unfinished until it is saved. */
  const personaStreaming = unfinished === true && message.metadata?.personaId != null;
  const showRegularCursor = useMemo(
    () => (isLast && isSubmitting) || personaStreaming,
    [isLast, isSubmitting, personaStreaming],
  );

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

  if (edit) {
    return <EditMessage text={text} isSubmitting={isSubmitting} {...props} />;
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
          showCursor={showRegularCursor}
          text={regularContent}
          {...props}
        />
      )}
      {message.metadata?.assistant != null && <AssistantMessageExtras message={message} />}
      {unfinishedMessage}
    </>
  );
};

const MemoizedMessageContent = memo(MessageContent);
MemoizedMessageContent.displayName = 'MessageContent';

export default MemoizedMessageContent;
