/**
 * A notification names its card in the url it opens: `/c/<conversationId>?card=<reqId>`. The dock
 * reads that as a request for the card, the same request a clicked card line makes, and the
 * parameter leaves the address bar once it is taken.
 */
import type { CardRequest } from '~/components/Chat/Messages/Content/Card/model';

export const CARD_LINK_PARAM = 'card';

/** How long a linked card is waited for: head-api may list it a moment after the push. */
export const CARD_LINK_PATIENCE_MS = 8_000;

const CHAT_PATH = /^\/c\/([^/]+)\/?$/;

function parse(href: string): URL | null {
  try {
    return new URL(href, 'http://letichat.invalid');
  } catch {
    return null;
  }
}

/** The card a url asks for, as a dock request made at `at`; null when it names no card. */
export function cardRequestFromUrl(href: string, at: number): CardRequest | null {
  const url = parse(href);
  const reqId = url?.searchParams.get(CARD_LINK_PARAM)?.trim() ?? '';
  const match = url ? CHAT_PATH.exec(url.pathname) : null;
  if (!url || !match || reqId === '') {
    return null;
  }
  return {
    conversationId: decodeURIComponent(match[1]),
    at,
    reqId,
    kind: 'question',
    title: '',
    body: '',
    patientUntil: at + CARD_LINK_PATIENCE_MS,
  };
}

/** The same address without the card parameter: path, the remaining query, and the hash. */
export function withoutCardParam(href: string): string {
  const url = parse(href);
  if (!url) {
    return href;
  }
  url.searchParams.delete(CARD_LINK_PARAM);
  const query = url.searchParams.toString();
  return `${url.pathname}${query ? `?${query}` : ''}${url.hash}`;
}

/** The request the page was opened with, read once before the first render. */
export function initialCardRequest(): CardRequest | null {
  if (typeof window === 'undefined' || !window.location) {
    return null;
  }
  return cardRequestFromUrl(window.location.href, Date.now());
}
