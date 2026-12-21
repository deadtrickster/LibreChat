import { atom } from 'jotai';
import type { LetibotOpenCards } from 'librechat-data-provider';

/**
 * The user's open letibot cards, kept current by `LetibotCardsLayer` (the one query, the event
 * stream, the window focus and the interval) for the sidebar badge and the tab title to read.
 */
export const letibotOpenCardsAtom = atom<LetibotOpenCards>({ total: 0, conversations: [] });
