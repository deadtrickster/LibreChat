import { globalAudioId } from '~/common';

/** One voice plays at a time: the playback a message starts stops the one already running. */
type ActiveSpeech = { token: symbol; stop: () => void };

let active: ActiveSpeech | null = null;
const stopListeners = new Set<() => void>();

export function claimActiveSpeech(token: symbol, stop: () => void): void {
  if (active != null && active.token !== token) {
    active.stop();
  }
  active = { token, stop };
}

export function releaseActiveSpeech(token: symbol): void {
  if (active?.token === token) {
    active = null;
  }
}

/** Also called by `stopAllSpeech`, for playback that has not claimed yet (a fetch in flight). */
export function onStopAllSpeech(listener: () => void): () => void {
  stopListeners.add(listener);
  return () => stopListeners.delete(listener);
}

/** A person started to talk or type: every voice stops. */
export function stopAllSpeech(): void {
  const current = active;
  active = null;
  current?.stop();
  for (const listener of stopListeners) {
    listener();
  }
  if (typeof document !== 'undefined') {
    const automatic = document.getElementById(globalAudioId) as HTMLAudioElement | null;
    automatic?.pause();
  }
}
