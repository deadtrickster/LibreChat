import { useEffect } from 'react';
import type { RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const STEPS: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/**
 * A TV remote sends arrow keys and a WebView does not always move focus with them, so the arrows
 * step through the page's controls in order. Inside a form field the arrows keep their own meaning.
 */
export default function useDpadFocus(ref: RefObject<HTMLElement>) {
  useEffect(() => {
    const root = ref.current;
    if (!root) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      const step = STEPS[e.key] ?? 0;
      const target = e.target as HTMLElement | null;
      if (step === 0 || e.defaultPrevented || target?.closest('input, textarea, select')) {
        return;
      }
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
        (el) => el.offsetParent !== null,
      );
      if (items.length === 0) {
        return;
      }
      const at = items.indexOf(document.activeElement as HTMLElement);
      const next = at < 0 ? 0 : (at + step + items.length) % items.length;
      items[next].focus();
      e.preventDefault();
    };
    root.addEventListener('keydown', onKey);
    const outside = (e: KeyboardEvent) => {
      if (document.activeElement === document.body && e.key.startsWith('Arrow')) {
        root.querySelector<HTMLElement>(FOCUSABLE)?.focus();
        e.preventDefault();
      }
    };
    document.addEventListener('keydown', outside);
    return () => {
      root.removeEventListener('keydown', onKey);
      document.removeEventListener('keydown', outside);
    };
  }, [ref]);
}
