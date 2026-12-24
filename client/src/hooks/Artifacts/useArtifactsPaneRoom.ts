import { useEffect, useRef } from 'react';
import { useRecoilValue } from 'recoil';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import store from '~/store';

/** Below this window width an open sidebar leaves the chat too narrow beside the docked pane. */
export const ARTIFACT_PANE_ROOM_WIDTH = 1600;

export const shouldFoldSidebarForPane = (expanded: boolean, windowWidth: number): boolean =>
  expanded && windowWidth < ARTIFACT_PANE_ROOM_WIDTH;

const isEditable = (element: Element | null): boolean =>
  element instanceof HTMLElement &&
  (element.isContentEditable || element.matches('input, textarea, select, [role="textbox"]'));

/** Menus stay mounted while hidden, so only one on screen counts as open. */
const isShown = (element: Element): boolean =>
  !element.closest('[hidden]') && element.getClientRects().length > 0;

/** Escape closes the pane unless something above it, or a field being typed in, owns the key. */
export const escapeClosesPane = (event: KeyboardEvent, doc: Document = document): boolean =>
  event.key === 'Escape' &&
  !event.defaultPrevented &&
  !isEditable(doc.activeElement) &&
  !Array.from(
    doc.querySelectorAll('[role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]'),
  ).some(isShown);

/**
 * While the docked pane is open the sidebar folds to give the chat its width back, and opens
 * again when the pane closes if this is what folded it. Escape closes the pane.
 */
export default function useArtifactsPaneRoom(active: boolean, onClose: () => void) {
  const expanded = useRecoilValue(store.sidebarExpanded);
  const { setSidebarOpen } = useSidebarToggle();
  const foldedRef = useRef(false);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) {
      return;
    }
    if (shouldFoldSidebarForPane(expandedRef.current, window.innerWidth)) {
      foldedRef.current = true;
      setSidebarOpen(false);
    }
    return () => {
      if (foldedRef.current) {
        foldedRef.current = false;
        setSidebarOpen(true);
      }
    };
  }, [active, setSidebarOpen]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (escapeClosesPane(event)) {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [active]);
}
