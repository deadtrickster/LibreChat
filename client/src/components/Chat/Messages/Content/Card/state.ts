import { atom } from 'jotai';
import type { CardRequest } from './model';

/**
 * The card line a message was clicked for, waiting for its conversation's dock to show it. The dock
 * takes one request and clears it.
 */
export const cardRequestAtom = atom<CardRequest | null>(null);
