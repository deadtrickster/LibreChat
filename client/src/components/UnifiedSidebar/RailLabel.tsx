import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** Long enough that a tap or a scroll of the rail never shows it. */
export const LONG_PRESS_MS = 450;
/** A finger that travels this far is scrolling the rail, not pressing. */
const MOVE_SLOP_PX = 10;
const PEEK_MS = 2500;

/**
 * The rail's width with the label row under each icon: a 64px column plus its padding. A touch
 * screen's icon-only buttons are 40px, in the same 52px rail as before.
 */
export const RAIL_LABELLED_WIDTH = 80;

/** The word under a rail icon. Wraps to two lines, never wider than the button; the button's
 *  own `nowrap` would cut it. */
export function RailText({ text }: { text: string }) {
  return (
    <span
      data-testid="rail-label"
      className="text-text-primary text-2xs line-clamp-2 w-full text-center leading-tight font-normal break-words hyphens-auto whitespace-normal"
    >
      {text}
    </span>
  );
}

type PeekHandlers = {
  onPointerDown: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onPointerLeave: () => void;
  onClickCapture: (e: React.MouseEvent<HTMLElement>) => void;
  onContextMenu: (e: React.MouseEvent<HTMLElement>) => void;
};

/**
 * A touch screen never hovers, so the rail's tooltips never show there. Holding an icon shows
 * its name beside it instead, and the click that ends the hold is swallowed so a press to read
 * the label does not also open the panel.
 */
export function useLongPressLabel(
  label: string,
  side: 'left' | 'right',
): { handlers: PeekHandlers; peek: React.ReactNode } {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);

  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    start.current = null;
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  useEffect(() => {
    if (rect == null) {
      return;
    }
    const hide = () => setRect(null);
    const t = window.setTimeout(hide, PEEK_MS);
    document.addEventListener('pointerdown', hide, true);
    window.addEventListener('scroll', hide, true);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('scroll', hide, true);
    };
  }, [rect]);

  const handlers: PeekHandlers = {
    onPointerDown: (e) => {
      if (e.pointerType === 'mouse') {
        return;
      }
      fired.current = false;
      cancel();
      const el = e.currentTarget;
      start.current = { x: e.clientX, y: e.clientY };
      timer.current = window.setTimeout(() => {
        fired.current = true;
        setRect(el.getBoundingClientRect());
      }, LONG_PRESS_MS);
    },
    onPointerMove: (e) => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > MOVE_SLOP_PX) {
        cancel();
      }
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onPointerLeave: cancel,
    onClickCapture: (e) => {
      if (fired.current) {
        fired.current = false;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    /** Android raises the context menu on a long press; the label is the answer to it here. */
    onContextMenu: (e) => {
      if (fired.current || timer.current !== undefined) {
        e.preventDefault();
      }
    },
  };

  const peek =
    rect == null
      ? null
      : createPortal(
          <div
            role="tooltip"
            data-testid="rail-label-peek"
            className="tooltip pointer-events-none fixed"
            style={{
              zIndex: 150,
              top: rect.top + rect.height / 2,
              transform: 'translateY(-50%)',
              left: side === 'right' ? rect.right + 8 : undefined,
              right: side === 'left' ? window.innerWidth - rect.left + 8 : undefined,
            }}
          >
            {label}
          </div>,
          document.body,
        );

  return { handlers, peek };
}
