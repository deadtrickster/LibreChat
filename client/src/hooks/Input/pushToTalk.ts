import { useRecoilValue } from 'recoil';
import store from '~/store';

/** A press held at least this long is push-to-talk; a shorter one is a tap that toggles. */
export const HOLD_MS = 300;
/** Longest take, in seconds, before the recording stops by itself. */
export const MAX_TAKE_SECONDS = 60;

/** Unset keeps the take in the composer on every device: sending is the person's own act. */
export function resolveSendOnRelease(saved: boolean | null | undefined): boolean {
  return saved ?? false;
}

export function useSendOnRelease(): boolean {
  const saved = useRecoilValue(store.sendOnRelease);
  return resolveSendOnRelease(saved);
}
