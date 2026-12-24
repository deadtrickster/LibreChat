import { useState, useId } from 'react';
import * as Ariakit from '@ariakit/react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { DropdownPopup, TooltipAnchor, Button } from '@librechat/client';
import { BookmarkFilledIcon, BookmarkIcon } from '@radix-ui/react-icons';
import { Bot, Ellipsis, PlusCircle, HatGlasses, Check, ChartNoAxesGantt } from 'lucide-react';
import type { TStartupConfig } from 'librechat-data-provider';
import type { TraceControl } from '~/components/Chat/Trace';
import type * as t from '~/common';
import { useLetibotSessionMenu } from '~/components/Letibot/SessionChips';
import { useToolVerbosityMenu } from '~/components/Chat/ToolVerbosity';
import useTemporaryChat from '~/hooks/Conversations/useTemporaryChat';
import { useLetibotVerbOverflow } from '~/components/Letibot/Verbs';
import { usePullRequestMenu } from '~/components/Chat/PullRequest';
import useBookmarkItems from '~/hooks/Sharing/useBookmarkItems';
import useMultiConvo from '~/hooks/Conversations/useMultiConvo';
import { BookmarkContext } from '~/Providers/BookmarkContext';
import useChatOptions from '~/hooks/Sharing/useChatOptions';
import useAiReplies from '~/hooks/Collab/useAiReplies';
import { useHasAccess, useLocalize } from '~/hooks';
import { cn } from '~/utils';

/**
 * Mobile overflow menu. Collapses the header's secondary actions behind a
 * single control so the bar holds four targets instead of seven. Each action's
 * behaviour and visibility rule comes from the hook that also drives its
 * desktop button, so the two surfaces cannot drift apart.
 */
