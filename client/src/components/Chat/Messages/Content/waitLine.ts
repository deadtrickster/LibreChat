import { ContentTypes } from 'librechat-data-provider';
import { hasPendingApprovalInPart } from '@librechat/chat';
import type { LetibotProgress, TMessageContentParts } from 'librechat-data-provider';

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
      const done = prefill.processed - prefill.cache;
      const rate = prefill.time_ms > 0 && done > 0 ? done / prefill.time_ms : 0;
      const leftS =
        rate > 0
          ? Math.max(1, Math.round((prefill.total - prefill.processed) / rate / 1000))
          : null;
      return { kind: 'prefill', percent, leftS, estimated: prefill.estimated };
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
