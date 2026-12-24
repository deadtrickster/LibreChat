import { atom } from 'jotai';

/**
 * Which seat's board the panel is showing; `null` is the roster. Deliberately not persisted: a
 * seat left open hours ago is stale by the time the operator comes back, and the list is what
 * they want then.
 */
export const letibotOpenSeatAtom = atom<string | null>(null);
