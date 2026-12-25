import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, Suspense } from 'react';
import { SquarePen, Type } from 'lucide-react';
import { useRecoilState } from 'recoil';
import { useLocation } from 'react-router-dom';
import { EModelEndpoint } from 'librechat-data-provider';
import { Button, Sidebar, pxToRem, Skeleton, SectionIcons, TooltipAnchor } from '@librechat/client';
import type { CSSProperties, MouseEvent } from 'react';
import type { NavLink } from '~/common';
import { useAskBeforePanelSwitch, leaveGuardAtom } from '~/components/Workspace/Page/guard';
import { COLLAPSED_WIDTH, LABELED_WIDTH, TRANSITION_MS, EASING } from './constants';
import { useShortcutAriaKey, useShortcutHint } from '~/hooks/useKeyboardShortcuts';
import { useActivePanel, resolveActivePanel, DEFAULT_PANEL } from '~/Providers';
import AgentMarketplaceButton from '~/components/Nav/AgentMarketplaceButton';
import { CLOSE_SIDEBAR_ID } from '~/components/Chat/Menus/OpenSidebar';
import useDirection, { inlineSide } from '~/hooks/Nav/useDirection';
import { useRailReadiness } from '~/hooks/Nav/useSidebarReadiness';
import SidebarIcon from '~/components/UnifiedSidebar/icons/Icon';
import WorkspaceToggle from '~/components/Workspace/Toggle';
import { DEFAULT_APP_TITLE } from '~/utils/documentTitle';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { useGetStartupConfig } from '~/data-provider';
import { lazyWithRecovery } from '~/lib/assets/lazy';
import Credits from '~/components/Balance/Credits';
import { withBasePath } from '~/utils/redirect';
import Logo from '~/components/Brand/Logo';
import { useLocalize } from '~/hooks';
import { RailText, useLongPressLabel } from './RailLabel';
import BrandMark from './BrandMark';
import { cn } from '~/utils';
import store from '~/store';

const AccountSettings = lazyWithRecovery(() => import('~/components/Nav/AccountSettings'));

const NewChatButton = memo(function NewChatButton({
  setActive,
  switchToHistory,
  labelled,
}: {
  setActive: (id: string) => void;
  switchToHistory: boolean;
  labelled: boolean;
}) {
  const localize = useLocalize();
  const tooltipSide = inlineSide(useDirection(), 'end');
  const { handlers, peek } = useLongPressLabel(localize('com_ui_new_chat'), tooltipSide);
  const tooltipDescription = useShortcutHint('newChat', localize('com_ui_new_chat'));
  const ariaKey = useShortcutAriaKey('newChat');

  const handlePanelSwitch = useCallback(() => {
    if (switchToHistory) {
      setActive(DEFAULT_PANEL);
    }
  }, [switchToHistory, setActive]);

  const { handleNewChatClick } = useNewChat({ onNewChat: handlePanelSwitch });
  const guard = useAtomValue(leaveGuardAtom);
  /** A new chat leaves the open editor: with unsaved edits it asks first. A modified click
   *  opens a tab and leaves this page as it is. */
  const onNewChat = (event: MouseEvent<HTMLElement>) => {
    const plain = event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    if (guard && plain) {
      event.preventDefault();
      guard(() => handleNewChatClick(event));
      return;
    }
    handleNewChatClick(event);
  };

  return (
    <>
      <TooltipAnchor
        side={tooltipSide}
        description={tooltipDescription}
        render={
          <a
            href="/c/new"
            data-testid="new-chat-button"
            aria-label={localize('com_ui_new_chat')}
            aria-keyshortcuts={ariaKey}
            className={cn(
              'hover:bg-surface-nav-hover flex items-center justify-center transition-colors select-none [-webkit-touch-callout:none]',
              labelled
                ? 'h-auto min-h-12 w-16 flex-col gap-0.5 rounded-lg px-1 py-1.5'
                : 'h-9 w-9 rounded-lg pointer-coarse:size-10',
            )}
            onClick={handleNewChatClick}
            {...handlers}
          >
            <SquarePen className="text-text-primary h-5 w-5 shrink-0" aria-hidden="true" />
            {labelled && <RailText text={localize('com_ui_new_chat')} />}
          </a>
        }
      />
      {peek}
    </>
  );
});

