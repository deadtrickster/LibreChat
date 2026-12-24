import { createContext, useContext, useMemo, ReactNode } from 'react';
import { atom, useAtom } from 'jotai';

export const DEFAULT_PANEL = 'conversations';

/** Not `side:active-panel`: an earlier version kept that one, and older tabs may still. */
export const ACTIVE_PANEL_KEY = 'side:panel';

export function readStoredPanel(): string {
  try {
    return localStorage.getItem(ACTIVE_PANEL_KEY) || DEFAULT_PANEL;
  } catch {
    return DEFAULT_PANEL;
  }
}

const chosenPanelAtom = atom<string | null>(null);

/**
 * The panel last chosen on this device, so a reload lands where the user was. Read from
 * storage until something is chosen in this document; a deep link (`?panel=`) sets it like
 * a click does, so it wins over the stored value.
 */
export const activePanelAtom = atom(
  (get) => get(chosenPanelAtom) ?? readStoredPanel(),
  (_get, set, next: string) => {
    set(chosenPanelAtom, next);
    try {
      localStorage.setItem(ACTIVE_PANEL_KEY, next);
    } catch {
      /* storage refused: the choice still holds for this document */
    }
  },
);

/**
 * A section holding unsaved input. The side panel keeps it mounted, hidden, while another section
 * is shown, so coming back finds the input where it was left.
 */
export const retainedPanelAtom = atom<string | null>(null);

interface ActivePanelContextType {
  active: string;
  setActive: (id: string) => void;
}

const ActivePanelContext = createContext<ActivePanelContextType | undefined>(undefined);

export function ActivePanelProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useAtom(activePanelAtom);

  const value = useMemo(() => ({ active, setActive }), [active, setActive]);

  return <ActivePanelContext.Provider value={value}>{children}</ActivePanelContext.Provider>;
}

export function useActivePanel() {
  const context = useContext(ActivePanelContext);
  if (context === undefined) {
    throw new Error('useActivePanel must be used within an ActivePanelProvider');
  }
  return context;
}

/** Returns `active` when it matches a known link, otherwise the first link's id. */
export function resolveActivePanel(active: string, links: { id: string }[]): string {
  if (links.length > 0 && links.some((l) => l.id === active)) {
    return active;
  }
  return links[0]?.id ?? active;
}
