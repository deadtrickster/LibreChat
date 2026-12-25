/**
 * A jitter buffer for streamed text. The first arrival shows at once, so nothing is added to the
 * time to first token. After that the text is released a little slower than it arrives, so a
 * short reserve builds up and is spent through a server stall instead of the text freezing.
 * The release speeds up as the reserve grows past its target, and `flush` shows everything.
 *
 * Lengths are UTF-16 code units of the full text; the pacer never cuts a surrogate pair or a
 * `letibot-*` fence, which is drawn whole.
 */

export type PacerConfig = {
  /** Share of the arrival rate released while the reserve is empty. */
  share: number;
  /** The reserve the release settles at, in ms of arrival. */
  targetMs: number;
  /** The reserve never grows past this: the excess is shown at once. */
  maxMs: number;
  /** The slowest release, in characters per second (about 17 tokens). */
  floorCps: number;
  /** The rate assumed before enough has arrived to measure one. */
  defaultCps: number;
  /** How far back the arrival rate is measured. */
  windowMs: number;
  /** The fastest release, as a multiple of the arrival rate. */
  maxFactor: number;
};

export const DEFAULT_PACER_CONFIG: PacerConfig = {
  share: 0.6,
  targetMs: 800,
  maxMs: 2500,
  floorCps: 68,
  defaultCps: 120,
  windowMs: 3000,
  maxFactor: 4,
};

type Arrival = { at: number; length: number };

const FALLBACK_START = '<!-- letibot:fallback:start -->';
const FALLBACK_END = '<!-- letibot:fallback:end -->';

/** The start of the last `letibot-*` fence line that opens before `end`, or -1. */
function lastFenceOpen(text: string, end: number): number {
  let open = text.lastIndexOf('```letibot', end - 1);
  while (open > 0 && text[open - 1] !== '\n') {
    open = text.lastIndexOf('```letibot', open - 1);
  }
  return open;
}

/** Moves a cut at `cut` out of a surrogate pair, a `letibot-*` fence and its fallback: past
 *  the block when it has fully arrived, before it while it is still arriving. */
export function fenceSafeCut(text: string, cut: number): number {
  let end = Math.max(0, Math.min(cut, text.length));
  if (end > 0 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end += 1;
    }
  }
  const open = lastFenceOpen(text, end);
  if (open !== -1) {
    const close = text.indexOf('\n```', open + 3);
    if (close === -1) {
      end = open;
    } else if (close + 4 > end) {
      end = close + 4;
      const next = text[end] === '\n' ? end + 1 : end;
      if (text.startsWith(FALLBACK_START, next)) {
        const fallbackClose = text.indexOf(FALLBACK_END, next);
        end = fallbackClose === -1 ? end : fallbackClose + FALLBACK_END.length;
      }
    }
  }
  const fallback = text.lastIndexOf(FALLBACK_START, end - 1);
  if (fallback !== -1) {
    const close = text.indexOf(FALLBACK_END, fallback);
    if (close === -1) {
      end = Math.min(end, fallback);
    } else if (close + FALLBACK_END.length > end) {
      end = close + FALLBACK_END.length;
    }
  }
  return Math.min(end, text.length);
}

export class StreamPacer {
  private readonly config: PacerConfig;
  private arrivals: Arrival[] = [];
  private target = 0;
  private shown = 0;
  private lastTick: number | null = null;

  constructor(config: Partial<PacerConfig> = {}) {
    this.config = { ...DEFAULT_PACER_CONFIG, ...config };
  }

  /** The full text has grown (or been replaced) to `length` at `now`. */
  arrive(length: number, now: number): void {
    if (length < this.shown) {
      // A rewrite that shortened the text: show what is there now.
      this.shown = length;
    }
    if (length === this.target) {
      return;
    }
    const first = this.target === 0 && this.shown === 0;
    this.target = length;
    this.arrivals.push({ at: now, length });
    const horizon = now - this.config.windowMs;
    while (this.arrivals.length > 2 && this.arrivals[1].at < horizon) {
      this.arrivals.shift();
    }
    if (first) {
      this.shown = length;
      this.lastTick = now;
    }
  }

  /** Characters per second arriving, over the measuring window up to `now`. */
  arrivalCps(now: number): number {
    if (this.arrivals.length < 2) {
      return this.config.defaultCps;
    }
    const oldest = this.arrivals[0];
    const span = Math.max(now - oldest.at, 400);
    const grown = this.target - oldest.length;
    if (grown <= 0) {
      return this.config.defaultCps;
    }
    return (grown * 1000) / span;
  }

  /** The reserve, in ms at the arrival rate. */
  backlogMs(now: number): number {
    return ((this.target - this.shown) * 1000) / this.arrivalCps(now);
  }

  /** Advances the release to `now` and answers the visible length (before fence rounding). */
  tick(now: number): number {
    const last = this.lastTick ?? now;
    this.lastTick = now;
    const dt = Math.max(0, Math.min(now - last, 250));
    if (this.shown >= this.target) {
      return this.target;
    }
    const { share, targetMs, maxMs, floorCps, maxFactor } = this.config;
    const arrival = this.arrivalCps(now);
    let backlog = ((this.target - this.shown) * 1000) / arrival;
    if (backlog > maxMs) {
      this.shown = this.target - (arrival * maxMs) / 1000;
      backlog = maxMs;
    }
    const factor = Math.min(maxFactor, share + (1 - share) * (backlog / targetMs));
    const rate = Math.max(floorCps, arrival * factor);
    this.shown = Math.min(this.target, this.shown + (rate * dt) / 1000);
    return Math.floor(this.shown);
  }

  /** Counts `length` as shown, for a cut that jumped past a fence. */
  skipTo(length: number): void {
    this.shown = Math.max(this.shown, Math.min(length, this.target));
  }

  /** Shows everything that has arrived. */
  flush(): number {
    this.shown = this.target;
    return this.target;
  }

  get done(): boolean {
    return this.shown >= this.target;
  }
}
