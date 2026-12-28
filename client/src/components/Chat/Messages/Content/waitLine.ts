import { ContentTypes } from 'librechat-data-provider';
import { hasPendingApprovalInPart } from '@librechat/chat';
import type {
  LetibotPrefill,
  LetibotProgress,
  TMessageContentParts,
} from 'librechat-data-provider';

/** What a quiet live reply is doing, as the wait line words it. */
export type WaitPhase =
  | { kind: 'model' }
  | { kind: 'queued'; ahead: number | null }
  | { kind: 'seat' }
  | { kind: 'prefill'; percent: number; leftS: number | null; estimated: boolean }
  | { kind: 'thinking' }
  | { kind: 'tool'; name: string }
  | { kind: 'writing' }
  | { kind: 'working' }
  /** A card or an approval waits on the person: the card says so, the line says nothing. */
  | { kind: 'card' };

function hasText(part: TMessageContentParts): boolean {
  if (part.type !== ContentTypes.TEXT) {
    return false;
  }
  const text = typeof part.text === 'string' ? part.text : part.text?.value;
  return typeof text === 'string' && text.trim() !== '';
}

function toolName(part: TMessageContentParts): string | null {
  if (part.type !== ContentTypes.TOOL_CALL) {
    return null;
  }
  const call = part[ContentTypes.TOOL_CALL] as {
    name?: string;
    output?: unknown;
    function?: { name?: string; output?: unknown };
  };
  const output = call.output ?? call.function?.output;
  if (output != null && output !== '') {
    return null;
  }
  return call.name ?? call.function?.name ?? '';
}

/** A rate needs this much measured reading before it predicts anything. */
export const MIN_RATE_MS = 1000;
/** A phase this close to the turn's start reads the same as the turn's clock. */
const PHASE_AFTER_TURN_MS = 1000;
/** A prediction past this is noise, not a time anybody should plan by. */
export const MAX_LEFT_S = 3600;

/** Seconds of prompt left at the measured rate; null until a rate is measured or when absurd. */
export function prefillLeftS(prefill: LetibotPrefill): number | null {
  const done = prefill.processed - prefill.cache;
  if (prefill.time_ms < MIN_RATE_MS || done <= 0 || prefill.processed >= prefill.total) {
    return null;
  }
  const left = Math.max(
    1,
    Math.round((prefill.total - prefill.processed) / (done / prefill.time_ms) / 1000),
  );
  return left > MAX_LEFT_S ? null : left;
}

/**
 * When the shown phase began, or null when it adds nothing beside the turn's own clock: head-api
 * may name a start before this turn (a long session's first round), which is not this wait.
 */
export function phaseSince(
  sinceMs: number | null | undefined,
  turnStart: number | null | undefined,
  now: number,
): number | null {
  if (sinceMs == null || turnStart == null || sinceMs > now) {
    return null;
  }
  return sinceMs >= turnStart + PHASE_AFTER_TURN_MS ? sinceMs : null;
}

/** Changes whenever the reply on screen does: text grows, a part lands, a tool call ends. */
export function contentSignature(
  content: Array<TMessageContentParts | undefined> | undefined,
): string {
  let size = 0;
  let parts = 0;
  let ended = 0;
  for (const part of content ?? []) {
    if (part == null) {
      continue;
    }
    parts += 1;
    const value =
      (part as { text?: unknown; think?: unknown }).text ?? (part as { think?: unknown }).think;
    const text =
      typeof value === 'string' ? value : (value as { value?: unknown } | undefined)?.value;
    size += typeof text === 'string' ? text.length : 0;
    if (part.type === ContentTypes.TOOL_CALL && toolName(part) == null) {
      ended += 1;
    }
  }
  return `${parts}:${size}:${ended}`;
}

/** The phase head-api reports, worded; null when it reports none. */
export function serverPhase(progress: LetibotProgress | null | undefined): WaitPhase | null {
  if (progress == null) {
    return null;
  }
  switch (progress.phase) {
    case 'queued':
      return { kind: 'queued', ahead: progress.ahead };
    case 'seat':
      return { kind: 'seat' };
    case 'prefill': {
      const prefill = progress.prefill;
      if (prefill == null) {
        return { kind: 'prefill', percent: 0, leftS: null, estimated: true };
      }
      const percent = Math.min(99, Math.floor((prefill.processed / prefill.total) * 100));
      return {
        kind: 'prefill',
        percent,
        leftS: prefillLeftS(prefill),
        estimated: prefill.estimated,
      };
    }
    case 'thinking':
      return { kind: 'thinking' };
    case 'tool':
      return { kind: 'tool', name: progress.tool?.label ?? progress.tool?.name ?? '' };
    case 'writing':
      return { kind: 'writing' };
    default:
      return null;
  }
}

/** The phase read off the reply itself, for a chat whose server reports none. */
export function contentPhase(
  content: Array<TMessageContentParts | undefined> | undefined,
): WaitPhase {
  const parts = (content ?? []).filter((part): part is TMessageContentParts => part != null);
  const last = parts[parts.length - 1];
  if (last == null) {
    return { kind: 'model' };
  }
  if (
    hasPendingApprovalInPart(last) ||
    (last.type as string) === 'card' ||
    (last.type === ContentTypes.TOOL_CALL && toolName(last) === 'ask_user_question')
  ) {
    return { kind: 'card' };
  }
  if (last.type === ContentTypes.THINK) {
    return { kind: 'thinking' };
  }
  const tool = toolName(last);
  if (tool != null) {
    return { kind: 'tool', name: tool };
  }
  if (!parts.some((part) => hasText(part) || part.type !== ContentTypes.TEXT)) {
    return { kind: 'model' };
  }
  return { kind: 'working' };
}

/** `12 s`, `1 min 05 s`. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) {
    return `${total} s`;
  }
  const minutes = Math.floor(total / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return `${minutes} min ${seconds} s`;
}
