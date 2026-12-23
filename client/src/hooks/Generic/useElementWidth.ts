import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

/**
 * The element's laid-out width in CSS pixels, kept current as the layout changes. `0` until the
 * first read, so a caller that has not measured itself yet reads "unknown" rather than "narrow".
 * Read in a layout effect: the first paint is already the width the pane gives.
 */
export default function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const node = ref.current;
    if (node == null) {
      return;
    }
    const read = () => setWidth(node.getBoundingClientRect().width);
    read();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(read);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);

  return width;
}
