import { useRecoilValue } from 'recoil';
import { useMediaQuery } from '@librechat/client';
import store from '~/store';

/** A press held at least this long is push-to-talk; a shorter one is a tap that toggles. */
export const HOLD_MS = 300;
/** Longest take, in seconds, before the recording stops by itself. */
export const MAX_TAKE_SECONDS = 60;

/** Unset means the device default: send on release on touch screens, keep the draft with a mouse. */
export function resolveSendOnRelease(saved: boolean | null | undefined, coarsePointer: boolean) {
  return saved ?? coarsePointer;
}

export function useCoarsePointer(): boolean {
  return useMediaQuery('(pointer: coarse)');
}

export function useSendOnRelease(): boolean {
  const saved = useRecoilValue(store.sendOnRelease);
  return resolveSendOnRelease(saved, useCoarsePointer());
}
