import { useCallback, useMemo } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import type { LetibotChild } from 'librechat-data-provider';
import { useLetibotChildrenQuery } from '~/data-provider/Letibot/children';
import { letibotDrawerAtom, letibotDrawerChildAtom, letibotDrawerKey } from './state';
import type { LetibotDrawerTab } from './state';

/**
 * The drawer's open state, for the chat it belongs to: the header's one entry point and the
 * panel `Presentation` hosts both act through this, so a chat's drawer is open or closed once.
 */
export function useLetibotDrawer(
  endpoint?: string | null,
  model?: string | null,
): {
  applies: boolean;
  open: boolean;
  tab: LetibotDrawerTab;
  /** The subagents' count for the entry point's label; null until head-api answered. */
  count: number | null;
  openDrawer: (tab?: LetibotDrawerTab) => void;
  setTab: (tab: LetibotDrawerTab) => void;
  close: () => void;
} {
  const applies = endpoint === LETIBOT_ENDPOINT && model != null && model !== '';
  const key = letibotDrawerKey(endpoint ?? '', model ?? '');
  const [drawerMap, setDrawerMap] = useAtom(letibotDrawerAtom);
  const setChildMap = useSetAtom(letibotDrawerChildAtom);
  const tab = drawerMap[key] ?? null;
  const count = useLetibotChildrenQuery(endpoint ?? '', model ?? '', applies && tab == null);
  /* A count is only read off a list head-api answered; another shape is no count, never zero. */
  const children = Array.isArray(count.data?.children) ? count.data.children : NO_CHILDREN;

  const openDrawer = useCallback(
    (next: LetibotDrawerTab = 'subagents') => setDrawerMap((prev) => ({ ...prev, [key]: next })),
    [key, setDrawerMap],
  );
  const setTab = useCallback(
    (next: LetibotDrawerTab) => setDrawerMap((prev) => ({ ...prev, [key]: next })),
    [key, setDrawerMap],
  );
  const close = useCallback(() => {
    setDrawerMap((prev) => ({ ...prev, [key]: null }));
    setChildMap((prev) => ({ ...prev, [key]: null }));
  }, [key, setDrawerMap, setChildMap]);

  return useMemo(
    () => ({
      applies,
      open: tab != null,
      tab: (tab ?? 'subagents') as LetibotDrawerTab,
      count: Array.isArray(count.data?.children) ? children.length : null,
      openDrawer,
      setTab,
      close,
    }),
    [applies, tab, count.data, children, openDrawer, setTab, close],
  );
}

/** Whether a chat is one the drawer is for: a letibot session with a model to address it by. */
export const drawerApplies = (endpoint?: string | null, model?: string | null): boolean =>
  endpoint === LETIBOT_ENDPOINT && model != null && model !== '';

const NO_CHILDREN: LetibotChild[] = [];
