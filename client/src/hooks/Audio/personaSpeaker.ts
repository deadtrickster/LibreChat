import { dataService, getClientLimit } from 'librechat-data-provider';
import type { TPersonaVoices } from 'librechat-data-provider';
import { personaVoiceForText } from '~/utils/personaVoice';
import { claimActiveSpeech, releaseActiveSpeech, onStopAllSpeech } from './activeSpeech';
import { MediaSourceAppender } from './MediaSourceAppender';
import { nextSpeechCut } from './speechSentences';

/** What a persona said so far: called again as the text grows, last with `done`. */
export type PersonaSpeech = {
  messageId: string;
  text: string;
  done: boolean;
  voices?: TPersonaVoices | null;
  /** The app voice, for languages the persona has no voice for. */
  fallbackVoice: string;
};

/** Plays one utterance: audio pieces in order, then `end` once nothing more comes. */
export interface SpeechPlayback {
  append(chunk: ArrayBuffer): void;
  pieceDone(): void;
  end(): void;
  stop(): void;
  onEnded: () => void;
}

export type SpeakerDeps = {
  fetchSpeech: (text: string, voice: string, signal: AbortSignal) => Promise<Response>;
  createPlayback: () => SpeechPlayback;
};

type Utterance = PersonaSpeech & { sent: number; started: boolean; fetching: boolean };

/**
 * Speaks persona messages one at a time, in arrival order. A finished message goes to the speech
 * server whole; a streamed one starts at its first whole sentence and sends the rest as more
 * sentences complete. A stopped message stays silent even if its stream continues.
 */
export class PersonaSpeaker {
  private readonly deps: SpeakerDeps;
  private readonly token = Symbol('persona-speaker');
  private readonly silenced = new Set<string>();
  private queue: Utterance[] = [];
  private current: Utterance | null = null;
  private playback: SpeechPlayback | null = null;
  private controller: AbortController | null = null;

  constructor(deps: SpeakerDeps) {
    this.deps = deps;
  }

  get speakingId(): string | null {
    return this.current?.messageId ?? null;
  }

  update(speech: PersonaSpeech): void {
    if (this.silenced.has(speech.messageId)) {
      return;
    }
    const known =
      this.current?.messageId === speech.messageId
        ? this.current
        : this.queue.find((u) => u.messageId === speech.messageId);
    if (known) {
      if (speech.text.length >= known.text.length || speech.done) {
        known.text = speech.text;
      }
      known.done = known.done || speech.done;
      known.voices = speech.voices ?? known.voices;
      if (known === this.current) {
        this.pump();
      }
      return;
    }
    this.queue.push({ ...speech, sent: 0, started: false, fetching: false });
    if (!this.current) {
      this.next();
    }
  }

  /** Silences everything: the message playing, the queue, and the rest of their streams. */
  stop(): void {
    for (const u of [this.current, ...this.queue]) {
      if (u) {
        this.silenced.add(u.messageId);
      }
    }
    this.queue = [];
    this.halt();
  }

  private halt() {
    this.controller?.abort();
    this.controller = null;
    this.playback?.stop();
    this.playback = null;
    this.current = null;
    releaseActiveSpeech(this.token);
  }

  private next() {
    this.halt();
    const u = this.queue.shift();
    if (!u) {
      return;
    }
    this.current = u;
    this.controller = new AbortController();
    this.pump();
  }

  private finish(u: Utterance) {
    if (this.current !== u) {
      return;
    }
    this.silenced.add(u.messageId);
    this.next();
  }

  private pump() {
    const u = this.current;
    if (!u || u.fetching) {
      return;
    }
    const cut = nextSpeechCut(u.text, u.sent, u.done, !u.started);
    const piece = u.text.slice(u.sent, cut).trim();
    u.sent = Math.max(u.sent, cut);
    if (!piece) {
      if (u.done && u.sent >= u.text.length) {
        if (this.playback) {
          this.playback.end();
        } else {
          this.finish(u);
        }
      }
      return;
    }
    if (!this.playback) {
      claimActiveSpeech(this.token, () => this.stop());
      this.playback = this.deps.createPlayback();
      this.playback.onEnded = () => this.finish(u);
    }
    u.started = true;
    u.fetching = true;
    void this.speakPiece(u, piece);
  }

