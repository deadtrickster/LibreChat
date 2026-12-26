import { useEffect, useId, useLayoutEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { Dialog, DialogContent, DialogTitle, useMediaQuery } from '@librechat/client';
import { ChevronRight, Users } from 'lucide-react';
import type { LetibotChild } from 'librechat-data-provider';
import { useLetibotChildrenQuery } from '~/data-provider/Letibot/children';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';
import BoardTab from './Board';
import SubagentsTab from './Subagents';
import { useLetibotDrawer } from './drawerState';
import { letibotDrawerAtom, letibotDrawerChildAtom, letibotDrawerKey } from './state';
import type { LetibotDrawerTab } from './state';

/** The composer's breakpoint: under it the drawer is a bottom sheet, not a side panel. It is the
 *  side panel's own sheet threshold, so the two layouts never both claim one width. */
const NARROW_QUERY = '(max-width: 867.98px)';

const TAB_LABEL: Record<
  LetibotDrawerTab,
  'com_ui_letibot_tab_subagents' | 'com_ui_letibot_tab_board'
> = {
  subagents: 'com_ui_letibot_tab_subagents',
  board: 'com_ui_letibot_tab_board',
};

/** The count a tab's label carries: the subagents' N, nothing for the board. */
function useChildCount(endpoint: string, model: string, open: boolean): number | null {
  const query = useLetibotChildrenQuery(endpoint, model, open);
  return Array.isArray(query.data?.children) ? query.data.children.length : null;
}

/**
 * The two tabs of the drawer. The count beside "Subagents" is head-api's, read while the drawer is
 * open; the chip is the entry point's own count while the drawer is closed.
 */
function Tabs({
  tab,
  count,
  onChange,
  titleId,
}: {
  tab: LetibotDrawerTab;
  count: number | null;
  onChange: (tab: LetibotDrawerTab) => void;
  titleId: string;
}) {
  const localize = useLocalize();
  const baseId = useId();
  const labels: LetibotDrawerTab[] = ['subagents', 'board'];
  return (
    <div
      role="tablist"
      aria-label={localize('com_ui_letibot_drawer_title')}
      data-testid="letibot-drawer-tabs"
      className="border-border-light flex shrink-0 gap-1 border-b px-2"
    >
      {labels.map((entry, index) => {
        const selected = entry === tab;
        const text =
          entry === 'subagents' && count != null
            ? localize('com_ui_letibot_tab_subagents_count', { count })
            : localize(TAB_LABEL[entry]);
        return (
          <button
            key={entry}
            type="button"
            role="tab"
            id={`${baseId}-tab-${entry}`}
            aria-selected={selected}
            aria-controls={`${baseId}-panel-${entry}`}
            tabIndex={selected ? 0 : -1}
            data-testid={`letibot-drawer-tab-${entry}`}
            onClick={() => onChange(entry)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
                return;
              }
              event.preventDefault();
              const step = event.key === 'ArrowRight' ? 1 : labels.length - 1;
              onChange(labels[(index + step) % labels.length]);
            }}
            className={cn(
              'focus-visible:ring-text-primary text-text-secondary hover:text-text-primary inline-flex min-h-10 items-center gap-1.5 border-b-2 px-3 text-sm font-medium outline-hidden focus-visible:ring-2 md:min-h-0 md:py-2',
              selected ? 'border-text-primary text-text-primary' : 'border-transparent',
            )}
          >
            {entry === 'subagents' && <Users className="size-4" aria-hidden="true" />}
            <span>{text}</span>
          </button>
        );
      })}
      {/* The title is the tablist's name for assistive tech; the chip's label names the panel. */}
      <span id={titleId} className="sr-only">
        {localize('com_ui_letibot_drawer_title')}
      </span>
    </div>
  );
}

/** The one surface both layouts draw: the title row, the tabs, then the tab's body. Inside the
 *  sheet's dialog the title is `DialogTitle`; in the side panel it is a plain heading. */
function DrawerBody({
  endpoint,
  model,
  tab,
  setTab,
  onClose,
  inDialog = false,
}: {
  endpoint: string;
  model: string;
  tab: LetibotDrawerTab;
  setTab: (tab: LetibotDrawerTab) => void;
  onClose: () => void;
  inDialog?: boolean;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const key = letibotDrawerKey(endpoint, model);
  const child = useAtomValue(letibotDrawerChildAtom)[key] ?? null;
  const setChildMap = useSetAtom(letibotDrawerChildAtom);
  const count = useChildCount(endpoint, model, tab === 'subagents' && child == null);
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const Title = inDialog ? DialogTitle : 'h2';

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="letibot-drawer-body">
      <div className="flex shrink-0 items-center gap-1 px-2 pt-1.5">
        <Title
          id={titleId}
          className="text-text-primary min-w-0 flex-1 truncate px-1 text-sm font-medium"
        >
          {localize('com_ui_letibot_drawer_title')}
        </Title>
        <button
          type="button"
          data-testid="letibot-drawer-close"
          aria-label={localize('com_ui_close')}
          onClick={onClose}
          className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-hidden focus-visible:ring-2 md:size-8"
        >
          <ChevronRight className="size-4 md:hidden" aria-hidden="true" />
          <span className="hidden md:inline" aria-hidden="true">
            ×
          </span>
        </button>
      </div>
      <Tabs tab={tab} count={count} onChange={setTab} titleId={titleId} />
      <div
        role="tabpanel"
        id={`${baseId}-panel-${tab}`}
        aria-labelledby={`${baseId}-tab-${tab}`}
        className="flex min-h-0 flex-1 flex-col"
      >
        {tab === 'subagents' ? (
          <SubagentsTab
            endpoint={endpoint}
            model={model}
            locale={i18n.language}
            child={child}
            onOpenChild={(opened: LetibotChild) =>
              setChildMap((prev) => ({ ...prev, [key]: opened.id }))
            }
            onCloseChild={() => setChildMap((prev) => ({ ...prev, [key]: null }))}
          />
        ) : (
          <BoardTab endpoint={endpoint} model={model} enabled={tab === 'board'} />
        )}
      </div>
    </div>
  );
}

