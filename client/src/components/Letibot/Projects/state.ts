import { atomWithStorage, createJSONStorage } from 'jotai/utils';

/** The project the panel shows; `null` is the list. Kept for the tab, like the open room. */
export const letibotOpenProjectAtom = atomWithStorage<string | null>(
  'letibot:open-project',
  null,
  createJSONStorage<string | null>(() => sessionStorage),
  { getOnInit: true },
);

/** Pinned project names, kept on this device. */
export const letibotPinnedProjectsAtom = atomWithStorage<string[]>(
  'letibot:pinned-projects',
  [],
  undefined,
  { getOnInit: true },
);