  private async speakPiece(u: Utterance, piece: string) {
    const controller = this.controller;
    const playback = this.playback;
    const live = () => this.current === u && this.controller === controller && !!controller;
    if (!controller || !playback) {
      return;
    }
    const voice = personaVoiceForText(u.voices, piece, u.fallbackVoice);
    try {
      const response = await this.deps.fetchSpeech(piece, voice, controller.signal);
      if (!response.ok || !response.body) {
        throw new Error(`speech request failed: ${response.status}`);
      }
      const reader = response.body.getReader();
      try {
        while (live()) {
          const { value, done } = await reader.read();
          if (done || !live()) {
            break;
          }
          if (value?.byteLength) {
            playback.append(new Uint8Array(value).buffer as ArrayBuffer);
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (!live()) {
        return;
      }
      playback.pieceDone();
      u.fetching = false;
      this.pump();
    } catch {
      if (live()) {
        this.finish(u);
      }
    }
  }
}

/** `play()` rejects when autoplay is refused, and returns nothing in old browsers and jsdom. */
function play(audio: HTMLAudioElement): Promise<void> {
  try {
    return Promise.resolve(audio.play());
  } catch (error) {
    return Promise.reject(error);
  }
}

/** Streams pieces into one MediaSource, so the next piece plays without a gap. */
export class MediaSourcePlayback implements SpeechPlayback {
  onEnded: () => void = () => undefined;
  private readonly source = new MediaSourceAppender('audio/mpeg');
  private readonly audio: HTMLAudioElement;
  private stopped = false;

  constructor(audio: HTMLAudioElement, rate?: number | null) {
    this.audio = audio;
    const ended = () => {
      if (!this.stopped) {
        this.onEnded();
      }
    };
    audio.onended = ended;
    audio.onerror = ended;
    audio.src = this.source.mediaSourceUrl;
    if (rate != null && rate > 0) {
      audio.playbackRate = rate;
    }
    void play(audio).catch(() => this.onEnded());
  }

  append(chunk: ArrayBuffer) {
    this.source.addData(chunk);
  }

  pieceDone() {
    /* one continuous stream: pieces need no marker */
  }

  end() {
    this.source.close();
  }

  stop() {
    this.stopped = true;
    this.source.dispose();
    this.audio.onended = null;
    this.audio.onerror = null;
    this.audio.pause();
    URL.revokeObjectURL(this.audio.src);
    this.audio.removeAttribute('src');
  }
}

/** Without MediaSource (iPhone Safari): each piece plays as a whole file, one after another. */
export class BlobPlayback implements SpeechPlayback {
  onEnded: () => void = () => undefined;
  private readonly audio: HTMLAudioElement;
  private readonly rate?: number | null;
  private chunks: ArrayBuffer[] = [];
  private pieces: Blob[] = [];
  private playing = false;
  private ended = false;
  private stopped = false;

  constructor(audio: HTMLAudioElement, rate?: number | null) {
    this.audio = audio;
    this.rate = rate;
    audio.onended = () => this.playNext();
    audio.onerror = () => this.playNext();
  }

  append(chunk: ArrayBuffer) {
    this.chunks.push(chunk);
  }

  pieceDone() {
    if (this.chunks.length) {
      this.pieces.push(new Blob(this.chunks, { type: 'audio/mpeg' }));
      this.chunks = [];
    }
    if (!this.playing) {
      this.playNext();
    }
  }

  end() {
    this.ended = true;
    if (!this.playing) {
      this.playNext();
    }
  }

  stop() {
    this.stopped = true;
    this.audio.onended = null;
    this.audio.onerror = null;
    this.audio.pause();
    URL.revokeObjectURL(this.audio.src);
    this.audio.removeAttribute('src');
  }

  private playNext() {
    if (this.stopped) {
      return;
    }
    URL.revokeObjectURL(this.audio.src);
    const piece = this.pieces.shift();
    if (!piece) {
      this.playing = false;
      if (this.ended) {
        this.onEnded();
      }
      return;
    }
    this.playing = true;
    this.audio.src = URL.createObjectURL(piece);
    if (this.rate != null && this.rate > 0) {
      this.audio.playbackRate = this.rate;
    }
    void play(this.audio).catch(() => this.playNext());
  }
}

let sharedAudio: HTMLAudioElement | null = null;
let playbackRate: number | null = null;

/** One element for every persona utterance: once a tap has unlocked it, later plays may start
 *  without a gesture on mobile browsers. */
function audioElement(): HTMLAudioElement {
  sharedAudio ??= new Audio();
  return sharedAudio;
}

const SILENCE =
  'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';

/** Plays a silent clip from inside a user gesture, which mobile browsers require once. */
export function unlockPersonaAudio(): void {
  const audio = audioElement();
  if (audio.src) {
    return;
  }
  audio.src = SILENCE;
  void play(audio)
    .catch(() => undefined)
    .finally(() => {
      if (audio.src === SILENCE) {
        audio.removeAttribute('src');
      }
    });
}

export function setPersonaPlaybackRate(rate: number | null): void {
  playbackRate = rate;
}

function fetchSpeech(text: string, voice: string, signal: AbortSignal): Promise<Response> {
  const form = new FormData();
  form.append('input', text);
  form.append('voice', voice);
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), getClientLimit('ttsMs'));
  signal.addEventListener('abort', () => timeout.abort(), { once: true });
  return dataService.streamTextToSpeech(form, timeout.signal).finally(() => clearTimeout(timer));
}

function createPlayback(): SpeechPlayback {
  const audio = audioElement();
  const streaming = typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mpeg');
  return streaming
    ? new MediaSourcePlayback(audio, playbackRate)
    : new BlobPlayback(audio, playbackRate);
}

export const personaSpeaker = new PersonaSpeaker({ fetchSpeech, createPlayback });
onStopAllSpeech(() => personaSpeaker.stop());

/**
 * The one entry point for persona speech. Call it with a message's text so far, again as it grows,
 * and with `done` once complete; whole messages call it once with `done`.
 */
export function speakPersonaText(speech: PersonaSpeech): void {
  personaSpeaker.update(speech);
}
