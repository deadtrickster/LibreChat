/**
 * Whether a seat can act, as head-api derives it from the coordinator's facts and the session's own
 * context. Presence is not capability: a seat that holds its connection may still be rate limited,
 * out of a provider or at the context wall. Every key is optional; an older head sends none and a
 * Claude Code seat has `state: null`.
 */
export type LetibotSeatCapability = {
  state?: string | null;
  can_act?: boolean | null;
  says?: string;
  until_ms?: number;
  error?: string;
  waiting_on?: string[];
  at_wall?: boolean;
  ctx?: { resident: number; window: number };
};

/** What the chip says, how loud it is, and whether there is a chip at all. */
export type CapabilityChip = {
  word:
    | 'working'
    | 'idle'
    | 'rate_limited'
    | 'provider_out'
    | 'at_wall'
    | 'waiting'
    | 'stopped'
    | 'unknown';
  /** `warn` for a seat that cannot act now; `quiet` otherwise. */
  tone: 'warn' | 'quiet' | 'busy';
  /** Minutes left on a rate limit, when the head said when it lifts. */
  minutesLeft?: number;
  /** What a waiting seat waits on, joined. */
  on?: string;
};

const STATE_WORD: Record<string, CapabilityChip['word']> = {
  in_turn: 'working',
  idle: 'idle',
  rate_limited: 'rate_limited',
  provider_error: 'provider_out',
  waiting: 'waiting',
  stopped: 'stopped',
  unknown: 'unknown',
};

/**
 * The chip a seat row shows, or null when the head derived nothing (an older head, a Claude Code
 * seat): that row keeps its presence alone. The wall wins over idle and working, because a seat at
 * its wall cannot take the next turn whatever the coordinator last saw it doing.
 */
export function capabilityChip(seat: LetibotSeatCapability, nowMs: number): CapabilityChip | null {
  const state = seat.state ?? null;
  if (state == null && seat.at_wall !== true) {
    return null;
  }
  if (seat.at_wall === true && (state == null || state === 'idle' || state === 'in_turn')) {
    return { word: 'at_wall', tone: 'warn' };
  }
  const word = STATE_WORD[state ?? ''] ?? 'unknown';
  const cannot = seat.can_act === false;
  let tone: CapabilityChip['tone'] = 'quiet';
  if (cannot || word === 'unknown' || word === 'stopped') {
    tone = 'warn';
  } else if (word === 'working' || word === 'waiting') {
    tone = 'busy';
  }
  const chip: CapabilityChip = { word, tone };
  if (word === 'rate_limited' && seat.until_ms != null && seat.until_ms > nowMs) {
    chip.minutesLeft = Math.max(1, Math.ceil((seat.until_ms - nowMs) / 60_000));
  }
  if (word === 'waiting' && (seat.waiting_on?.length ?? 0) > 0) {
    chip.on = (seat.waiting_on ?? []).join(', ');
  }
  return chip;
}

/** The longer sentence for a tooltip and a second line: the coordinator's own words first. */
export function capabilitySentence(seat: LetibotSeatCapability): string {
  const parts = [seat.says ?? ''];
  if (seat.error && !(seat.says ?? '').includes(seat.error)) {
    parts.push(seat.error);
  }
  if (seat.at_wall === true && seat.ctx != null && seat.ctx.window > 0) {
    parts.push(`${Math.round((seat.ctx.resident / seat.ctx.window) * 100)}% of the context window`);
  }
  return parts.filter((part) => part.trim() !== '').join(' - ');
}
