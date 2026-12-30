import { Zap } from 'lucide-react';
import { cn } from '@librechat/client';
import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { ReactNode, ReactElement } from 'react';
import { OFFSCREEN_ROW_CLASSES, useOffscreenRow } from '../../react/messages/offscreen';
import { useMessagesHost } from '../../react/messages/host';
import MessageTimestamp from './MessageTimestamp';
import { getMessageRowWidthClass } from './width';
import HeaderLabel from './HeaderLabel';

/**
 * `sr-only` is absolute, and a turn that hides its author aligns its children to the inline end:
 * left at its static position, the header's nowrap run starts at the row's right edge and its
 * `<time>` is laid out past the viewport. Pinned to the inline start, every box of the turn stays
 * inside it — clipped from sight either way, but inside the screen for anything that measures it.
 */
const SR_ONLY_HEADER = 'sr-only start-0';

type MessageRowProps = {
  id?: string;
  message?: TMessage;
  label: string;
  hoverLabel?: string | null;
  /** Replaces the avatar and name row with its assistive technology text, for a turn whose author
   *  the page already shows. */
  authorHidden?: boolean;
  icon: ReactNode;
  children: ReactNode;
  footer: ReactNode;
  timestamp?: string | null;
  ariaLabel?: string;
  headerPrefix?: string;
  isCreatedByUser: boolean;
  hasParallelContent?: boolean;
  fullWidth?: boolean;
  isEditing?: boolean;
  /** Marks a host-authored turn with no author to name (background-tool
   *  wake-ups, external events): it uses the transcript side without a bubble,
   *  under this visible heading. */
  systemLabel?: string;
  /** An event row says when it happened in sight, not only for assistive technology. */
  systemTime?: boolean;
  /** A user-side turn written by someone other than the reader — a parent agent
   *  briefing its subagent, a subagent reporting back. It keeps the user's
   *  position and bubble, under the same avatar-and-name header an agent turn
   *  carries. */
  showAuthor?: boolean;
  /** Outline the user-side bubble instead of filling it: content the host
   *  delivered rather than words someone typed. */
  outlined?: boolean;
  className?: string;
};

/** `mb-0.5` keeps the name off its own first line of body text; the row is as tall as the avatar.
 *  Static per side: every agent row in a thread renders one, so it is never merged at runtime. */
const authorHeaderClasses = {
  start:
    'text-text-primary mb-0.5 flex min-h-6 w-full items-center gap-2 text-sm font-semibold select-none',
  end: 'text-text-primary mb-0.5 flex min-h-6 items-center justify-end gap-2 text-sm font-semibold select-none',
} as const;

/** The author line every visible-author turn shares, so an agent's turn and an
 *  agent-written user-side turn cannot drift apart. A render helper rather than
 *  a component, so a main chat row's tree stays exactly as deep as before. */
function renderAuthorHeader({
  icon,
  label,
  hoverLabel,
  headerPrefix,
  timestamp,
  align,
}: Pick<MessageRowProps, 'icon' | 'label' | 'hoverLabel' | 'headerPrefix' | 'timestamp'> & {
  align: 'start' | 'end';
}) {
  return (
    <h2 className={authorHeaderClasses[align]}>
      {align === 'end' && (
        <MessageTimestamp value={timestamp} className="me-auto shrink-0 font-normal" />
      )}
      <span
        aria-hidden="true"
        className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-full"
      >
        {icon}
      </span>
      <span className="sr-only">{headerPrefix}</span>
      <HeaderLabel label={label} hoverLabel={hoverLabel} />
      {align === 'start' && (
        <MessageTimestamp value={timestamp} className="ms-auto shrink-0 font-normal" />
      )}
    </h2>
  );
}

