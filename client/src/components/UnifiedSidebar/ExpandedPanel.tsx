import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, Suspense } from 'react';
import { SquarePen, Type } from 'lucide-react';
import { useRecoilState } from 'recoil';
import { useLocation } from 'react-router-dom';
import { Skeleton, Sidebar, Button, TooltipAnchor } from '@librechat/client';
import type { NavLink } from '~/common';
import { useShortcutAriaKey, useShortcutHint } from '~/hooks/useKeyboardShortcuts';
import { useActivePanel, resolveActivePanel, DEFAULT_PANEL } from '~/Providers';
import AgentMarketplaceButton from '~/components/Nav/AgentMarketplaceButton';
import { CLOSE_SIDEBAR_ID } from '~/components/Chat/Menus/OpenSidebar';
import useDirection, { inlineSide } from '~/hooks/Nav/useDirection';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { lazyWithRecovery } from '~/lib/assets/lazy';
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
  expanded,
  setActive,
  onExpand,
  onCollapse,
  onNavigate,
  onLeaveInsights,
  labelled,
}: {
  link: NavLink;
  isActive: boolean;
  expanded: boolean;
  labelled: boolean;
  setActive: (id: string) => void;
  onExpand?: () => void;
  onCollapse?: () => void;
  onNavigate?: () => void;
  onLeaveInsights?: () => void;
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
      if (!isActive) {
        setActive(link.id);
      }
      if (!expanded) {
        onExpand?.();
      } else {
        onLeaveInsights?.();
      }
    },
    [link, isActive, setActive, expanded, onExpand, onCollapse, onNavigate, onLeaveInsights],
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
}: {
  links: NavLink[];
  expanded?: boolean;
  onCollapse?: () => void;
  onExpand?: () => void;
  onNavigate?: () => void;
  onLeaveInsights?: () => void;
  switchToHistory: boolean;
}) {
  const localize = useLocalize();
  const tooltipSide = inlineSide(useDirection(), 'end');
  const location = useLocation();
  const { active, setActive } = useActivePanel();
  const effectiveActive = resolveActivePanel(active, links);
  const isInsightsRoute = location.pathname.startsWith('/insights');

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
