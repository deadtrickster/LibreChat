import { useEffect, useRef } from 'react';
import { useSetAtom } from 'jotai';
import { useLocation, useNavigate } from 'react-router-dom';
import type { NavLink } from '~/common';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import useSidebarToggle from './useSidebarToggle';

/** `?panel=<link id>` opens that panel: the link a push or a share carries. */
export const PANEL_PARAM = 'panel';
/** Per tab, so only a reload of this tab reopens the phone drawer, never a fresh launch. */
export const DRAWER_OPEN_KEY = 'side:drawer-open';

export function isReload(): boolean {
  try {
    const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    return entry?.type === 'reload';
  } catch {
    return false;
  }
}

function readDrawerOpen(): boolean {
  try {
    return sessionStorage.getItem(DRAWER_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function writeDrawerOpen(open: boolean) {
  try {
    sessionStorage.setItem(DRAWER_OPEN_KEY, open ? '1' : '0');
  } catch {
    /* storage refused: a reload lands on the conversation */
  }
}

/**
 * Lands a reload on the pane the user was in. The panel itself is kept by `activePanelAtom`;
 * this applies a `?panel=` deep link over it once that panel is offered (rooms and boards
 * arrive after the head answers), and reopens the phone drawer a reload closed.
 */
export default function usePanelRestore(
  links: NavLink[],
  isSmallScreen: boolean,
  expanded: boolean,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const setActive = useSetAtom(activePanelAtom);
  const { setSidebarOpen } = useSidebarToggle();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const wanted = params.get(PANEL_PARAM);
    if (wanted == null || !links.some((link) => link.id === wanted && link.Component != null)) {
      return;
    }
    setActive(wanted);
    setSidebarOpen(true);
    params.delete(PANEL_PARAM);
    const rest = params.toString();
    navigate(
      { pathname: location.pathname, search: rest === '' ? '' : `?${rest}`, hash: location.hash },
      { replace: true, state: location.state },
    );
  }, [links, location, navigate, setActive, setSidebarOpen]);

  const restored = useRef(false);
  useEffect(() => {
    /** Only the first render of the document is the reload; a later resize into the drawer is not. */
    const first = !restored.current;
    restored.current = true;
    if (!isSmallScreen) {
      return;
    }
    const wantsPanel = new URLSearchParams(window.location.search).has(PANEL_PARAM);
    if (first && !expanded && !wantsPanel && isReload() && readDrawerOpen()) {
      setSidebarOpen(true);
      return;
    }
    writeDrawerOpen(expanded);
  }, [isSmallScreen, expanded, setSidebarOpen]);
}
