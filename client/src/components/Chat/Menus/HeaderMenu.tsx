import { useEffect, useRef, useState, useId } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import * as Ariakit from '@ariakit/react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { DropdownPopup, TooltipAnchor, Button } from '@librechat/client';
import { BookmarkFilledIcon, BookmarkIcon } from '@radix-ui/react-icons';
import {
  Bot,
  Check,
  ChartNoAxesGantt,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Gauge,
  HatGlasses,
  ListTree,
  PlusCircle,
  ShieldCheck,
  Slash,
  SquarePen,
} from 'lucide-react';
import type { TStartupConfig } from 'librechat-data-provider';
import type { TraceControl } from '~/components/Chat/Trace';
import type * as t from '~/common';
import { useLetibotSessionMenu } from '~/components/Letibot/SessionChips';
import { useToolVerbosityMenu } from '~/components/Chat/ToolVerbosity';
import useTemporaryChat from '~/hooks/Conversations/useTemporaryChat';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { useLetibotVerbOverflow } from '~/components/Letibot/Verbs';
import { usePullRequestMenu } from '~/components/Chat/PullRequest';
import useBookmarkItems from '~/hooks/Sharing/useBookmarkItems';
import useMultiConvo from '~/hooks/Conversations/useMultiConvo';
import { BookmarkContext } from '~/Providers/BookmarkContext';
import useChatOptions from '~/hooks/Sharing/useChatOptions';
import useAiReplies from '~/hooks/Collab/useAiReplies';
import { useHasAccess, useLocalize } from '~/hooks';
import { cn } from '~/utils';

/** New chat as a menu row: a link, so a modified click still opens a tab, as the header's own
 *  button does. The hook is mounted only while the menu shows the row. */
function NewChatRow({ label, ...props }: HTMLAttributes<HTMLElement> & { label: string }) {
  const { handleNewChatClick } = useNewChat();
  return (
    <a
      {...props}
      href="/c/new"
      data-testid="header-menu-new-chat"
      onClick={(event) => {
        handleNewChatClick(event);
        /* A modified click is left to the browser, which opens the link in a new tab. */
        if (event.defaultPrevented) {
          props.onClick?.(event);
        }
      }}
    >
      <SquarePen className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
      <span className="ms-2">{label}</span>
    </a>
  );
}

/** A group of the overflow that opens in place of the top list. */
export type OverflowSection = 'mode' | 'priority' | 'commands' | 'detail';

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
  handoffItem,
  endpoint,
  model,
  conversationId,
  isSubmitting = false,
  showNewChat = false,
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
  /** Set when the bar is too narrow for its own new-chat button: the row leads the menu. */
  showNewChat?: boolean;
  className?: string;
  handoffItem?: t.MenuItemProps;
}) {
  const localize = useLocalize();
  const menuId = useId();
  const [isOpen, setOpen] = useState(false);
  /* A phone menu has no room for submenus beside it: a group opens in place, with a row back. */
  const [section, setSection] = useState<OverflowSection | null>(null);
  const lastSection = useRef<OverflowSection | null>(null);
  const setIsOpen = (open: boolean) => {
    setOpen(open);
    if (!open) {
      setSection(null);
    }
  };
  /* The rows under the pointer were replaced: move focus to the row that leads the new list. */
  useEffect(() => {
    if (!isOpen) {
      lastSection.current = null;
      return;
    }
    const target = section != null ? 'header-section-back' : lastSection.current;
    lastSection.current = section;
    if (target == null) {
      return;
    }
    const frame = requestAnimationFrame(() =>
      document
        .getElementById(target === 'header-section-back' ? target : `header-section-${target}`)
        ?.focus(),
    );
    return () => cancelAnimationFrame(frame);
  }, [isOpen, section]);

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
  const sections: Partial<Record<OverflowSection, { title: string; items: t.MenuItemProps[] }>> =
    {};
  /** A row that opens one group of choices in place, naming what the group stands at. */
  const sectionRow = (
    key: OverflowSection,
    title: string,
    value: string,
    icon: ReactNode,
    sectionItems: t.MenuItemProps[],
  ): t.MenuItemProps => {
    sections[key] = { title, items: sectionItems };
    return {
      id: `header-section-${key}`,
      label: value === '' ? title : `${title}: ${value}`,
      hideOnClick: false,
      onClick: () => setSection(key),
      render: (props) => (
        <button type="button" {...props} data-testid={`header-section-${key}`}>
          <span className="size-theme-icon me-2 shrink-0 [&>svg]:size-full" aria-hidden="true">
            {icon}
          </span>
          <span className="min-w-0 flex-1 text-start">{title}</span>
          {value !== '' && (
            <span className="text-text-secondary min-w-0 text-end break-words">{value}</span>
          )}
          <ChevronRight className="size-4 shrink-0 opacity-75" aria-hidden="true" />
        </button>
      ),
    };
  };

  /** `separate` marks an entry as *being* a divider, so it needs its own slot. */
  const pushGroup = (...group: t.MenuItemProps[]) => {
    if (items.length > 0) {
      items.push({ separate: true });
    }
    items.push(...group);
  };

  if (showNewChat) {
    pushGroup({
      id: 'header-new-chat',
      label: localize('com_ui_new_chat'),
      render: (props) => <NewChatRow {...props} label={localize('com_ui_new_chat')} />,
    });
  }

  if (showBookmarks) {
    pushGroup({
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

  if (handoffItem) pushGroup(handoffItem);
  /* What the chat runs and how: one row each, the choices one tap further in. */
  const chatGroup: t.MenuItemProps[] = [];
  if (session.show && session.groups != null) {
    const { groups } = session;
    chatGroup.push(
      groups.drawer,
      groups.model,
      sectionRow('mode', localize('com_ui_mode'), groups.modeValue, <ShieldCheck />, groups.modes),
      sectionRow(
        'priority',
        localize('com_ui_letibot_priority'),
        groups.priorityValue,
        <Gauge />,
        groups.priorities,
      ),
    );
  } else if (session.show) {
    chatGroup.push(...session.items);
  }
  if (verbs.show) {
    chatGroup.push(
      sectionRow(
        'commands',
        localize('com_ui_letibot_commands'),
        String(verbs.items.length),
        <Slash />,
        verbs.items,
      ),
    );
  }
  /* A saved chat's own level; a new chat starts at the default the settings hold. */
  if (conversationId != null && conversationId !== '' && conversationId !== 'new') {
    const level = toolDetail.items.find((item) => item.ariaChecked === true);
    chatGroup.push(
      sectionRow(
        'detail',
        localize('com_ui_tool_detail'),
        level?.label ?? '',
        <ListTree />,
        toolDetail.items,
      ),
    );
  }
  if (chatGroup.length > 0) {
    pushGroup(...chatGroup);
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

  const open = section != null ? sections[section] : undefined;
  const shown: t.MenuItemProps[] =
    open == null
      ? items
      : [
          {
            id: 'header-section-back',
            label: open.title,
            ariaLabel: `${localize('com_ui_back')}: ${open.title}`,
            hideOnClick: false,
            onClick: () => setSection(null),
            render: (props) => (
              <button type="button" {...props} data-testid="header-section-back">
                <ChevronLeft className="size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 text-start font-semibold">{open.title}</span>
              </button>
            ),
          },
          { separate: true },
          ...open.items,
        ];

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
        items={shown}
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
                    className={cn('touch:size-10 relative size-9 shrink-0', className)}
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
