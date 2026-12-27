import { memo, useMemo, useRef, useState, useEffect } from 'react';
import { useRecoilValue } from 'recoil';
import { useParams } from 'react-router-dom';
import { useRemScale } from '@librechat/client';
import { handoffId } from 'librechat-data-provider';
import { useIsSubmitting } from '@librechat/chat/react';
import { hasConcreteConversationId } from '@librechat/chat';
import {
  getConfigDefaults,
  Constants,
  PermissionTypes,
  Permissions,
  LETIBOT_ENDPOINT,
  isForcedTemporaryRetention,
} from 'librechat-data-provider';
import { OpenSidebar, PresetsMenu, NewChat, HeaderMenu } from './Menus';
import { TemporaryChat, TemporaryChatIndicator } from './TemporaryChat';
import LetibotSessionChips from '~/components/Letibot/SessionChips';
import LetibotStatusBar from '~/components/Letibot/StatusBar';
import LetibotBreadcrumb from '~/components/Letibot/Projects/Breadcrumb';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import useElementWidth from '~/hooks/Generic/useElementWidth';
import MembersStrip from '~/components/Social/MembersStrip';
import ModelSelector from './Menus/Endpoints/ModelSelector';
import { useLetibotVisibilityPing } from '~/components/Letibot/visibility';
import { BackgroundTasksButton } from './BackgroundTasks';
import { useSocialEnabled } from '~/data-provider/Social';
import { isCodeConversation } from './PullRequest/code';
import { TraceButton, useTraceControl } from './Trace';
import { useGetStartupConfig } from '~/data-provider';
import ExportAndShareMenu from './ExportAndShareMenu';
import ToolVerbosityButton from './ToolVerbosity';
import SubagentThreadLink from './SubagentThreadLink';
import { useAuthContext } from '~/hooks/AuthContext';
import { useHandoffAction } from './Handoff/action';
import { OpenInSlack, SlackChip } from './Slack';
import ConversationTitle from './ConversationTitle';
import { PullRequestChip } from './PullRequest';
import BookmarkMenu from './Menus/BookmarkMenu';
import { useChatContext } from '~/Providers';
import AddMultiConvo from './AddMultiConvo';
import { useHasAccess } from '~/hooks';
import { Session } from './Session';
import { cn } from '~/utils';
import store from '~/store';

const defaultInterface = getConfigDefaults().interface;

/** The pane width under which the header folds into the phone's arrangement. The wide one holds the
 *  picker, the title, four session chips and four buttons: under 900px the chips were cut to a
 *  letter each, as on a phone held sideways. */
export const COMPACT_HEADER_WIDTH = 900;

/**
 * Whether the header has less room than the wide arrangement gives it. The pane decides, not the
 * viewport: a 900px window with the sidebar open leaves the header 540px, where the model picker,
 * the title, both session chips, the bookmark and the add-to-chat controls cannot all be read.
 * A header that has not been measured yet (width 0) reads as unknown, not as narrow.
 */
export function isCompactHeader(width: number, remScale = 1): boolean {
  return width > 0 && width < COMPACT_HEADER_WIDTH * remScale;
}

/** The header width under which the new-chat button folds into the overflow menu. */
export const NARROW_HEADER_WIDTH = 380;

/**
 * The pane width under which the model picker is capped (a container query on the pane, so a
 * sidebar or an artifacts panel narrows it with the header). In the compact arrangement it folds
 * with the title; in the wide one the chips and the two action buttons share the width with it.
 */
const SELECTOR_WIDTH = {
  /* On a phone the picker keeps room for a whole model name and the title gives way first: a
   * chip cut to its first word named no model at all. */
  compact: 'shrink-0 min-w-[6.25rem] max-w-[55%] @xl:max-w-[16rem]',
  /* A new chat has no title beside it: the picker takes the row. */
  compactNew: 'min-w-0 flex-1',
  wide: 'max-w-[11rem] @4xl:max-w-[13rem] @5xl:max-w-[16rem] @7xl:max-w-xs',
} as const;

