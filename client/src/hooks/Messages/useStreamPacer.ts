import { useEffect, useReducer, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { StreamPacer, fenceSafeCut } from '@librechat/chat';
import { steadyStreamingAtom } from '~/store/steadyStreaming';

/** The shortest time between two visible steps: a markdown re-render per frame buys nothing. */
const EMIT_MS = 32;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const pageVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

/** Whether the page is in sight; a hidden tab gets no frames, so its text is shown as it comes. */
function usePageVisible(): boolean {
  const [visible, setVisible] = useState(pageVisible);
  useEffect(() => {
    const onChange = () => setVisible(pageVisible());
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia(REDUCED_MOTION).matches;

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') {
      return;
    }
    const query = window.matchMedia(REDUCED_MOTION);
    const onChange = () => setReduced(query.matches);
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}

/** Whether steady streaming may run on this device: the setting is on, motion is welcome and
 *  the page is in sight. */
export function useSteadyStreaming(): boolean {
  const enabled = useAtomValue(steadyStreamingAtom);
  const reducedMotion = useReducedMotion();
  const visible = usePageVisible();
  return enabled && !reducedMotion && visible;
}

type PacerState = {
  pacer: StreamPacer | null;
  visible: number;
  frame: number | null;
  lastEmit: number;
};

/**
 * The part of `text` to draw. While `active`, the text is released through a jitter buffer
 * (see `StreamPacer`); the moment `active` drops, the whole text shows.
 */
export default function useStreamPacer(text: string, active: boolean): string {
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const state = useRef<PacerState>({ pacer: null, visible: 0, frame: null, lastEmit: 0 });
  const textRef = useRef(text);
  textRef.current = text;
  const s = state.current;

  if (!active) {
    s.pacer = null;
    s.visible = text.length;
  } else {
    if (s.pacer == null) {
      s.pacer = new StreamPacer();
      s.visible = 0;
    }
    s.pacer.arrive(text.length, now());
    if (s.visible === 0 || text.length < s.visible) {
      s.visible = fenceSafeCut(text, s.pacer.tick(now()));
    }
  }

  useEffect(() => {
    const current = state.current;
    if (!active || current.pacer == null || current.frame != null || current.pacer.done) {
      return;
    }
    const step = (at: number) => {
      const pacer = current.pacer;
      if (pacer == null) {
        current.frame = null;
        return;
      }
      const full = textRef.current;
      const cut = fenceSafeCut(full, pacer.tick(at));
      pacer.skipTo(cut);
      if (cut > current.visible && at - current.lastEmit >= EMIT_MS) {
        current.visible = cut;
        current.lastEmit = at;
        rerender();
      }
      if (pacer.done && current.visible >= full.length) {
        current.frame = null;
        return;
      }
      current.frame = requestAnimationFrame(step);
    };
    current.frame = requestAnimationFrame(step);
  }, [active, text]);

  useEffect(
    () => () => {
      const current = state.current;
      if (current.frame != null) {
        cancelAnimationFrame(current.frame);
        current.frame = null;
      }
    },
    [],
  );

  useEffect(() => {
    const current = state.current;
    if (!active && current.frame != null) {
      cancelAnimationFrame(current.frame);
      current.frame = null;
    }
  }, [active]);

  return active ? text.slice(0, s.visible) : text;
}
