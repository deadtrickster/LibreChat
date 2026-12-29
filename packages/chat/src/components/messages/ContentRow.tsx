import { useMemo } from 'react';
import { useLocalize } from '@librechat/client';
import { ContentTypes } from 'librechat-data-provider';
import type {
  Agent,
  TMessage,
  Assistant,
  TAttachment,
  TConversation,
  SearchResultData,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { MessageIconData } from '../../react/messages/host';
import type { StreamProgress } from './Elapsed';
import { getHeaderPrefixForScreenReader, getMessageAriaLabel } from './labels';
import { ErrorSourceProvider } from '../../react/messages/error';
import { MessageIconSlot } from '../../react/messages/host';
import { AuthorContext } from '../../react/messages/author';
import { useMessagePartsHost } from '../../react/host';
import { getHeaderHoverLabel } from './HeaderLabel';
import MessageFooter from './MessageFooter';
import MessageRow from './MessageRow';

/** A message row whose body is its content parts: what the app's row hooks resolved for it. */
export type ContentRowProps = {
  message: TMessage;
  conversation: TConversation | null;
  /** The pane the row renders in. */
  index: number;
  /** The author's name, also the icon's model label. */
  label: string;
  iconData: MessageIconData;
  agent?: Agent;
  assistant?: Assistant;
  /** Whether the sender's name comes from configuration rather than the model. */
  hasConfiguredSender: boolean;
  /** Drops the avatar and name from a turn by the agent the header's model selector shows. */
  hideSelectedAuthor?: boolean;
  isLast: boolean;
  isLatestMessage: boolean;
  isSubmitting: boolean;
  edit: boolean;
  enterEdit: (cancel?: boolean) => void;
  siblingIdx?: number;
  siblingCount?: number;
  setSiblingIdx?: ((value: number) => void) | null;
  attachments?: TAttachment[];
  searchResults?: Record<string, SearchResultData>;
  /** Whether the content lays out agent columns side by side, which widens the row. */
  hasParallelContent: boolean;
  /** Whether the viewer widened the chat to the full window. */
  fullWidth: boolean;
  /** The row's hover actions, drawn at the end of the footer (the package's `HoverButtons`). */
  toolbar: ReactNode;
  /** The header restated before content that resumes after a steer; assistant rows only. */
  authorHeader?: ReactNode;
  /** Client-only parent anchor carried by one response while its server identities hydrate. */
  renderOwnerId?: string;
  /** Forwarded to the parts as the time parallel column headers show. */
  createdAt?: string | null;
  /** Replaces the content parts, for a body the app draws itself (a private prompt). */
  body?: ReactNode;
  /** A message-level outcome drawn after the content. */
  notice?: ReactNode;
  /** Notices or a folded background run: no footer, so no action row under them. */
  quiet?: boolean;
  /** Goes on from the same author's row above: the header is read, not drawn. */
  continuesAuthor?: boolean;
};

/** A letibot session's turn runs long quiet tool loops and says its own stalls in notices. */
function isRemoteSession(message: TMessage, conversation: TConversation | null): boolean {
  return ((message.endpoint ?? conversation?.endpoint ?? '') as string) === 'letibot';
}

/** One person and the session the chat talks to: every agent turn is that session's, so its
 *  header names nothing the reader does not know. Another session's turn keeps its header. */
function isOwnSessionTurn(message: TMessage, conversation: TConversation | null): boolean {
  if (conversation?.endpoint !== 'letibot' || conversation.collabOwner) {
    return false;
  }
  return message.model == null || message.model === '' || message.model === conversation.model;
}

/** How much of a streaming reply has arrived, and whether a tool call is still running. */
export function streamProgress(message: TMessage): StreamProgress {
  const parts = message.content ?? [];
  let size = (message.text ?? '').length;
  for (const part of parts) {
    if (part == null) {
      continue;
    }
    const value =
      (part as { text?: unknown; think?: unknown }).text ?? (part as { think?: unknown }).think;
    const text =
      typeof value === 'string' ? value : (value as { value?: unknown } | undefined)?.value;
    size += typeof text === 'string' ? text.length : 1;
  }
  const last = parts[parts.length - 1] as
    | { type?: string; tool_call?: { output?: unknown; progress?: number } }
    | undefined;
  const busy =
    last?.type === ContentTypes.TOOL_CALL &&
    last.tool_call?.output == null &&
    (last.tool_call?.progress ?? 0) < 1;
  return { hasContent: size > 0, size, busy };
}

/**
 * The row of a message rendered from content parts: header, parts and footer (elapsed time,
 * sibling navigation and the caller's toolbar, through `MessageFooter`). The parts render through the host's content-parts
 * slot, inside the author and error-source contexts their headers and error cards read.
 */
export default function ContentRow({
  message,
  conversation,
  index,
  label,
  iconData,
  agent,
  assistant,
  hasConfiguredSender,
  hideSelectedAuthor = false,
  isLast,
  isLatestMessage,
  isSubmitting,
  edit,
  enterEdit,
  siblingIdx,
  siblingCount,
  setSiblingIdx,
  attachments,
  searchResults,
  hasParallelContent,
  fullWidth,
  toolbar,
  authorHeader,
  renderOwnerId,
  createdAt,
  body,
  notice,
  quiet = false,
  continuesAuthor = false,
}: ContentRowProps): ReactNode {
  const localize = useLocalize();
  const host = useMessagePartsHost();
  const showThinking = host.useShowThinking();
  const autoExpandTools = host.useAutoExpandTools();
  const isCreatedByUser = message.isCreatedByUser === true;
  /** A turn by another agent keeps its author, and so does a subagent's read-only thread, whose
   *  header has no selector. */
  const authorHidden =
    (continuesAuthor && !isCreatedByUser) ||
    (!isCreatedByUser && isOwnSessionTurn(message, conversation ?? null)) ||
    (hideSelectedAuthor &&
      !isCreatedByUser &&
      agent != null &&
      agent.id === conversation?.agent_id &&
      conversation.subagentThread == null);

  const author = useMemo(
    () => ({
      icon: <MessageIconSlot iconData={iconData} assistant={assistant} agent={agent} />,
      label,
    }),
    [iconData, assistant, agent, label],
  );

  return (
    <MessageRow
      message={message}
      id={message.messageId}
      icon={author.icon}
      label={author.label}
      hoverLabel={getHeaderHoverLabel(
        hasConfiguredSender,
        agent?.model,
        assistant?.model,
        message.model,
        conversation?.model,
      )}
      authorHidden={authorHidden}
      timestamp={message.createdAt ?? message.clientTimestamp}
      ariaLabel={getMessageAriaLabel(message, localize)}
      headerPrefix={getHeaderPrefixForScreenReader(message, localize)}
      isCreatedByUser={isCreatedByUser}
      hasParallelContent={hasParallelContent}
      fullWidth={fullWidth}
      isEditing={edit}
      footer={
        quiet && !(isSubmitting && isLatestMessage) ? null : (
          <MessageFooter
            index={index}
            isSubmitting={isSubmitting}
            isLatestMessage={isLatestMessage}
            isCreatedByUser={message.isCreatedByUser}
            isUserSide={isCreatedByUser}
            siblingIdx={siblingIdx}
            siblingCount={siblingCount}
            setSiblingIdx={setSiblingIdx}
            toolbar={toolbar}
            progress={
              isSubmitting && isLatestMessage && !isRemoteSession(message, conversation)
                ? streamProgress(message)
                : undefined
            }
            status={
              isSubmitting && isLatestMessage && !isCreatedByUser && !edit
                ? host.renderStreamStatus?.({ index, content: message.content ?? [] })
                : undefined
            }
          />
        )
      }
    >
      <AuthorContext.Provider value={author}>
        <ErrorSourceProvider message={message}>
          {body ??
            host.renderContentParts({
              edit,
              isLast,
              enterEdit,
              siblingIdx,
              attachments,
              searchResults,
              isSubmitting,
              isLatestMessage,
              isCreatedByUser,
              renderOwnerId,
              createdAt,
              showThinking,
              authorHeader: isCreatedByUser || authorHidden ? undefined : authorHeader,
              setSiblingIdx,
              messageId: message.messageId,
              manualSkills: message.manualSkills,
              foldLiveActivity: !autoExpandTools,
              wakeTurn: message.metadata?.letibotWake === true,
              conversationId: conversation?.conversationId ?? null,
              content: message.content ?? [],
            })}
        </ErrorSourceProvider>
      </AuthorContext.Provider>
      {notice}
    </MessageRow>
  );
}
