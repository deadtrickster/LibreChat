/**
 * A notification's tap names a card: `?card=` in the address on a cold start, or a `letichat-open`
 * message (service worker) or `__letichatOpen` call (Android shell) while the app is already open.
 * Each becomes a dock request set before the route changes, so the chat is never drawn with
 * another card first, and the parameter leaves the address bar.
 */
import { useEffect, useLayoutEffect } from 'react';
import { flushSync } from 'react-dom';
import { useSetAtom } from 'jotai';
import { useLocation, useNavigate } from 'react-router-dom';
import { cardRequestAtom } from '~/components/Chat/Messages/Content/Card/state';
import type { CardRequest } from '~/components/Chat/Messages/Content/Card/model';
import { cardRequestFromUrl, withoutCardParam } from './cardLink';

declare global {
  interface Window {
    /** The Android shell's door for a tapped notification: true when the page took the url. */
    __letichatOpen?: (url: string) => boolean;
  }
}

const sameRequest = (a: CardRequest | null, b: CardRequest) =>
  a != null && a.conversationId === b.conversationId && a.reqId === b.reqId;

/** A url of this app, as a router path; null for another origin. */
export function appPath(url: string): string | null {
  try {
    const parsed = new URL(url, window.location.href);
    if (parsed.origin !== window.location.origin) {
      return null;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

export default function useCardLinks(): void {
  const location = useLocation();
  const navigate = useNavigate();
  const setRequest = useSetAtom(cardRequestAtom);

  const href = `${location.pathname}${location.search}${location.hash}`;
  const linked = cardRequestFromUrl(href, 0) != null;
  useLayoutEffect(() => {
    const request = cardRequestFromUrl(href, Date.now());
    if (request == null) {
      return;
    }
    /* A cold start already holds this request from the first render; keep its time. */
    setRequest((previous) => (sameRequest(previous, request) ? previous : request));
  }, [href, setRequest]);
  /* The router ignores a navigation from a layout effect on its first render. */
  useEffect(() => {
    if (linked) {
      navigate(withoutCardParam(href), { replace: true });
    }
  }, [linked, href, navigate]);

  useEffect(() => {
    const open = (url: string): boolean => {
      const path = appPath(url);
      if (path == null) {
        return false;
      }
      const request = cardRequestFromUrl(path, Date.now());
      if (request != null) {
        /* Committed before the route moves: the chat being left drops its dock in this task, so
         * no frame paints its card under the new address. */
        flushSync(() => setRequest(request));
      }
      const target = withoutCardParam(path);
      const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (target !== here) {
        navigate(target);
      }
      return true;
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; url?: unknown } | null;
      if (data?.type === 'letichat-open' && typeof data.url === 'string') {
        open(data.url);
      }
    };
    window.__letichatOpen = open;
    const worker = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    worker?.addEventListener('message', onMessage);
    return () => {
      if (window.__letichatOpen === open) {
        delete window.__letichatOpen;
      }
      worker?.removeEventListener('message', onMessage);
    };
  }, [navigate, setRequest]);
}