const NavIconButton = memo(function NavIconButton({
  link,
  isActive,
  isCurrent,
  expanded,
  setActive,
  onExpand,
  onCollapse,
  onNavigate,
  onLeaveInsights,
  labelled,
}: {
  link: NavLink;
  /** Its panel is the open one, so a click folds it away. */
  isActive: boolean;
  /** It is the entry marked in the rail. */
  isCurrent: boolean;
  expanded: boolean;
  labelled: boolean;
  setActive: (id: string) => void;
  onExpand?: () => void;
  onCollapse?: () => void;
  onNavigate?: () => void;
  onLeaveInsights?: () => void;
  showLabels: boolean;
}) {
  const localize = useLocalize();
  const tooltipSide = inlineSide(useDirection(), 'end');
  const label = localize(link.title);
  const { handlers, peek } = useLongPressLabel(label, tooltipSide);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      if (link.onClick) {
        link.onClick(e);
        onNavigate?.();
        return;
      }
      if (isActive && expanded) {
        onCollapse?.();
        return;
      }
      const open = () => {
        setActive(link.id);
        if (!expanded) {
          onExpand?.();
        } else {
          onLeaveInsights?.();
        }
      };
      if (isActive) {
        open();
      } else {
        askBeforeSwitch(open);
      }
    },
    [
      link,
      isActive,
      setActive,
      expanded,
      onExpand,
      onCollapse,
      onNavigate,
      onLeaveInsights,
      askBeforeSwitch,
    ],
  );

  const button = (
    <Button
      size={showLabels ? 'nav-row' : 'icon'}
      variant="nav"
      aria-label={localize(link.title)}
      aria-pressed={isCurrent}
      disabled={link.disabled}
      data-testid={`nav-panel-${link.id}`}
      className={showLabels ? 'w-full shrink-0' : 'h-9 w-9 max-w-full shrink-0'}
      onClick={handleClick}
    >
      <SidebarIcon icon={link.icon} className="h-5 w-5 shrink-0" />
      <span data-sidebar-navigation-label="" aria-hidden={!showLabels}>
        {localize(link.title)}
      </span>
    </Button>
  );
  return (
    <>
      <TooltipAnchor
        description={label}
        side={tooltipSide}
        render={
          <Button
            size={labelled ? 'rail-labelled' : 'rail'}
            variant="nav"
            aria-label={label}
            aria-pressed={isActive}
            disabled={link.disabled}
            data-testid={`nav-panel-${link.id}`}
            className="shrink-0 select-none [-webkit-touch-callout:none]"
            onClick={handleClick}
            {...handlers}
          >
            <link.icon className="h-5 w-5 shrink-0" aria-hidden="true" />
            {labelled && <RailText text={label} />}
          </Button>
        }
      />
      {peek}
    </>
  );
});

