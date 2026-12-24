import { useSyncExternalStore } from 'react';

/** Which cited page the side viewer shows; one viewer for the whole app. */
export type ViewerState = { cite: string; q?: string } | null;

let state: ViewerState = null;
const listeners = new Set<() => void>();

export const libraryViewer = {
  open(cite: string, q?: string) {
    state = { cite, q };
    listeners.forEach((l) => l());
  },
  close() {
    state = null;
    listeners.forEach((l) => l());
  },
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  },
};

export const useLibraryViewer = () =>
  useSyncExternalStore(libraryViewer.subscribe, libraryViewer.get, libraryViewer.get);
