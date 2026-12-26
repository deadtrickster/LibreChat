import { useLayoutEffect } from 'react';
import type { LetichatTheme } from './registry';
import { dataUri } from './motifs';

const STRIP = '--letichat-strip';

/** Hands the look's edge strip to `decor.css`; the stock look clears it. */
export function useLetichatDecor(look: LetichatTheme | undefined) {
  const strip = look?.strip;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (strip) {
      root.style.setProperty(STRIP, `url("${dataUri(strip)}")`);
    } else {
      root.style.removeProperty(STRIP);
    }
    return () => {
      root.style.removeProperty(STRIP);
    };
  }, [strip]);
}
