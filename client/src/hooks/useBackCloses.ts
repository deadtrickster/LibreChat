import { useEffect, useRef } from 'react';

/** The history state key an overlay's own entries carry. */
export const OVERLAY_STATE_KEY = 'lcOverlay';

type OverlayMark = { id: string; depth: number };

/**
 * Overlays that handed their entry to a navigation, by id. A drawer owns an entry so Back closes
 * it; a row tapped inside it is the screen the person chose, so the navigation takes that entry
 * (`replace`) instead of stacking above it. The hook must then not pull the entry back: popping
 * races the navigation, and when the conversation is already cached the navigation lands first and
 * the pop takes it away, leaving the person on the screen they were leaving.
 */
const yielding = new Set<string>();

/** Tell an overlay, by id, that this close goes somewhere and the entry is the navigation's. */
export function overlayYieldsEntry(id: string): void {
  yielding.add(id);
}

export function overlayMark(state: unknown): OverlayMark | null {
  const mark = (state as Record<string, unknown> | null)?.[OVERLAY_STATE_KEY];
  if (mark == null || typeof mark !== 'object') {
    return null;
  }
  const { id, depth } = mark as Partial<OverlayMark>;
  return typeof id === 'string' && typeof depth === 'number' ? { id, depth } : null;
}

/**
 * Gives an open sheet or panel one history entry per level, so Back closes it in place instead
 * of leaving the screen under it. Each entry copies the router's own state, so the router reads
 * the same location on every one. A level closed in the page takes its entries back off.
 */
export default function useBackCloses(id: string, depth: number, closeTo: (depth: number) => void) {
  /* A remount over its own entry (a panel switched away and back) adopts it, not a second. */
  const pushed = useRef<number | null>(null);
  if (pushed.current == null) {
    const mark = overlayMark(window.history.state);
    pushed.current = mark?.id === id ? Math.min(mark.depth, depth) : 0;
  }
  const closeRef = useRef(closeTo);
  closeRef.current = closeTo;

  useEffect(() => {
    const have = pushed.current ?? 0;
    if (depth > have) {
      /* Opening again: a handover left by a navigation that never came is stale. */
      yielding.delete(id);
      for (let level = have + 1; level <= depth; level += 1) {
        const base = (window.history.state as Record<string, unknown> | null) ?? {};
        window.history.pushState(
          { ...base, [OVERLAY_STATE_KEY]: { id, depth: level } },
          '',
          window.location.href,
        );
      }
      pushed.current = depth;
      return;
    }
    if (depth < have) {
      pushed.current = depth;
      if (yielding.delete(id)) {
        return;
      }
      const mark = overlayMark(window.history.state);
      if (mark?.id === id && mark.depth > depth) {
        window.history.go(depth - mark.depth);
      }
    }
  }, [id, depth]);

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const mark = overlayMark(event.state);
      const level = mark?.id === id ? mark.depth : 0;
      if (level < (pushed.current ?? 0)) {
        pushed.current = level;
        closeRef.current(level);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [id]);
}
