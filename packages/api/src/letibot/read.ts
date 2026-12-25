/**
 * Old letibot messages read as parts: a stored reply that still carries the head's fences in its
 * text, or a fence-less card, is normalised at the API boundary with the same mapper the live
 * stream uses. Nothing is rewritten in the database; the browser is never handed a fence.
 */
import { ContentTypes, LETIBOT_ENDPOINT, normalizeEndpointName } from 'librechat-data-provider';
import type { TMessageContentParts } from 'librechat-data-provider';
import { hasLegacyCardHead, legacyCardParts } from './legacyCard';
import { joinLetibotMedia, mapLetibotContent } from './parts';
import { proseNotes } from './notes';
import type { LetibotMapperOptions } from './parts';

/** The one substring that says a stored message predates the parts mapping. */
export const LETIBOT_FENCE_MARKER = '```letibot-';

/** The line a stopped turn ended with; the mapper reads it as the stopped notice. */
const STOPPED_LINE = /^[ \t]*_Stopped\._[ \t]*$/m;

/**
 * Whether a text needs the mapper: a fence, or, in a letibot reply, the stopped marker on a line
 * of its own.
 */
function needsMapping(text: string, letibot: boolean): boolean {
  return text.includes(LETIBOT_FENCE_MARKER) || (letibot && STOPPED_LINE.test(text));
}

/** A reply a letibot chat wrote: an assistant message whose endpoint is letibot. */
function isLetibotReply(message: MessageLike): boolean {
  return (
    message.isCreatedByUser !== true &&
    typeof message.endpoint === 'string' &&
    normalizeEndpointName(message.endpoint) === LETIBOT_ENDPOINT
  );
}

type ContentLike = {
  type?: string;
  text?: string | { value?: string };
  [key: string]: unknown;
};

type MessageLike = {
  messageId?: string;
  endpoint?: string;
  model?: string | null;
  metadata?: Record<string, unknown> | null;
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
        (part) =>
          part?.type === ContentTypes.TEXT && needsMapping(textOf(part), isLetibotReply(message)),
      )
    : false;
}

function textHasFence(message: MessageLike): boolean {
  return typeof message.text === 'string' && needsMapping(message.text, isLetibotReply(message));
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
  letibot: boolean,
): { parts: TMessageContentParts[]; changed: boolean } {
  const text = textOf(part);
  if (part?.type !== ContentTypes.TEXT || !needsMapping(text, letibot)) {
    return { parts: [part as TMessageContentParts], changed: false };
  }
  const mapped = mapLetibotContent(text, { ...options, backend: 'letibot' });
  return { parts: mapped.parts as TMessageContentParts[], changed: true };
}

/** head-api's id for the card a message holds, when the notify route stamped it. */
function reqIdOf(message: MessageLike): string | undefined {
  const reqId = message.metadata?.letibotReqId;
  return typeof reqId === 'string' && reqId.trim() !== '' ? reqId.trim() : undefined;
}

/**
 * A card saved before cards were fences: its text is the markdown fallback alone. It reads as the
 * shared card part, with the prose before it, and nothing else in the message changes.
 */
function withLegacyCard<T extends MessageLike>(message: T, reqId: string | undefined): T {
  if (!isLetibotReply(message)) {
    return message;
  }
  const texts = Array.isArray(message.content)
    ? message.content.filter((part) => part?.type === ContentTypes.TEXT)
    : [];
  if (texts.length > 0) {
    let changed = false;
    const content = (message.content ?? []).flatMap((part) => {
      const text = part?.type === ContentTypes.TEXT ? textOf(part) : '';
      const mapped = hasLegacyCardHead(text) ? legacyCardParts(text, reqId) : null;
      if (!mapped) {
        return [part];
      }
      changed = true;
      return mapped as ContentLike[];
    });
    return changed ? { ...message, content, text: proseOf(content) } : message;
  }
  if (typeof message.text !== 'string' || !hasLegacyCardHead(message.text)) {
    return message;
  }
  const mapped = legacyCardParts(message.text, reqId);
  if (!mapped) {
    return message;
  }
  return {
    ...message,
    content: mapped as unknown as ContentLike[],
    text: proseOf(mapped as unknown as ContentLike[]),
  };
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
  const reqId = options.reqId ?? reqIdOf(message);
  const inContent = contentHasFence(message);
  if (!inContent && !textHasFence(message)) {
    return withLegacyCard(message, reqId);
  }
  const mapOptions: LetibotMapperOptions = {
    ...options,
    backend: 'letibot',
    reqId,
    messageId:
      options.messageId ?? (typeof message.messageId === 'string' ? message.messageId : undefined),
    endpoint: options.endpoint ?? message.endpoint ?? LETIBOT_ENDPOINT,
    model: options.model ?? (typeof message.model === 'string' ? message.model : undefined),
  };
  const letibot = isLetibotReply(message);
  const parts: TMessageContentParts[] = [];
  let changed = false;
  if (inContent) {
    for (const part of message.content ?? []) {
      const mapped = mapPart(part ?? {}, mapOptions, letibot);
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
  const next: T = { ...message, content: joinLetibotMedia(parts) };
  if (typeof message.text === 'string' && needsMapping(message.text, letibot)) {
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

type PromptPart = { type?: string; [key: string]: unknown };

/** The line a UI part reads as to the model: what the head's own readable fallback says. */
function promptLine(part: PromptPart): string | null {
  if (part.type === ContentTypes.CARD) {
    const card = (part.card ?? {}) as {
      title?: string;
      body?: string;
      decision?: { status?: string; answer?: string };
    };
    const lines = [`**${card.title ?? ''}**`, card.body ?? ''];
    if (card.decision?.status === 'answered' && card.decision.answer) {
      lines.push(`_(answered: ${card.decision.answer})_`);
    }
    return lines.filter((line) => line.trim() !== '' && line !== '****').join('\n');
  }
  if (part.type === ContentTypes.NOTICE) {
    return ((part.notice ?? {}) as { text?: string }).text ?? '';
  }
  if (part.type === ContentTypes.CHANGED_FILES) {
    const files = (part.changed_files ?? []) as Array<{
      path: string;
      added: number;
      removed: number;
    }>;
    return `Files changed: ${files.map((f) => `${f.path} (+${f.added} -${f.removed})`).join(', ')}`;
  }
  if (part.type === ContentTypes.MEDIA) {
    const media = (part.tool_media ?? []) as Array<{ filename?: string }>;
    return `media: ${media.map((item) => item.filename ?? '').join(', ')}`;
  }
  return null;
}

/**
 * A letibot reply as the next turn's history sends it: its card, notice, file list and media
 * parts are the lines the head writes for them, since a provider reads text, not UI parts.
 * Returns whether anything changed.
 */
export function letibotPromptParts(message: { content?: unknown }): boolean {
  if (!Array.isArray(message?.content)) {
    return false;
  }
  let changed = false;
  const content = (message.content as PromptPart[]).flatMap((part) => {
    const line = part == null ? null : promptLine(part);
    if (line == null) {
      return [part];
    }
    changed = true;
    return line.trim() === '' ? [] : [{ type: ContentTypes.TEXT, text: line }];
  });
  if (changed) {
    message.content = content;
  }
  return changed;
}
