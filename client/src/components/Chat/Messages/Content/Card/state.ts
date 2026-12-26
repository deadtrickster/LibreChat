import { atom } from 'jotai';
import { initialCardRequest } from '~/components/Letibot/cardLink';
import type { CardRequest } from './model';

/**
 * The card line a message was clicked for, or a notification opened, waiting for its conversation's
 * dock to show it. The dock takes one request and clears it. A page opened from a notification
 * starts with its request, so the dock's first render already knows which card to wait for.
 */
export const cardRequestAtom = atom<CardRequest | null>(initialCardRequest());
