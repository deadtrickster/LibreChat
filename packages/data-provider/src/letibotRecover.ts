import { LETIBOT_TURN_CONTINUES, parseLetibotSegments } from './letibot';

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

function partStrings(part: unknown): { error: string[]; text: string[] } {
  const out = { error: [] as string[], text: [] as string[] };
  if (typeof part !== 'object' || part === null) {
    return out;
  }
  const row = part as Record<string, unknown>;
  const value = (row.text as { value?: unknown } | undefined)?.value;
  let text = typeof value === 'string' ? value : '';
  if (typeof row.text === 'string') {
    text = row.text;
  }
  if (row.type === 'error') {
    out.error.push(typeof row.error === 'string' ? row.error : text);
  } else if (row.type === 'text' && text !== '') {
    out.text.push(text);
  }
  return out;
}

/**
 * Whether a stored assistant reply lost its end to a stream deadline, and how. A `turn_continues`
 * notice counts only as the reply's last segment: a followed turn has its rest after it.
 */
export function lostLetibotReply(message: MessageLike | null | undefined): LetibotLostReply | null {
  if (message == null || message.isCreatedByUser === true) {
    return null;
  }
  const parts = Array.isArray(message.content) ? message.content : [];
  const errors: string[] = [];
  const texts: string[] = [];
  for (const part of parts) {
    const strings = partStrings(part);
    errors.push(...strings.error);
    texts.push(...strings.text);
  }
  if (message.error === true && typeof message.text === 'string') {
    errors.push(message.text);
  }
  if (errors.some((text) => DEADLINE_ERROR.test(text))) {
    return 'deadline';
  }
  const body = texts.length > 0 ? texts.join('\n\n') : (message.text ?? '');
  const segments = parseLetibotSegments(body);
  const last = segments[segments.length - 1];
  if (last?.type === 'notice' && last.notice.kind === LETIBOT_TURN_CONTINUES) {
    return 'continues';
  }
  return null;
}
