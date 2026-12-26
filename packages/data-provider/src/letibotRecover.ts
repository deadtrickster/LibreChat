import { LETIBOT_TURN_CONTINUES } from './letibot';

/** The sentence an older head-api ended a turn with when it outlived the stream; stored errors
 *  still carry it, though the session went on and finished the turn. */
const DEADLINE_ERROR = /no turn end before the stream'?s deadline/i;

/** Why a stored reply is missing its end: the old deadline error, or a follow that never came. */
export type LetibotLostReply = 'deadline' | 'continues';

type MessageLike = {
  isCreatedByUser?: boolean;
  error?: boolean;
  text?: string | null;
  content?: unknown;
};

function partStrings(part: unknown): { error: string[] } {
  const out = { error: [] as string[] };
  if (typeof part !== 'object' || part === null) {
    return out;
  }
  const row = part as Record<string, unknown>;
  if (row.type !== 'error') {
    return out;
  }
  const value = (row.text as { value?: unknown } | undefined)?.value;
  let text = typeof value === 'string' ? value : '';
  if (typeof row.text === 'string') {
    text = row.text;
  }
  out.error.push(typeof row.error === 'string' ? row.error : text);
  return out;
}

/** Whether a part says nothing a person reads: an empty or blank text part. */
function isBlank(part: unknown): boolean {
  if (typeof part !== 'object' || part === null) {
    return true;
  }
  const row = part as Record<string, unknown>;
  if (row.type !== 'text') {
    return false;
  }
  const value = typeof row.text === 'string' ? row.text : (row.text as { value?: unknown })?.value;
  return typeof value !== 'string' || value.trim() === '';
}

/**
 * Whether a stored assistant reply lost its end to a stream deadline, and how. A `turn_continues`
 * notice counts only as the reply's last part: a followed turn has its rest after it. The message
 * is read as the api hands it out, its fences already parts.
 */
export function lostLetibotReply(message: MessageLike | null | undefined): LetibotLostReply | null {
  if (message == null || message.isCreatedByUser === true) {
    return null;
  }
  const parts = Array.isArray(message.content) ? message.content : [];
  const errors: string[] = [];
  for (const part of parts) {
    errors.push(...partStrings(part).error);
  }
  if (message.error === true && typeof message.text === 'string') {
    errors.push(message.text);
  }
  if (errors.some((text) => DEADLINE_ERROR.test(text))) {
    return 'deadline';
  }
  const last = parts.filter((part) => !isBlank(part)).pop() as
    | { type?: unknown; notice?: { kind?: unknown } }
    | undefined;
  if (last?.type === 'notice' && last.notice?.kind === LETIBOT_TURN_CONTINUES) {
    return 'continues';
  }
  return null;
}