/** Keep one DOM order while sharing the sidebar's scaled drawer breakpoint. */
function Header({
  parentConversationId,
  readOnly = false,
}: {
  parentConversationId?: string;
  readOnly?: boolean;
}) {
  const { data: startupConfig } = useGetStartupConfig();
  const navVisible = useRecoilValue(store.sidebarExpanded);
  const isSubmitting = useIsSubmitting(0);
  /** Navigation is the drawer at this width; the header's own arrangement is separate. */
  const isSmallScreen = useDrawerViewport();
  const headerRef = useRef<HTMLDivElement>(null);
  const headerWidth = useElementWidth(headerRef);
  const remScale = useRemScale();
  /** The bar folds the controls a phone folds whenever the pane it sits in is too narrow to hold
   *  them — a tablet with the sidebar open is narrower than a phone's full-width header. */
  const compact = isSmallScreen || isCompactHeader(headerWidth, remScale);
  /* Under this width the new-chat button moves into the overflow, so the title keeps a readable
     measure beside the picker. */
  const narrow = compact && headerWidth > 0 && headerWidth < NARROW_HEADER_WIDTH * remScale;
  const [hasShownCompactMenu, setHasShownCompactMenu] = useState(false);
  useEffect(() => {
    if (compact) setHasShownCompactMenu(true);
  }, [compact]);

  /** The mobile row only offers a new chat when there is one to leave. Read
   *  from the route rather than the context conversation, which still holds the
   *  previous chat for a render after a history or link navigation. An unsaved
   *  conversation has no id in the route yet, so absence counts as new too. */
  const { conversationId: routeConversationId } = useParams();
  const isNewChat = routeConversationId == null || routeConversationId === Constants.NEW_CONVO;
  /** The context conversation can still be the previous chat for a render, so it counts only
   *  once it is the routed one. Only a code conversation can have a pull request. */
  const { conversation, getMessages, latestMessageId } = useChatContext();
  const acknowledgedId = conversation?.conversationId;
  // The first reply can finish before the router adopts its acknowledged conversation.
  // Keep the same Session mounted while the visible /new cache still belongs to that chat.
  const firstReplyConversationId =
    isNewChat &&
    latestMessageId != null &&
    hasConcreteConversationId(acknowledgedId) &&
    getMessages()?.some(
      (message) =>
        message.messageId === latestMessageId && message.conversationId === acknowledgedId,
    )
      ? acknowledgedId
      : undefined;
  const sessionConversationId = isNewChat ? firstReplyConversationId : routeConversationId;
  const endpoint: string | null | undefined = conversation?.endpoint;
  const isLetibotSession = endpoint === LETIBOT_ENDPOINT && !!conversation?.model && !readOnly;
  const showPullRequest =
    !isNewChat &&
    parentConversationId == null &&
    conversation?.conversationId === routeConversationId &&
    isCodeConversation(conversation);

  const { user } = useAuthContext();
  const canHandoff = useHasAccess({
    permissionType: PermissionTypes.AGENTS,
    permission: Permissions.USE,
  });
  const handoff = useHandoffAction(
    startupConfig?.sessionHandoff === true &&
      !startupConfig.modelSpecs?.enforce &&
      canHandoff === true &&
      !readOnly &&
      parentConversationId == null &&
      acknowledgedId === routeConversationId &&
      typeof routeConversationId === 'string' &&
      handoffId.safeParse(routeConversationId).success &&
      user?.id != null &&
      conversation?.user === user.id
      ? {
          user: user.id,
          conversation: routeConversationId,
          anchor: isSubmitting ? undefined : latestMessageId,
          getMessages,
        }
      : undefined,
  );

  /* Whether a person has this chat in sight. The header is mounted for the one chat this tab shows,
   * which is the only chat this page may report for. */
  useLetibotVisibilityPing(conversation?.endpoint, conversation?.model, !readOnly);

  const interfaceConfig = useMemo(
    () => startupConfig?.interface ?? defaultInterface,
    [startupConfig],
  );

  const hasAccessToBookmarks = useHasAccess({
    permissionType: PermissionTypes.BOOKMARKS,
    permission: Permissions.USE,
  });

  const hasAccessToMultiConvo = useHasAccess({
    permissionType: PermissionTypes.MULTI_CONVO,
    permission: Permissions.USE,
  });
  const socialEnabled = useSocialEnabled();

  const hasAccessToTemporaryChat = useHasAccess({
    permissionType: PermissionTypes.TEMPORARY_CHAT,
    permission: Permissions.USE,
  });
  /** An administrator-enforced mode is not a role grant, so it is overlaid here rather than
   *  written into the role's stored permissions; the control is read-only either way. */
  const showTemporaryChat =
    hasAccessToTemporaryChat === true || isForcedTemporaryRetention(interfaceConfig.retentionMode);

  /** Child threads are view-only records of their parent's run and have no trace of their own. */
  const trace = useTraceControl({
    conversationId: isNewChat ? null : routeConversationId,
    traceViewer: interfaceConfig.traceViewer,
    isSubmitting,
    enabled: parentConversationId == null,
  });

  /** The session rail replaces the popover unless the deployment turned it off. Until the
   *  config answers, neither is drawn. A letibot chat keeps its own session drawer chip instead. */
  const sessionRail =
    startupConfig != null && interfaceConfig.sessionRail !== false && endpoint !== LETIBOT_ENDPOINT;

  /** The Slack thread this chat came from; the context can still hold the previous chat. */
  const slack =
    !isNewChat && conversation?.conversationId === routeConversationId
      ? conversation?.channel
      : undefined;

  /** The drawer covers the header on mobile; keep its controls out of the tab order. */
  const hiddenBehindNav = navVisible === true && isSmallScreen && 'hidden';

  let selectorWidth: string = SELECTOR_WIDTH.wide;
  if (compact) {
    selectorWidth = isNewChat ? SELECTOR_WIDTH.compactNew : SELECTOR_WIDTH.compact;
  }

  return (
    /* Opacity matters more than the fade it replaces: the transcript scrolls under this bar, and
       at tablet widths the message column runs right under the controls on the end side, so a
       translucent bar let a message's own text and time show through the ⋯ button and the chips.
       The composer review is in a z-10 stacking context: keep header controls above it when a tall
       review reaches the top of a short viewport. */
    <div
      ref={headerRef}
      data-testid="chat-header"
      className="bg-surface-canvas text-text-primary absolute top-0 z-20 flex h-[3.25rem] w-full items-center gap-2 p-2 font-semibold"
    >
      <div className={cn('flex-shrink-0 items-center gap-2', isSmallScreen ? 'flex' : 'hidden')}>
        <OpenSidebar testId="header-open-sidebar-button" />
      </div>

      <div
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2',
          !isSmallScreen && 'ps-3',
          hiddenBehindNav,
        )}
      >
        {parentConversationId != null && (
          <SubagentThreadLink threadId={parentConversationId} labelClassName="hidden lg:inline" />
        )}
        {!readOnly && (
          <LetibotBreadcrumb
            endpoint={isLetibotSession ? endpoint : null}
            model={conversation?.model}
            className={cn('min-w-0', selectorWidth)}
          >
            <ModelSelector startupConfig={startupConfig} />
          </LetibotBreadcrumb>
        )}
        {/* A letibot session's facts share the title's row and fit by deletion; the title is one
            of the pieces that gives way. */}
        {isLetibotSession ? (
          <LetibotStatusBar
            endpoint={endpoint}
            model={conversation?.model}
            withModel={compact}
            title={
              !isNewChat && parentConversationId == null && routeConversationId ? (
                <ConversationTitle
                  conversationId={routeConversationId}
                  twoLines={compact}
                  className="flex-1"
                />
              ) : undefined
            }
          />
        ) : (
          !isNewChat &&
          parentConversationId == null &&
          routeConversationId && (
            <ConversationTitle conversationId={routeConversationId} twoLines={compact} />
          )
        )}
        {/* What the letibot session actually runs. Its own control, because LibreChat's model
            picker beside it names the session, not the LLM or the mode behind it. */}
        {!readOnly && (
          <div
            data-testid="header-session-chips"
            className={cn(
              'flex min-w-0 items-center gap-2',
              /* The chips are controls and come first: at their natural width they take what the
                 row has, and the facts line has what is left, deleting its pieces to fit. */
              isLetibotSession && !compact ? 'flex-[1_1_auto]' : 'shrink-0',
            )}
          >
            <LetibotSessionChips
              endpoint={conversation?.endpoint}
              model={conversation?.model}
              conversationId={routeConversationId}
              isSubmitting={isSubmitting}
              isSmallScreen={compact}
            />
          </div>
        )}
        {!readOnly && interfaceConfig.presets === true && interfaceConfig.modelSelect === true && (
          <PresetsMenu />
        )}
        {hasAccessToBookmarks === true && (
          <div className={cn('items-center empty:hidden', compact ? 'hidden' : 'flex')}>
            <BookmarkMenu />
          </div>
        )}
        {!readOnly && (hasAccessToMultiConvo === true || socialEnabled) && (
          <div className={cn('items-center empty:hidden', compact ? 'hidden' : 'flex')}>
            <AddMultiConvo />
          </div>
        )}
        {/* Desktop only: its details open to the right, into the room this cluster leaves free.
            A narrow pane and a small screen reach the same card from the overflow menu. */}
        {!compact && showPullRequest && (
          <PullRequestChip key={`pr-${routeConversationId}`} conversationId={routeConversationId} />
        )}
        {!compact && slack && <SlackChip channel={slack} />}
      </div>

      <div className={cn('flex shrink-0 items-center gap-2', hiddenBehindNav)}>
        {slack && <OpenInSlack channel={slack} compact={compact} />}
        {!isNewChat && parentConversationId == null && routeConversationId && (
          <MembersStrip
            key={`members-${routeConversationId}`}
            conversationId={routeConversationId}
          />
        )}
        {showTemporaryChat && <TemporaryChatIndicator />}
        {!isNewChat && <NewChat className={compact && !narrow ? undefined : 'hidden'} />}
        {sessionRail && sessionConversationId != null && parentConversationId == null && (
          <Session
            key={sessionConversationId}
            conversationId={sessionConversationId}
            latestMessageId={latestMessageId}
            agentId={conversation?.agent_id}
            isSubmitting={isSubmitting}
            autoOpen={interfaceConfig.sessionRailAutoOpen !== false}
            files={!readOnly}
            hideWhenIdle={compact}
          />
        )}
        {startupConfig != null && !sessionRail && !isNewChat && parentConversationId == null && (
          <BackgroundTasksButton
            key={routeConversationId}
            conversationId={routeConversationId}
            isSubmitting={isSubmitting}
          />
        )}
        {/* Avoid mounting a second action tree on desktop startup. Once visited, retain it
            so resizing does not discard dialogs opened from the overflow menu. */}
        {(compact || hasShownCompactMenu) && (
          <HeaderMenu
            handoffItem={compact ? handoff?.item : undefined}
            startupConfig={startupConfig}
            trace={trace}
            readOnly={readOnly}
            pullRequestConversationId={showPullRequest ? routeConversationId : undefined}
            endpoint={conversation?.endpoint}
            model={conversation?.model}
            conversationId={routeConversationId}
            isSubmitting={isSubmitting}
            showNewChat={narrow && !isNewChat}
            className={compact ? undefined : 'hidden'}
          />
        )}
        <div className={cn('items-center gap-2', compact ? 'hidden' : 'flex')}>
          {trace.show && <TraceButton onClick={trace.open} />}
          {!isNewChat && <ToolVerbosityButton conversationId={routeConversationId} />}
          <ExportAndShareMenu
            handoffItem={!compact ? handoff?.item : undefined}
            isSharedButtonEnabled={startupConfig?.sharedLinksEnabled ?? false}
            readOnly={readOnly}
          />
          {showTemporaryChat && <TemporaryChat />}
        </div>
      </div>
      {handoff?.dialog}
    </div>
  );
}

const MemoizedHeader = memo(Header);
MemoizedHeader.displayName = 'Header';

export default MemoizedHeader;
