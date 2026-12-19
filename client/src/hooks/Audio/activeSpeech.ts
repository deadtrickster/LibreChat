/** One message reads aloud at a time: the playback a message starts stops the one already running. */
type ActiveSpeech = { token: symbol; stop: () => void };

let active: ActiveSpeech | null = null;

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
