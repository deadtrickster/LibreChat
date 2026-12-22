import { atom } from 'jotai';

/**
 * Which room the panel is reading, and the thread inside it when one is open. `null` is the room
 * list. Deliberately not persisted: a room left open hours ago is stale by the time the operator
 * comes back, and the list is what they want then.
 */
export type LetibotOpenRoom = { room: string; thread: number | null };

export const letibotOpenRoomAtom = atom<LetibotOpenRoom | null>(null);
