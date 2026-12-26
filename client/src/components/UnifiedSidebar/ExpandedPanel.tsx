import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, Suspense } from 'react';
import { Type } from 'lucide-react';
import { useRecoilState } from 'recoil';
import { useAtomValue } from 'jotai';
import { useLocation } from 'react-router-dom';
import { EModelEndpoint } from 'librechat-data-provider';
import { Button, Sidebar, pxToRem, Skeleton, SectionIcons, TooltipAnchor } from '@librechat/client';
import type { CSSProperties, MouseEvent } from 'react';
import type { NavLink } from '~/common';
import { useAskBeforePanelSwitch, leaveGuardAtom } from '~/components/Workspace/Page/guard';
import { COLLAPSED_WIDTH, LABELED_WIDTH, TRANSITION_MS, EASING } from './constants';
import { RAIL_LABELLED_WIDTH, RailText, useLongPressLabel } from './RailLabel';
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
import { cn } from '~/utils';
import store from '~/store';
import './navigation.css';
import { INSIGHTS_PATH, MARKETPLACE_PATH, isPagePath } from '~/components/Workspace/paths';
import { workspacePanel } from '~/components/Workspace/presentation';

const AccountSettings = lazyWithRecovery(() => import('~/components/Nav/AccountSettings'));

/** The icon rail's button: a 40px target on a touch screen, or a word under the icon. */
const railButton = (wordsUnder: boolean) =>
  wordsUnder
    ? 'min-h-12 w-16 shrink-0 select-none [-webkit-touch-callout:none]'
    : 'h-9 w-9 shrink-0 select-none [-webkit-touch-callout:none] pointer-coarse:size-10';

/** Whether a scroller holds more below what it shows, read on scroll and on any resize. */
function useMoreBelow(ref: React.RefObject<HTMLElement>, mounted: boolean) {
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
  }, [ref, check, mounted]);
  return { below, check };
}

const NewChatButton = memo(function NewChatButton({
  setActive,
  switchToHistory,
  showLabels,
  wordsUnder,
}: {
  setActive: (id: string) => void;
  switchToHistory: boolean;
  showLabels: boolean;
  wordsUnder: boolean;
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
        enabled={!showLabels}
        render={
          <Button
            asChild
            variant="nav"
            size={showLabels ? 'nav-row' : wordsUnder ? 'rail-labelled' : 'icon'}
            className={
              showLabels ? 'w-full shrink-0' : railButton(wordsUnder)
            }
          >
            <a
              href={withBasePath('/c/new')}
              data-testid="new-chat-button"
              aria-label={localize('com_ui_new_chat')}
              aria-keyshortcuts={ariaKey}
              onClick={onNewChat}
              {...(showLabels ? {} : handlers)}
            >
              <SidebarIcon icon={SectionIcons.newChat} className="h-5 w-5 shrink-0" />
              <span data-sidebar-navigation-label="" aria-hidden={!showLabels}>
                {localize('com_ui_new_chat')}
              </span>
              {wordsUnder && <RailText text={localize('com_ui_new_chat')} />}
            </a>
          </Button>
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
  showLabels,
  wordsUnder,
}: {
  link: NavLink;
  /** Its panel is the open one, so a click folds it away. */
  isActive: boolean;
  /** It is the entry marked in the rail. */
  isCurrent: boolean;
  expanded: boolean;
  setActive: (id: string) => void;
  onExpand?: () => void;
  onCollapse?: () => void;
  onNavigate?: () => void;
  onLeaveInsights?: () => void;
  showLabels: boolean;
  wordsUnder: boolean;
}) {
  const localize = useLocalize();
  const tooltipSide = inlineSide(useDirection(), 'end');
  const askBeforeSwitch = useAskBeforePanelSwitch();
  const { handlers, peek } = useLongPressLabel(localize(link.title), tooltipSide);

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
      size={showLabels ? 'nav-row' : wordsUnder ? 'rail-labelled' : 'icon'}
      variant="nav"
      aria-label={localize(link.title)}
      aria-pressed={isCurrent}
      disabled={link.disabled}
      data-testid={`nav-panel-${link.id}`}
      className={
        showLabels ? 'w-full shrink-0' : cn('max-w-full', railButton(wordsUnder))
      }
      onClick={handleClick}
      {...(showLabels ? {} : handlers)}
    >
      <SidebarIcon icon={link.icon} className="h-5 w-5 shrink-0" />
      <span data-sidebar-navigation-label="" aria-hidden={!showLabels}>
        {localize(link.title)}
      </span>
      {wordsUnder && <RailText text={localize(link.title)} />}
    </Button>
  );
  return (
    <>
      <TooltipAnchor
        description={localize(link.title)}
        side={tooltipSide}
        enabled={!showLabels}
        render={button}
      />
      {peek}
    </>
  );
});

