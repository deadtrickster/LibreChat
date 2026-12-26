/** A conversation's dock put away as a pill is remembered on this browser only. */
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

/** Folded when the reader folded it, open when they opened it, else `byDefault`. */
export function isLetibotCardsCollapsed(conversationId: string, byDefault = false): boolean {
  try {
    const value = window.localStorage.getItem(letibotCardsCollapsedKey(conversationId));
    return value == null ? byDefault : value === '1';
  } catch {
    return byDefault;
  }
}

/** Back to the screen's default: folded on a short screen, open elsewhere. */
export function forgetLetibotCardsCollapsed(conversationId: string): void {
  try {
    window.localStorage.removeItem(letibotCardsCollapsedKey(conversationId));
  } catch {
    /* a browser that refuses storage keeps the dock as it is */
  }
}

/** Both choices are kept: a dock opened by hand stays open where the default would fold it. */
export function setLetibotCardsCollapsed(conversationId: string, collapsed: boolean): void {
  try {
    window.localStorage.setItem(letibotCardsCollapsedKey(conversationId), collapsed ? '1' : '0');
  } catch {
    /* a browser that refuses storage keeps the dock as it is */
  }
}
