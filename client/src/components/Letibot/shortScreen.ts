import { useEffect, useState } from 'react';

/** A phone held sideways: the chat keeps one row above the composer and floats nothing on it. */
export const SHORT_SCREEN = '(max-height: 500px)';

function shortScreenQuery(): MediaQueryList | null {
  try {
    return window.matchMedia?.(SHORT_SCREEN) ?? null;
  } catch {
    return null;
  }
}

export function useShortScreen(): boolean {
  const [short, setShort] = useState(() => shortScreenQuery()?.matches ?? false);
  useEffect(() => {
    const query = shortScreenQuery();
    if (query == null) {
      return;
    }
    const update = () => setShort(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return short;
}