export default function HeaderMenu({
  startupConfig,
  trace,
  className,
  readOnly = false,
  pullRequestConversationId,
  endpoint,
  model,
  conversationId,
  isSubmitting = false,
}: {
  startupConfig?: TStartupConfig;
  /** A read-only subagent thread offers share and export but no edits to the chat. */
  readOnly?: boolean;
  /** Owned by the header, which also renders the desktop trace button from it. */
  trace?: TraceControl;
  /** The saved conversation whose pull request this menu offers; none for a new chat or a child thread. */
  pullRequestConversationId?: string;
  /** The chat's endpoint and model, which decide whether it has session commands. */
  endpoint?: string | null;
  model?: string | null;
  /** The saved conversation a mode change's consent card belongs to. */
  conversationId?: string | null;
  /** A turn in flight makes a model switch wait for the turn end unless the user says otherwise. */
  isSubmitting?: boolean;
  className?: string;
  handoffItem?: t.MenuItemProps;
}) {
  const localize = useLocalize();
  const menuId = useId();
  const [isOpen, setIsOpen] = useState(false);

  const hasAccessToBookmarks = useHasAccess({
    permissionType: PermissionTypes.BOOKMARKS,
    permission: Permissions.USE,
  });
  const hasAccessToMultiConvo = useHasAccess({
    permissionType: PermissionTypes.MULTI_CONVO,
    permission: Permissions.USE,
  });
  const hasAccessToTemporaryChat = useHasAccess({
    permissionType: PermissionTypes.TEMPORARY_CHAT,
    permission: Permissions.USE,
  });

  const pullRequest = usePullRequestMenu(pullRequestConversationId ?? '');
  /* The session's own commands, on a letibot chat: the same verbs the composer's `/` runs. */
  const verbs = useLetibotVerbOverflow({ endpoint, model });
  /* What the session runs and what it may do unasked. On a phone these live here rather than in a
   * chip of their own: one overflow button, not two buttons of dots in the same corner. */
  const session = useLetibotSessionMenu({ endpoint, model, conversationId, isSubmitting });
  const toolDetail = useToolVerbosityMenu(conversationId);
  const aiReplies = useAiReplies();
  const multiConvo = useMultiConvo();
  const temporary = useTemporaryChat();
  const bookmarks = useBookmarkItems({ enabled: hasAccessToBookmarks === true });
  const exportShare = useChatOptions({
    isSharedButtonEnabled: startupConfig?.sharedLinksEnabled ?? false,
    readOnly,
    isMenuOpen: isOpen,
    closeMenu: () => setIsOpen(false),
  });

  const showBookmarks = hasAccessToBookmarks === true && bookmarks.show;
  const showCompare = hasAccessToMultiConvo === true && multiConvo.show;
  const showTemporary =
    (hasAccessToTemporaryChat === true || temporary.isEnforced) && temporary.show;

  const items: t.MenuItemProps[] = [];

  /** `separate` marks an entry as *being* a divider, so it needs its own slot. */
  const pushGroup = (...group: t.MenuItemProps[]) => {
    if (items.length > 0) {
      items.push({ separate: true });
    }
    items.push(...group);
  };

  if (showBookmarks) {
    items.push({
      id: 'header-bookmarks',
      label: localize('com_ui_bookmarks'),
      icon: bookmarks.hasBookmarks ? (
        <BookmarkFilledIcon className="text-text-secondary size-4" />
      ) : (
        <BookmarkIcon className="text-text-secondary size-4" />
      ),
      subItems: bookmarks.items,
    });
  }

  if (showCompare) {
    items.push({
      id: 'header-compare',
      label: localize('com_ui_add_multi_conversation'),
      icon: <PlusCircle className="text-text-secondary size-4" />,
      onClick: multiConvo.addConversation,
    });
  }

  if (trace?.show === true) {
    pushGroup({
      id: 'header-trace',
      label: localize('com_ui_trace_view'),
      icon: <ChartNoAxesGantt className="text-text-secondary size-4" />,
      onClick: trace.open,
    });
  }

  if (pullRequest.item != null) {
    pushGroup(pullRequest.item);
  }

  if (session.show) {
    pushGroup(...session.items);
  }

  if (verbs.show) {
    pushGroup(...verbs.items);
  }

  /* A saved chat's own level; a new chat starts at the default the settings hold. The levels sit
     in the menu itself: a submenu opens beside it, off a phone's screen. */
  if (conversationId != null && conversationId !== '' && conversationId !== 'new') {
    pushGroup(
      ...toolDetail.items.map((item) => ({
        ...item,
        label: `${localize('com_ui_tool_detail')}: ${item.label}`,
      })),
    );
  }

  if (exportShare.show) {
    pushGroup(...exportShare.items);
  }

  if (aiReplies.visible) {
    pushGroup({
      id: 'header-ai-replies',
      label: `${localize('com_ui_ai_replies')}: ${localize(
        aiReplies.replies === 'mentions'
          ? 'com_ui_ai_replies_mentions'
          : 'com_ui_ai_replies_always',
      )}`,
      ariaChecked: aiReplies.replies === 'mentions',
      icon: <Bot className="text-text-secondary size-4" />,
      onClick: aiReplies.toggle,
    });
  }

  if (showTemporary) {
    pushGroup({
      id: 'header-temporary',
      label: temporary.isEnforced
        ? localize('com_ui_temporary_enforced')
        : localize('com_ui_temporary'),
      ariaChecked: temporary.isTemporary,
      disabled: temporary.isEnforced,
      className: temporary.isTemporary ? 'bg-surface-active' : undefined,
      icon: temporary.isTemporary ? (
        <Check className="text-text-primary size-4" />
      ) : (
        <HatGlasses className="text-text-secondary size-4" />
      ),
      onClick: temporary.toggle,
    });
  }

  if (items.length === 0) {
    return null;
  }

  /** Mirrors the desktop share button, which surfaces an active link in its tooltip. */
  const triggerDescription = exportShare.hasSharedLink
    ? localize('com_ui_chat_options_link_active')
    : localize('com_ui_more_options');

  return (
    <BookmarkContext.Provider value={{ bookmarks: bookmarks.bookmarks }}>
      <DropdownPopup
        data-icon-motion="off"
        portal={true}
        menuId={menuId}
        focusLoop={true}
        unmountOnHide={true}
        isOpen={isOpen && !exportShare.dialogOpen}
        setIsOpen={setIsOpen}
        items={items}
        trigger={
          <TooltipAnchor
            description={triggerDescription}
            render={
              <Ariakit.MenuButton
                id="header-menu-button"
                data-testid="header-overflow-menu"
                aria-label={triggerDescription}
                aria-expanded={isOpen}
                render={
                  <Button
                    size="icon"
                    variant="header-action"
                    className={cn('relative size-9 shrink-0 max-md:size-10', className)}
                  />
                }
              >
                <Ellipsis className="icon-md" aria-hidden="true" />
                {exportShare.hasSharedLink && (
                  <span
                    className="bg-status-info ring-presentation absolute -inset-e-0.5 -top-0.5 size-2 rounded-full ring-2"
                    data-testid="header-menu-shared-link-indicator"
                    aria-hidden="true"
                  />
                )}
              </Ariakit.MenuButton>
            }
          />
        }
      />
      {showBookmarks && bookmarks.dialog}
      {exportShare.dialogs}
      {pullRequest.dialog}
      {verbs.surface}
      {session.picker}
    </BookmarkContext.Provider>
  );
}