export default function MessageRow({
  id,
  message,
  icon,
  label,
  hoverLabel,
  authorHidden = false,
  footer,
  children,
  timestamp,
  ariaLabel,
  className,
  headerPrefix,
  isCreatedByUser,
  hasParallelContent = false,
  fullWidth = false,
  isEditing = false,
  systemLabel,
  systemTime = false,
  showAuthor = false,
  outlined = false,
}: MessageRowProps): ReactElement {
  const { renderFiles } = useMessagesHost();
  const rowRef = useOffscreenRow();
  // Same column as ChatForm: max-width plus `sm:px-2`, so the body lines
  // up with the composer surface rather than the form's outer box.
  const widthClass = getMessageRowWidthClass({ fullWidth, hasParallelContent });
  const isSystem = systemLabel != null && systemLabel !== '';
  const isUserSide = isCreatedByUser && !isSystem;
  const hasFiles = isUserSide && !isEditing && (message?.files?.length ?? 0) > 0;
  const hasBody =
    !hasFiles ||
    Boolean(
      message?.text?.trim() ||
        message?.content?.some(
          (part) =>
            part != null &&
            (part.type !== ContentTypes.TEXT ||
              (typeof part.text === 'string' ? part.text : part.text?.value)?.trim()),
        ) ||
        message?.privacyRevision ||
        message?.error ||
        message?.unfinished ||
        message?.quotes?.length ||
        message?.alwaysAppliedSkills?.length ||
        message?.manualSkills?.length,
    );

  return (
    <div
      ref={rowRef}
      id={id}
      role="group"
      aria-label={ariaLabel}
      className={cn(
        'message-render group font-theme-ui duration-theme-normal transition-max-width mx-auto flex min-w-0 flex-1 motion-reduce:transition-none',
        'focus-visible:ring-text-primary focus-visible:ring-2 focus-visible:outline-hidden',
        OFFSCREEN_ROW_CLASSES,
        isUserSide ? 'justify-end' : 'items-start',
        widthClass,
        className,
      )}
    >
      <div
        data-system-turn={isSystem || undefined}
        className={cn(
          /* A pointer screen floats an earlier row's actions under it: the margin is the room they
             float in, so they never cover the next message. */
          'lg:no-touch:mb-5 relative flex min-w-0 flex-col',
          isUserSide && 'user-turn',
          !isUserSide && !isSystem && 'agent-turn',
          (hasParallelContent || isEditing) && 'w-full',
          !hasParallelContent &&
            isUserSide &&
            cn('ms-auto items-end', !isEditing && 'w-fit max-w-[90%] sm:max-w-[85%]'),
          !hasParallelContent && !isUserSide && !isEditing && 'flex-1',
        )}
      >
        {isSystem && (
          <h2 className="text-text-secondary mb-1 flex min-w-0 items-center gap-1.5 pe-1.5 text-xs font-medium select-none">
            <Zap size={12} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0">{systemLabel}</span>
            {systemTime ? (
              <MessageTimestamp value={timestamp} className="ms-auto shrink-0" alwaysVisible />
            ) : (
              <span className={SR_ONLY_HEADER}>
                <MessageTimestamp value={timestamp} />
              </span>
            )}
          </h2>
        )}
        {!hasParallelContent && !isSystem && isCreatedByUser && !showAuthor && (
          <h2 className={SR_ONLY_HEADER}>
            {headerPrefix}
            {label}
            <MessageTimestamp value={timestamp} />
          </h2>
        )}
        {!hasParallelContent && !isSystem && !isCreatedByUser && authorHidden && (
          <h2 className={SR_ONLY_HEADER}>
            {headerPrefix}
            <HeaderLabel label={label} hoverLabel={hoverLabel} />
            <MessageTimestamp value={timestamp} />
          </h2>
        )}
        {!hasParallelContent &&
          !isSystem &&
          (!isCreatedByUser || showAuthor) &&
          !authorHidden &&
          renderAuthorHeader({
            icon,
            label,
            hoverLabel,
            headerPrefix,
            timestamp,
            align: isCreatedByUser ? 'end' : 'start',
          })}

        <div className={cn('flex w-full flex-col gap-1', isUserSide && 'items-end')}>
          {hasFiles && message != null && (
            <div
              data-testid="message-attachments"
              className="flex max-w-full flex-col items-end gap-3 pb-2"
            >
              {renderFiles(message)}
            </div>
          )}
          {hasBody && (
            <div
              className={cn(
                'min-h-[1.25rem] max-w-full grow',
                /* A reply's blocks space themselves from one table (style.css, `data-reply-flow`):
                   in a block flow two neighbours' margins collapse to the larger. */
                isUserSide || isEditing ? 'flex flex-col gap-0' : 'flow-root',
                isUserSide && !isEditing
                  ? cn(
                      'rounded-theme-surface rounded-ee-theme-control px-theme-normal w-fit',
                      isSystem || outlined
                        ? 'border-border-medium border py-1.5'
                        : 'bg-surface-user-message py-2.5',
                    )
                  : 'w-full',
              )}
              data-testid="message-body"
              data-reply-flow={isUserSide || isEditing ? undefined : ''}
            >
              {children}
            </div>
          )}
          {footer != null && (
            <div className={cn('w-full', isUserSide && 'flex justify-end')}>{footer}</div>
          )}
        </div>
      </div>
    </div>
  );
}
