import { atomWithStorage, createJSONStorage } from 'jotai/utils';
import type { LetibotPackageStarted } from '~/data-provider/Letibot/projects';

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

/**
 * The package last started from each project's page, shown until dismissed. Outside the page so a
 * phone's drawer, closed on the opened session, finds the branch again when it opens.
 */
export const letibotStartedPackagesAtom = atomWithStorage<Record<string, LetibotPackageStarted>>(
  'letibot:started-packages',
  {},
  createJSONStorage<Record<string, LetibotPackageStarted>>(() => sessionStorage),
  { getOnInit: true },
);
