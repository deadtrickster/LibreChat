import { atomWithStorage, createJSONStorage } from 'jotai/utils';

/**
 * Which room the panel is reading, and the thread inside it when one is open. `null` is the room
 * list; `peer` reads the `dm` room as one conversation with that seat. Kept for the tab only, so a
 * reload returns to the room while a fresh launch, hours later, starts on the list.
 */
export type LetibotOpenRoom = { room: string; thread: number | null; peer?: string | null };

export const OPEN_ROOM_KEY = 'letibot:open-room';

export const letibotOpenRoomAtom = atomWithStorage<LetibotOpenRoom | null>(
  OPEN_ROOM_KEY,
  null,
  createJSONStorage<LetibotOpenRoom | null>(() => sessionStorage),
  { getOnInit: true },
);
