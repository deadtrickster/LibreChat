import { useEffect, useRef } from 'react';

/** The history state key an overlay's own entries carry. */
export const OVERLAY_STATE_KEY = 'lcOverlay';

type OverlayMark = { id: string; depth: number };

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
        return;
      }
      /* A navigation can land on top of an entry pushed here — the overlay closed by going
         somewhere rather than by Back — and that entry is a screen nobody saw. Step past it,
         so Back keeps walking what the person did see instead of stopping on a dead press. */
      if (mark?.id === id && mark.depth > 0 && (pushed.current ?? 0) === 0) {
        window.history.go(-mark.depth);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [id]);
}
