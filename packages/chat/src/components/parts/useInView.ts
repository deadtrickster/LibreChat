import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

/**
 * True once the element has come within `rootMargin` of the viewport, and then
 * never false again: a picture, a clip or a model's bytes are fetched for a row
 * the reader has actually reached, and what is already on screen is never torn
 * down. An engine without the observer (jsdom, an old webview) reads as in view.
 */
export function useInView<T extends Element>(rootMargin = '300px'): [RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    if (typeof IntersectionObserver !== 'function') {
      setInView(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInView(true);
          observer.disconnect();
        }
      },
      { rootMargin },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [rootMargin]);

  return [ref, inView];
}
