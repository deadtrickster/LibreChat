/**
 * Old letibot messages read as parts: a stored reply that still carries the head's fences in its
 * text is normalised at the API boundary, with the same mapper the live stream uses. Nothing is
 * rewritten in the database; the browser is never handed a tool fence.
 */
import { ContentTypes, LETIBOT_ENDPOINT, normalizeEndpointName } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import { mapLetibotContent } from './parts';
import { proseNotes } from './notes';
import type { LetibotMapperOptions } from './parts';

/** The one substring that says a stored message predates the parts mapping. */
export const LETIBOT_FENCE_MARKER = '```letibot-';

type ContentLike = {
  type?: string;
  text?: string | { value?: string };
  [key: string]: unknown;
};

type MessageLike = {
  messageId?: string;
  endpoint?: string;
  isCreatedByUser?: boolean;
  text?: string;
  content?: ContentLike[] | null;
  [key: string]: unknown;
};

/** The plain text a content part carries, whatever shape the row stores it in. */
function textOf(part: ContentLike): string {
  const raw = part.text;
  if (typeof raw === 'string') {
    return raw;
  }
  return typeof raw?.value === 'string' ? raw.value : '';
}

/** Whether the message's prose parts carry a fence. */
function contentHasFence(message: MessageLike): boolean {
  return Array.isArray(message.content)
    ? message.content.some(
        (part) => part?.type === ContentTypes.TEXT && textOf(part).includes(LETIBOT_FENCE_MARKER),
      )
    : false;
}

function textHasFence(message: MessageLike): boolean {
  return typeof message.text === 'string' && message.text.includes(LETIBOT_FENCE_MARKER);
}

/** The prose a part list reads aloud: every text part's own text, joined. */
export function proseOf(parts: readonly ContentLike[]): string {
  return parts
    .filter((part) => part?.type === ContentTypes.TEXT)
    .map((part) => textOf(part).trim())
    .filter((text) => text.length > 0)
    .join('\n\n');
}

/** The parts one text part becomes: a fence-bearing part is mapped, in place, and the rest kept. */
function mapPart(
  part: ContentLike,
  options: LetibotMapperOptions,
): { parts: TMessageContentParts[]; changed: boolean } {
  const text = textOf(part);
  if (part?.type !== ContentTypes.TEXT || !text.includes(LETIBOT_FENCE_MARKER)) {
    return { parts: [part as TMessageContentParts], changed: false };
  }
  const mapped = mapLetibotContent(text, { ...options, backend: 'letibot' });
  return { parts: mapped.parts as TMessageContentParts[], changed: true };
}

/**
 * A letibot reply stored before the harness's rows were fences: a relayed room message or a
 * monitor note in its prose becomes a note fence, so it is drawn as one. Only a letibot reply.
 */
function withProseNotes<T extends MessageLike>(message: T): T {
  if (
    message.isCreatedByUser === true ||
    normalizeEndpointName(message.endpoint ?? '') !== LETIBOT_ENDPOINT
  ) {
    return message;
  }
  let changed = false;
  const lift = (text: string): string => {
    const lifted = proseNotes(text);
    if (lifted == null) {
      return text;
    }
    changed = true;
    return lifted;
  };
  const next: MessageLike = { ...message };
  if (Array.isArray(message.content) && message.content.length > 0) {
    next.content = message.content.map((part) =>
      part?.type === ContentTypes.TEXT && typeof part.text === 'string'
        ? { ...part, text: lift(part.text) }
        : part,
    );
  }
  if (typeof message.text === 'string') {
    next.text = lift(message.text);
  }
  return changed ? (next as T) : message;
}

/**
 * One stored message, normalised: its fence-bearing text parts become tool_call parts (and the
 * prose around them) by the same mapping the live stream runs, and `message.text` is left as the
 * prose a person would read aloud. A message with no fence comes back as it went in.
 */
export function normaliseLetibotMessage<T extends MessageLike>(
  message: T,
  options: LetibotMapperOptions,
): T {
  if (!message || typeof message !== 'object') {
    return message;
  }
  message = withProseNotes(message);
  const inContent = contentHasFence(message);
  if (!inContent && !textHasFence(message)) {
    return message;
  }
  const mapOptions: LetibotMapperOptions = {
    ...options,
    backend: 'letibot',
    messageId:
      options.messageId ?? (typeof message.messageId === 'string' ? message.messageId : undefined),
  };
  const parts: TMessageContentParts[] = [];
  let changed = false;
  if (inContent) {
    for (const part of message.content ?? []) {
      const mapped = mapPart(part ?? {}, mapOptions);
      if (mapped.changed) {
        changed = true;
      }
      parts.push(...mapped.parts);
    }
  } else if (typeof message.text === 'string') {
    /* The contract lives in the message text alone: a row written before parts were saved, whose
       content is absent or the schema's empty list. */
    const mapped = mapLetibotContent(message.text, mapOptions);
    parts.push(...(mapped.parts as TMessageContentParts[]));
    changed = parts.length > 0;
  }
  if (!changed) {
    return message;
  }
  const next: T = { ...message, content: parts };
  if (typeof message.text === 'string' && message.text.includes(LETIBOT_FENCE_MARKER)) {
    next.text = proseOf(parts as unknown as ContentLike[]);
  }
  return next;
}

/** Every stored message of a read, normalised: the one call the conversation read makes. */
export function normaliseLetibotMessages<T extends MessageLike>(
  messages: T[] | null | undefined,
  options: Omit<LetibotMapperOptions, 'backend'> & {
    backend?: LetibotMapperOptions['backend'];
  } = {},
): T[] {
  if (!Array.isArray(messages)) {
    return [];
  }
  return messages.map((message) =>
    normaliseLetibotMessage(message, { ...options, backend: 'letibot' }),
  );
}