/** Shows or hides the word under every rail icon; the choice is kept per device. */
/** Whether a scroller holds more below what it shows, read on scroll and on any resize. */
function useMoreBelow(ref: React.RefObject<HTMLElement>) {
  const [below, setBelow] = useState(false);
  const check = useCallback(() => {
    const el = ref.current;
    if (el != null) {
      setBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 1);
    }
  }, [ref]);
  useLayoutEffect(() => {
    const el = ref.current;
    check();
    if (el == null || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(check);
    observer.observe(el);
    Array.from(el.children).forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [ref, check]);
  return { below, check };
}

const LabelsToggle = memo(function LabelsToggle({
  labelled,
  onToggle,
}: {
  labelled: boolean;
  onToggle: () => void;
}) {
  const localize = useLocalize();
  const tooltipSide = inlineSide(useDirection(), 'end');
  const label = localize('com_nav_rail_labels_show');
  const { handlers, peek } = useLongPressLabel(label, tooltipSide);
  return (
    <>
      <TooltipAnchor
        description={label}
        side={tooltipSide}
        render={
          <Button
            size={labelled ? 'rail-labelled' : 'rail'}
            variant="nav"
            aria-label={label}
            aria-pressed={labelled}
            data-testid="rail-labels-toggle"
            className="shrink-0 select-none [-webkit-touch-callout:none]"
            onClick={onToggle}
            {...handlers}
          >
            <Type className="h-5 w-5 shrink-0" aria-hidden="true" />
            {labelled && <RailText text={localize('com_nav_rail_labels')} />}
          </Button>
        }
      />
      {peek}
    </>
  );
});

function ExpandedPanel({
  links,
  expanded = true,
  onCollapse,
  onExpand,
  onNavigate,
  onLeaveInsights,
  switchToHistory,
  showLabels = false,
  workspace = false,
  animateLayout = true,
}: {
  links: NavLink[];
  expanded?: boolean;
  onCollapse?: () => void;
  onExpand?: () => void;
  onNavigate?: () => void;
  onLeaveInsights?: () => void;
  switchToHistory: boolean;
  showLabels?: boolean;
  workspace?: boolean;
  animateLayout?: boolean;
}) {
  const localize = useLocalize();
  const tooltipSide = inlineSide(useDirection(), 'end');
  const location = useLocation();
  const { active, setActive } = useActivePanel();
  const effectiveActive = resolveActivePanel(active, links);
  const isInsightsRoute = isPagePath(location.pathname, INSIGHTS_PATH);
  /** The marketplace entry marks itself there, so no panel entry is current alongside it. */
  const isMarketplaceRoute = isPagePath(location.pathname, MARKETPLACE_PATH);
  const hasAgentsLink = links.some((link) => link.id === EModelEndpoint.agents);
  const hasParametersLink = links.some((link) => link.id === 'parameters');
  const hasMcpLink = links.some((link) => link.id === 'mcp-builder');
  const { coreReady, parametersReady, mcpReady } = useRailReadiness({
    workspace,
    isInsightsRoute,
    hasAgentsLink,
    hasParametersLink,
    hasMcpLink,
  });

  /** Hold capability-gated sections until their deciding queries settle so established
   *  rail buttons do not jump vertically across sequential hydration waves. */
  const visibleLinks = useMemo(() => {
    if (!coreReady) {
      return [];
    }
    let cutoff = links.length;
    if (!parametersReady) {
      const tailIndex = links.findIndex(
        (link) => link.id === 'mcp-builder' || link.id === 'insights',
      );
      if (tailIndex >= 0) {
        cutoff = Math.min(cutoff, tailIndex);
      }
    }
    if (!mcpReady) {
      const insightsIndex = links.findIndex((link) => link.id === 'insights');
      if (insightsIndex >= 0) {
        cutoff = Math.min(cutoff, insightsIndex);
      }
    }
    return cutoff === links.length ? links : links.slice(0, cutoff);
  }, [coreReady, parametersReady, mcpReady, links]);

  const routePanel = workspacePanel(location.pathname);
  const selectedPanel = workspace ? routePanel : effectiveActive;
  /** Artifacts has a page and no panel, so its entry is current there while the panel beside it
   *  stays open. Without the entry, the open panel's keeps the mark. */
  const isArtifactsRoute =
    routePanel === 'artifacts' && visibleLinks.some((link) => link.id === routePanel);
  const toggleLabel = expanded ? 'com_nav_close_sidebar' : 'com_nav_open_sidebar';
  const toggleClick = expanded ? onCollapse : onExpand;
  const toggleSidebarHint = useShortcutHint('toggleSidebar', localize(toggleLabel));
  const toggleSidebarAriaKey = useShortcutAriaKey('toggleSidebar');
  const [labelled, setLabelled] = useRecoilState(store.railLabels);
  const toggleText = localize(toggleLabel);
  const togglePeek = useLongPressLabel(toggleText, tooltipSide);
  const railRef = useRef<HTMLDivElement>(null);
  const more = useMoreBelow(railRef);
  const railLinks = useMemo(() => links.filter((link) => !link.inMenu), [links]);
  const menuLinks = useMemo(() => links.filter((link) => link.inMenu), [links]);
  const openPanel = useCallback(
    (id: string) => {
      setActive(id);
      if (!expanded) {
        onExpand?.();
      } else if (isInsightsRoute) {
        onLeaveInsights?.();
      }
    },
    [setActive, expanded, onExpand, isInsightsRoute, onLeaveInsights],
  );

  return (
    <div
      ref={railRef}
      onScroll={more.check}
      data-testid="nav-rail"
      data-labelled={labelled ? '' : undefined}
      className={cn(
        'border-border-light bg-surface-sidebar hide-scrollbar flex h-full shrink-0 flex-col items-center gap-2 overflow-x-hidden overflow-y-auto border-e py-2',
        labelled ? 'px-2' : 'px-2 pointer-coarse:px-1.5',
      )}
    >
      <BrandMark className="h-9 w-9 p-1" />
      <TooltipAnchor
        side={tooltipSide}
        description={toggleSidebarHint}
        render={
          <Button
            id={expanded ? CLOSE_SIDEBAR_ID : undefined}
            data-testid={expanded ? 'close-sidebar-button' : 'open-sidebar-button'}
            size={labelled ? 'rail-labelled' : 'rail'}
            variant="nav"
            aria-label={toggleText}
            aria-expanded={expanded}
            aria-keyshortcuts={toggleSidebarAriaKey}
            className="shrink-0 select-none [-webkit-touch-callout:none]"
            onClick={() => toggleClick?.()}
            {...togglePeek.handlers}
          >
            <Sidebar
              aria-hidden="true"
              className="text-text-primary h-5 w-5 shrink-0 rtl:-scale-x-100"
            />
            {labelled && <RailText text={localize('com_nav_rail_sidebar')} />}
          </Button>
        }
      />
      {togglePeek.peek}
      <NewChatButton setActive={setActive} switchToHistory={switchToHistory} labelled={labelled} />
      <AgentMarketplaceButton labelled={labelled} />
      <div className="border-border-inset mx-2 self-stretch border-b" />
      {/* No scroller of its own: on a short screen the whole rail scrolls, so the labelled
          entries are never squeezed into a strip between the top and the bottom controls. */}
      <div className="flex shrink-0 flex-col items-center gap-1 self-stretch">
        {railLinks.map((link) => (
          <NavIconButton
            key={link.id}
            link={link}
            isActive={
              link.id === 'insights'
                ? isInsightsRoute
                : !isInsightsRoute && link.id === effectiveActive
            }
            expanded={expanded ?? true}
            setActive={setActive}
            onExpand={onExpand}
            onCollapse={onCollapse}
            onNavigate={onNavigate}
            onLeaveInsights={isInsightsRoute ? onLeaveInsights : undefined}
            labelled={labelled}
          />
        ))}
      </div>
      <NewChatButton
        setActive={setActive}
        switchToHistory={switchToHistory}
        showLabels={showLabels}
      />
      {coreReady ? (
        <>
          {/* A scroll container clips what its rows draw outside themselves, so it reaches into
              the rail's padding to leave room for their focus rings without moving them. */}
          <div className="-mx-2 -my-1.5 flex min-h-0 flex-1 scroll-py-1.5 flex-col gap-1 overflow-x-hidden overflow-y-auto px-2 py-1.5">
            <AgentMarketplaceButton layout={showLabels ? 'labels' : 'icon'} />
            {visibleLinks.map((link) => {
              /* On the Insights page its row is the active one, and on a marketplace page none
                 is; elsewhere the open panel's row is, the Insights panel included. */
              const isActive = isInsightsRoute
                ? link.id === 'insights'
                : !isMarketplaceRoute && link.id === selectedPanel;
              return (
                <NavIconButton
                  key={link.id}
                  link={link}
                  isActive={isActive}
                  isCurrent={isArtifactsRoute ? link.id === routePanel : isActive}
                  expanded={expanded ?? true}
                  setActive={setActive}
                  onExpand={onExpand}
                  onCollapse={onCollapse}
                  onNavigate={onNavigate}
                  onLeaveInsights={isInsightsRoute ? onLeaveInsights : undefined}
                  showLabels={showLabels}
                />
              );
            })}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1" data-testid="sidebar-rail-loading" aria-busy="true" />
      )}

      {/* Held at the foot of the scrolling rail, so the account and the labels switch stay in
          reach on a short screen; the entries scroll away under its top edge. */}
      <div
        data-testid="rail-foot"
        data-more={more.below || undefined}
        className={cn(
          'bg-surface-sidebar border-border-inset sticky -bottom-2 mt-auto flex flex-col items-center gap-2 self-stretch border-t pt-2 pb-2',
          /* Entries scrolled under the foot fade out above it rather than end in a cut sliver. */
          more.below &&
            'before:from-surface-sidebar before:pointer-events-none before:absolute before:inset-x-0 before:-top-7 before:h-7 before:bg-linear-to-t before:to-transparent',
        )}
      >
        <LabelsToggle labelled={labelled} onToggle={() => setLabelled(!labelled)} />
        <Suspense fallback={<Skeleton className="h-9 w-9 rounded-lg" />}>
          <AccountSettings collapsed panels={menuLinks} onOpenPanel={openPanel} />
        </Suspense>
      </div>
      {/* The panel shortcuts find a panel by its rail button; a menu panel keeps a hidden one. */}
      {menuLinks.map((link) => (
        <button
          key={link.id}
          type="button"
          hidden
          tabIndex={-1}
          data-testid={`nav-panel-${link.id}`}
          aria-pressed={!isInsightsRoute && link.id === effectiveActive}
          disabled={link.disabled}
          onClick={() => openPanel(link.id)}
        />
      ))}
    </div>
  );
}

export default memo(ExpandedPanel);
