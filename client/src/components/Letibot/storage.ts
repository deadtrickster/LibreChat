/** A conversation's dock collapsed to its pill is remembered on this browser only. */
const HIDDEN_PREFIX = 'letibot-cards-hidden:';
/** A conversation's dock folded to one line is remembered the same way. */
const COLLAPSED_PREFIX = 'letibot-cards-collapsed:';

const readFlag = (key: string): boolean => {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};

const writeFlag = (key: string, on: boolean): void => {
  try {
    if (on) {
      window.localStorage.setItem(key, '1');
    } else {
      window.localStorage.removeItem(key);
    }
  } catch {
    /* a browser that refuses storage keeps the dock as it is */
  }
};

export const letibotCardsHiddenKey = (conversationId: string): string =>
  `${HIDDEN_PREFIX}${conversationId}`;

export function isLetibotCardsHidden(conversationId: string): boolean {
  return readFlag(letibotCardsHiddenKey(conversationId));
}

export function setLetibotCardsHidden(conversationId: string, hidden: boolean): void {
  writeFlag(letibotCardsHiddenKey(conversationId), hidden);
}

export const letibotCardsCollapsedKey = (conversationId: string): string =>
  `${COLLAPSED_PREFIX}${conversationId}`;

export function isLetibotCardsCollapsed(conversationId: string): boolean {
  return readFlag(letibotCardsCollapsedKey(conversationId));
}

export function setLetibotCardsCollapsed(conversationId: string, collapsed: boolean): void {
  writeFlag(letibotCardsCollapsedKey(conversationId), collapsed);
}
