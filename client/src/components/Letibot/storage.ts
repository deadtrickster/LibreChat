/** A conversation's dock collapsed to its pill is remembered on this browser only. */
const HIDDEN_PREFIX = 'letibot-cards-hidden:';

export const letibotCardsHiddenKey = (conversationId: string): string =>
  `${HIDDEN_PREFIX}${conversationId}`;

export function isLetibotCardsHidden(conversationId: string): boolean {
  try {
    return window.localStorage.getItem(letibotCardsHiddenKey(conversationId)) === '1';
  } catch {
    return false;
  }
}

export function setLetibotCardsHidden(conversationId: string, hidden: boolean): void {
  try {
    if (hidden) {
      window.localStorage.setItem(letibotCardsHiddenKey(conversationId), '1');
    } else {
      window.localStorage.removeItem(letibotCardsHiddenKey(conversationId));
    }
  } catch {
    /* a browser that refuses storage keeps the dock as it is */
  }
}