/** Shows or hides the word under every icon of the icon rail; the choice is kept per device. */
const LabelsToggle = memo(function LabelsToggle({
  wordsUnder,
  onToggle,
}: {
  wordsUnder: boolean;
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
            size={wordsUnder ? 'rail-labelled' : 'icon'}
            variant="nav"
            aria-label={label}
            aria-pressed={wordsUnder}
            data-testid="rail-labels-toggle"
            className={railButton(wordsUnder)}
            onClick={onToggle}
            {...handlers}
          >
            <Type className="h-5 w-5 shrink-0" aria-hidden="true" />
            {wordsUnder && <RailText text={localize('com_nav_rail_labels')} />}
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
  const [railLabels, setRailLabels] = useRecoilState(store.railLabels);
  /** Upstream's labels sit beside the icons; ours sit under them in the narrow rail. */
  const wordsUnder = railLabels && !showLabels;
  const listRef = useRef<HTMLDivElement>(null);
  const effectiveActive = resolveActivePanel(active, links);
  const isInsightsRoute = isPagePath(location.pathname, INSIGHTS_PATH);
  /** Builder and library panels open from the account menu, so the rail keeps the daily ones. */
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
  const more = useMoreBelow(listRef, coreReady);

  /** Hold capability-gated sections until their deciding queries settle so established
   *  rail buttons do not jump vertically across sequential hydration waves. */
  const visibleLinks = useMemo(() => {
    if (!coreReady) {
      return [];
    }
    let cutoff = railLinks.length;
    if (!parametersReady) {
      const tailIndex = railLinks.findIndex(
        (link) => link.id === 'mcp-builder' || link.id === 'insights',
      );
      if (tailIndex >= 0) {
        cutoff = Math.min(cutoff, tailIndex);
      }
    }
    if (!mcpReady) {
      const insightsIndex = railLinks.findIndex((link) => link.id === 'insights');
      if (insightsIndex >= 0) {
        cutoff = Math.min(cutoff, insightsIndex);
      }
    }
    return cutoff === railLinks.length ? railLinks : railLinks.slice(0, cutoff);
  }, [coreReady, parametersReady, mcpReady, railLinks]);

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
  const { data: config } = useGetStartupConfig();
  const togglePeek = useLongPressLabel(localize(toggleLabel), tooltipSide);
  const toggle = workspace ? (
    <WorkspaceToggle />
  ) : (
    <TooltipAnchor
      side={tooltipSide}
      description={toggleSidebarHint}
      render={
        <Button
          id={expanded ? CLOSE_SIDEBAR_ID : undefined}
          data-testid={expanded ? 'close-sidebar-button' : 'open-sidebar-button'}
          size="icon"
          variant="nav"
          aria-label={localize(toggleLabel)}
          aria-expanded={expanded}
          aria-keyshortcuts={toggleSidebarAriaKey}
          className="h-9 w-9 shrink-0"
          onClick={() => toggleClick?.()}
          {...(showLabels ? {} : togglePeek.handlers)}
        >
          <SidebarIcon
            icon={Sidebar}
            animation={expanded ? 'panel-left-close' : 'panel-left-open'}
            className="h-5 w-5 shrink-0 rtl:-scale-x-100"
          />
        </Button>
      }
    />
  );

  return (
    <div
      data-testid="nav-rail"
      data-labelled={wordsUnder ? '' : undefined}
      data-icon-motion-scope="sidebar"
      data-sidebar-labels={showLabels}
      data-sidebar-transition={animateLayout ? undefined : 'none'}
      className={cn(
        'border-border-light bg-surface-sidebar flex h-full shrink-0 flex-col gap-2 border-e px-2 pb-2',
        !showLabels && !wordsUnder && 'pointer-coarse:px-1.5',
      )}
      style={
        {
          width: pxToRem(
            showLabels ? LABELED_WIDTH : wordsUnder ? RAIL_LABELLED_WIDTH : COLLAPSED_WIDTH,
          ),
          '--sidebar-labeled-width': pxToRem(LABELED_WIDTH),
          '--sidebar-navigation-duration': `${TRANSITION_MS}ms`,
          '--sidebar-navigation-easing': EASING,
        } as CSSProperties
      }
    >
      <div className="border-border-light relative -mx-2 flex h-[calc(var(--chrome-bar-h)+1px)] shrink-0 items-center border-b px-2">
        <div
          data-sidebar-brand=""
          aria-hidden={!showLabels}
          className="pointer-events-none absolute inset-y-0 start-2 end-12 flex items-center gap-2"
        >
          <Logo alt="" className="size-9 shrink-0 p-1" />
          <span className="text-text-primary min-w-0 flex-1 truncate text-base font-semibold">
            {config?.appTitle || DEFAULT_APP_TITLE}
          </span>
        </div>
        <div className="ms-auto">{toggle}</div>
      </div>
      {togglePeek.peek}
      <NewChatButton
        setActive={setActive}
        switchToHistory={switchToHistory}
        showLabels={showLabels}
        wordsUnder={wordsUnder}
      />
      {coreReady ? (
        <>
          {/* A scroll container clips what its rows draw outside themselves, so it reaches into
              the rail's padding to leave room for their focus rings without moving them. */}
          <div
            ref={listRef}
            onScroll={more.check}
            className={cn(
              'hide-scrollbar -mx-2 -my-1.5 flex min-h-0 flex-1 scroll-py-1.5 flex-col gap-1 overflow-x-hidden overflow-y-auto px-2 py-1.5',
              !showLabels && 'items-center',
              !showLabels && !wordsUnder && 'pointer-coarse:-mx-1.5 pointer-coarse:px-1.5',
            )}
          >
            <AgentMarketplaceButton
              layout={showLabels ? 'labels' : 'icon'}
              labelled={wordsUnder}
            />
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
                  wordsUnder={wordsUnder}
                />
              );
            })}
          </div>
        </>
      ) : (
        <div className="min-h-0 flex-1" data-testid="sidebar-rail-loading" aria-busy="true" />
      )}

      {/* Entries that scroll under the foot fade out above it rather than end in a cut sliver. */}
      <div
        data-testid="rail-foot"
        data-more={more.below || undefined}
        className={cn(
          'relative flex shrink-0 flex-col items-center gap-2 empty:hidden',
          more.below &&
            'before:from-surface-sidebar before:pointer-events-none before:absolute before:inset-x-0 before:-top-7 before:h-7 before:bg-linear-to-t before:to-transparent',
        )}
      >
        {!showLabels && (
          <LabelsToggle wordsUnder={wordsUnder} onToggle={() => setRailLabels(!railLabels)} />
        )}
      </div>
      {/* Keep Credits and AccountSettings as sibling flex items below the `flex-1` rail
          list rather than inside a shared `mt-auto` wrapper: mounting or unmounting Credits
          then shrinks only the scroll region's bottom without displacing AccountSettings. */}
      <div className="shrink-0 empty:hidden">
        <Credits labels={showLabels} />
      </div>
      <div className="shrink-0">
        <Suspense
          fallback={
            <Skeleton className={showLabels ? 'h-12 w-full rounded-xl' : 'h-9 w-9 rounded-lg'} />
          }
        >
          <AccountSettings collapsed={!showLabels} panels={menuLinks} onOpenPanel={openPanel} />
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