/**
 * The composer's top edge, in viewport pixels, and how far that is from the viewport floor, as
 * they are now: the phone's sheet rests on the edge and is capped above it, so the composer stays
 * on screen under the drawer. On desktop it is not read.
 */
function useComposerBand(enabled: boolean): { top: number; floor: number } | null {
  const [band, setBand] = useState<{ top: number; floor: number } | null>(null);
  /* Measured in a layout effect so the sheet's first paint already rests on the composer: with a
     passive effect it opens at the viewport floor, covering it, and moves up a frame later. */
  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }
    let frame = 0;
    const bands = () => Array.from(document.querySelectorAll('[data-testid="composer-surface"]'));
    const measure = () => {
      const surface = bands()[0];
      if (!surface) {
        setBand(null);
        return;
      }
      const top = surface.getBoundingClientRect().top;
      setBand({ top, floor: Math.max(0, window.innerHeight - top) });
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(schedule);
    for (const surface of bands()) {
      observer.observe(surface);
    }
    window.addEventListener('resize', schedule);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [enabled]);
  return band;
}

/**
 * The session drawer on a phone: a bottom sheet whose floor is the composer's top edge, so the
 * composer stays on screen under it. From md `Presentation` lays `SessionDrawerPanel` beside the
 * chat instead, and this renders nothing. `open` and `tab` are the caller's.
 */
export default function LetibotSessionDrawerSheet({
  endpoint,
  model,
  open,
  tab,
  onTab,
  onClose,
}: {
  endpoint: string;
  model: string;
  open: boolean;
  tab: LetibotDrawerTab;
  onTab: (tab: LetibotDrawerTab) => void;
  onClose: () => void;
}) {
  const narrow = useMediaQuery(NARROW_QUERY);
  const composerBand = useComposerBand(open && narrow);

  if (!open || !narrow) {
    return null;
  }

  /* The sheet's floor is the composer's top edge and its bottom rests there, not on the viewport
     floor: with `bottom-0` a cap alone would still cover the composer. With no composer to read it
     keeps to 70vh. The ceiling leaves the header (3.25rem) clear. The dialog owns its geometry and
     its scrim; the surface itself is the wrapper's, so the content element carries layout only. */
  const ceiling = 56;
  const style = composerBand
    ? {
        bottom: `${Math.round(composerBand.floor)}px`,
        maxHeight: `${Math.max(160, Math.floor(composerBand.top) - ceiling)}px`,
      }
    : { maxHeight: '70vh' };
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent
        bare
        showCloseButton={false}
        data-testid="letibot-session-drawer"
        style={style}
        className="fixed inset-x-0 top-auto bottom-0 flex translate-x-0 translate-y-0 flex-col"
      >
        <div className="letibot-ident bg-surface-dialog border-border-light flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-2xl border-t shadow-lg">
          <DrawerBody
            endpoint={endpoint}
            model={model}
            tab={tab}
            setTab={onTab}
            onClose={onClose}
            inDialog
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The drawer as the side panel `Presentation` reserves beside the chat from md: the same body in
 * the column the panel group gives it. Escape closes it, as the panel is not a dialog.
 */
export function SessionDrawerPanel({
  endpoint,
  model,
  onClose,
}: {
  endpoint: string;
  model: string;
  onClose: () => void;
}) {
  const [drawerMap, setDrawerMap] = useAtom(letibotDrawerAtom);
  const localize = useLocalize();
  const key = letibotDrawerKey(endpoint, model);
  const tab = drawerMap[key] ?? 'subagents';

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      role="complementary"
      aria-label={localize('com_ui_letibot_drawer_title')}
      data-testid="letibot-session-drawer"
      className="letibot-ident bg-surface-dialog border-border-light flex h-full min-h-0 w-full flex-col border-l"
    >
      <DrawerBody
        endpoint={endpoint}
        model={model}
        tab={tab}
        setTab={(next) => setDrawerMap((prev) => ({ ...prev, [key]: next }))}
        onClose={onClose}
      />
    </div>
  );
}

/**
 * The phone's bottom sheet for the chat on screen, when that chat's drawer is open: one instance
 * serves every letibot chat, as the header's entry point owns the state.
 */
export function LetibotDrawerSheetHost({
  endpoint,
  model,
}: {
  endpoint?: string | null;
  model?: string | null;
}) {
  const drawer = useLetibotDrawer(endpoint, model);
  if (!drawer.applies) {
    return null;
  }
  return (
    <LetibotSessionDrawerSheet
      endpoint={endpoint as string}
      model={model as string}
      open={drawer.open}
      tab={drawer.tab}
      onTab={drawer.setTab}
      onClose={drawer.close}
    />
  );
}
