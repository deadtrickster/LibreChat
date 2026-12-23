import { atom } from 'jotai';

/**
 * Which room the panel is reading, and the thread inside it when one is open. `null` is the room
 * list; `peer` reads the `dm` room as one conversation with that seat. Not persisted: a room left
 * open hours ago is stale by the time the operator comes back.
 */
export type LetibotOpenRoom = { room: string; thread: number | null; peer?: string | null };

export const letibotOpenRoomAtom = atom<LetibotOpenRoom | null>(null);
