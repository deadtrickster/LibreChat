import { useCallback, useEffect, useRef, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { X, ChevronLeft } from 'lucide-react';
import { SettingsTabValues } from 'librechat-data-provider';
import { Dialog, DialogPanel, DialogTitle, Transition, TransitionChild } from '@headlessui/react';
import {
  Button,
  DialogLayer,
  useMediaQuery,
  useRemScale,
  DIALOG_SCRIM_CLASS,
  DIALOG_FRAME_CLASSES,
} from '@librechat/client';
import type { SectionId, SettingsTab } from './types';
import type { TDialogProps } from '~/common';
import { useSettingsContext } from './context';
import { useSettledShow } from './transition';
import { useLocalize } from '~/hooks';
import Sidebar from './Sidebar';
import Content from './Content';
import { readSettingsTab, writeSettingsTab } from './url';
import { TABS } from './types';
import { cn } from '~/utils';

function hasNestedOverlay(panel: HTMLElement | null): boolean {
  const ownDialog = panel?.closest('[role="dialog"]') ?? null;
  const dialogs = document.querySelectorAll(
    '[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])',
  );
  for (const dialog of dialogs) {
    if (dialog !== ownDialog) {
      return true;
    }
  }
  return (
    document.querySelector('[role="menu"]:not([hidden]), [role="listbox"]:not([hidden])') != null
  );
}

export default function SettingsDialog({
  open,
  onOpenChange,
  onAfterLeave,
  initialTab,
  initialSection,
  restoreFocus = true,
}: TDialogProps & {
  initialTab?: SettingsTab;
  initialSection?: SectionId;
  onAfterLeave?: () => void;
  /** Whether closing returns focus to the element focused before Settings opened. Pass `false`
   *  once the user has moved to another control during the exit, which then keeps its focus. */
  restoreFocus?: boolean;
}) {
  const localize = useLocalize();
  const ctx = useSettingsContext();
  /** The panel is laid out in rem, so the two-column switch has to compare the
   *  viewport in the same units: a fixed 768px breakpoint picks the side-by-side
   *  layout at scales where the scaled sidebar leaves the content pane too narrow. */
  const remScale = useRemScale();
  const isSmallScreen = useMediaQuery(`(max-width: ${767 * remScale}px)`);
  const [linkedTab] = useState(() => {
    const tab = readSettingsTab();
    return TABS.find((t) => t.id === tab)?.id ?? null;
  });
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    initialTab ?? linkedTab ?? SettingsTabValues.GENERAL,
  );
  const [query, setQuery] = useState('');
  const [mobileDetail, setMobileDetail] = useState(
    initialTab != null || linkedTab != null || !isSmallScreen,
  );
  const [wasOpen, setWasOpen] = useState(open);
  const [scrollKey, setScrollKey] = useState(0);
  const hasOpenedRef = useRef(open);
  const panelRef = useRef<HTMLDivElement>(null);
  const [show, dialogRef] = useSettledShow(open);

  if (open) {
    hasOpenedRef.current = true;
  }

  /** Reset tab/search state synchronously when reopened mid-exit without flickering while closing. */
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setActiveTab(initialTab ?? SettingsTabValues.GENERAL);
      setQuery('');
      setMobileDetail(initialTab != null || !isSmallScreen);
      setScrollKey((count) => count + 1);
    }
  }

  /** If Settings closed before the lazy dialog chunk finished loading, release the mount cleanly. */
  useEffect(() => {
    if (!open && !hasOpenedRef.current) {
      onAfterLeave?.();
    }
  }, [open, onAfterLeave]);

  const searching = query.trim().length > 0;
  const inDetail = isSmallScreen && mobileDetail && !searching;
  const showSidebar = !isSmallScreen || !inDetail;
  const showContent = !isSmallScreen || inDetail || searching;
  const hideTabs = isSmallScreen && searching;
  const visibleTabs = TABS.filter((t) => !t.show || t.show(ctx));
  const effectiveTab = visibleTabs.some((t) => t.id === activeTab)
    ? activeTab
    : SettingsTabValues.GENERAL;
  const activeMeta = TABS.find((t) => t.id === effectiveTab);

  useEffect(() => {
    if (open) {
      writeSettingsTab(effectiveTab);
    }
  }, [open, effectiveTab]);

  const selectTab = (tab: SettingsTab) => {
    setActiveTab(tab);
    setMobileDetail(true);
  };

  const requestClose = useCallback(() => {
    if (open) {
      onOpenChange(false);
    }
  }, [open, onOpenChange]);

  /**
   * Headless UI listens for Escape on `window`, which fires after document-level
   * listeners (such as the mobile sidebar drawer). When focus sits outside the
   * panel (e.g. after the account menu closes) and no nested overlay is active,
   * consume Escape before document listeners collapse a second layer behind Settings.
   */
  useEffect(() => {
    if (!open) {
      return;
    }
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }
      const panel = panelRef.current;
      if (panel != null && event.target instanceof Node && panel.contains(event.target)) {
        return;
      }
      if (hasNestedOverlay(panel)) {
        return;
      }
      event.preventDefault();
      requestClose();
    };
    document.addEventListener('keydown', onDocumentKeyDown, true);
    return () => document.removeEventListener('keydown', onDocumentKeyDown, true);
  }, [open, requestClose]);

  /**
   * Headless UI focuses the dialog's opener when the dialog unmounts at the end of its exit,
   * wherever focus is by then, so a menu opened during the fade loses focus and closes. It skips
   * that only for a dialog it no longer counts as open; `static` keeps the fading dialog rendered
   * through the exit either way.
   */
  const dialogOpen = open || restoreFocus;

  return (
    <Transition appear show={show} afterLeave={onAfterLeave}>
      <Dialog
        ref={dialogRef}
        as="div"
        static
        open={dialogOpen}
        className="relative z-50"
        onClose={requestClose}
      >
        <TransitionChild
          enter="transition-opacity duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div
            className={cn(
              'fixed inset-0 data-[leave]:pointer-events-none motion-reduce:transition-none',
              DIALOG_SCRIM_CLASS,
            )}
            aria-hidden="true"
          />
        </TransitionChild>
        <TransitionChild
          enter="transition-[opacity,scale] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          enterFrom="opacity-0 motion-safe:scale-95"
          enterTo="opacity-100 scale-100"
          leave="transition-[opacity,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          leaveFrom="opacity-100 scale-100"
          leaveTo="opacity-0 motion-safe:scale-95"
        >
          <div className="fixed inset-0 flex w-screen items-center justify-center p-4 [@media(max-height:500px)]:p-2 data-[leave]:pointer-events-none motion-reduce:transition-none">
            <DialogPanel
              ref={panelRef}
              data-testid="settings-dialog"
              onKeyDown={(event) => {
                /** Handle Escape inside the panel before document listeners (e.g. mobile drawer) see it. */
                if (
                  event.key === 'Escape' &&
                  !event.defaultPrevented &&
                  open &&
                  event.target instanceof Node &&
                  event.currentTarget.contains(event.target) &&
                  !hasNestedOverlay(event.currentTarget)
                ) {
                  event.preventDefault();
                  requestClose();
                }
              }}
              className={cn(
                DIALOG_FRAME_CLASSES,
                'flex max-h-[85vh] w-full flex-col overflow-hidden',
                /* A short landscape screen gives the panel its whole height, or the tab list
                   and the open tab are left with a sliver below the header. */
                '[@media(max-height:500px)]:max-h-[calc(100dvh-1rem)] [@media(max-height:500px)]:py-3',
                !isSmallScreen &&
                  'h-[85vh] w-[56.25rem] max-w-[calc(100vw-4rem)] [@media(max-height:500px)]:h-[calc(100dvh-1rem)]',
              )}
            >
              <DialogTitle
                as="div"
                className="border-border-inset text-text-primary flex items-center justify-between border-b pb-5 [@media(max-height:500px)]:pb-2"
              >
                {inDetail ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setMobileDetail(false)}
                    className="-ms-3 min-h-10"
                    aria-label={localize('com_ui_back')}
                  >
                    <ChevronLeft className="h-5 w-5 rtl:-scale-x-100" aria-hidden="true" />
                    <span className="text-lg font-medium">
                      {activeMeta ? localize(activeMeta.labelKey) : localize('com_nav_settings')}
                    </span>
                  </Button>
                ) : (
                  <h2 className="text-lg font-medium">{localize('com_nav_settings')}</h2>
                )}
                <Button
                  variant="quiet"
                  size="icon-xs"
                  onClick={requestClose}
                  aria-label={localize('com_ui_close_settings')}
                  className="max-lg:size-10"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </Button>
              </DialogTitle>
              {/* A Headless UI panel, so it counts itself as a dialog level for the popovers its
                  settings open (Select lists, menus, tooltips) to layer above it. */}
              <DialogLayer>
                <Tabs.Root
                  value={effectiveTab}
                  onValueChange={(v) => setActiveTab(v as SettingsTab)}
                  orientation="vertical"
                  className={cn(
                    'flex min-h-0 flex-1 flex-col gap-4 overflow-hidden pt-5 [@media(max-height:500px)]:pt-3',
                    !isSmallScreen && 'flex-row gap-6',
                  )}
                >
                  {showSidebar && (
                    <Sidebar
                      ctx={ctx}
                      query={query}
                      onQueryChange={setQuery}
                      onSelectTab={selectTab}
                      showChevron={isSmallScreen}
                      hideTabs={hideTabs}
                      stacked={isSmallScreen}
                    />
                  )}
                  {showContent && (
                    <div className={cn('flex-1 overflow-y-auto', !isSmallScreen && 'pe-1')}>
                      {searching ? (
                        <Content activeTab={effectiveTab} query={query} ctx={ctx} />
                      ) : (
                        <Tabs.Content
                          value={effectiveTab}
                          tabIndex={-1}
                          className="focus:outline-hidden"
                        >
                          <Content
                            activeTab={effectiveTab}
                            query={query}
                            ctx={ctx}
                            initialSection={activeTab === initialTab ? initialSection : undefined}
                            scrollKey={scrollKey}
                          />
                        </Tabs.Content>
                      )}
                    </div>
                  )}
                </Tabs.Root>
              </DialogLayer>
            </DialogPanel>
          </div>
        </TransitionChild>
      </Dialog>
    </Transition>
  );
}
