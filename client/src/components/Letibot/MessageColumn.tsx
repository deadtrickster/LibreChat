import { useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

type Inset = { left: number; right: number };

/** The content box of the chat's message rows, read off the row itself. */
function messageColumn(from: HTMLElement): { left: number; right: number } | null {
  for (let node = from.parentElement; node; node = node.parentElement) {
    const row = node.querySelector<HTMLElement>('.message-render');
    if (row) {
      const rect = row.getBoundingClientRect();
      const style = getComputedStyle(row);
      return {
        left: rect.left + parseFloat(style.paddingLeft),
        right: rect.right - parseFloat(style.paddingRight),
      };
    }
  }
  return null;
}

/**
 * Lays its children on the message column's edges rather than the composer's. The two columns
 * are sized by different rules (a scrollbar gutter, a phone's full-width composer), so the edges
 * are measured, not restated: a pinned notice and the status row line up with the turn above them.
 */
export default function MessageColumn({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [inset, setInset] = useState<Inset>({ left: 0, right: 0 });

  const observer = useRef<ResizeObserver | null>(null);
  const watched = useRef<Element | null>(null);

  const measure = () => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent) {
      return;
    }
    const column = messageColumn(el);
    const box = parent.getBoundingClientRect();
    const next =
      column == null || column.right <= column.left
        ? { left: 0, right: 0 }
        : { left: Math.round(column.left - box.left), right: Math.round(box.right - column.right) };
    setInset((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
    /* The column these rows share also holds the composer, which reads the same edges. */
    parent.style.setProperty('--message-column-left', `${next.left}px`);
    parent.style.setProperty('--message-column-right', `${next.right}px`);
  };

  useLayoutEffect(() => {
    const parent = ref.current?.parentElement;
    if (typeof ResizeObserver !== 'undefined') {
      observer.current = new ResizeObserver(() => measure());
    }
    if (parent && observer.current) {
      observer.current.observe(parent);
    }
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => {
      observer.current?.disconnect();
      observer.current = null;
      watched.current = null;
      window.removeEventListener('resize', onResize);
    };
  }, []);

  /* The transcript mounts after the composer: each render looks for it, and watches it once found. */
  useLayoutEffect(() => {
    const rows = document.querySelector('[data-testid="screenshot-target"]');
    if (rows && rows !== watched.current && observer.current) {
      if (watched.current) {
        observer.current.unobserve(watched.current);
      }
      observer.current.observe(rows);
      watched.current = rows;
    }
    measure();
  });

  return (
    <div
      ref={ref}
      data-testid="letibot-message-column"
      style={
        {
          '--message-column-left': `${inset.left}px`,
          '--message-column-right': `${inset.right}px`,
        } as CSSProperties
      }
      className="mr-(--message-column-right) ml-(--message-column-left) flex min-w-0 flex-col"
    >
      {children}
    </div>
  );
}
