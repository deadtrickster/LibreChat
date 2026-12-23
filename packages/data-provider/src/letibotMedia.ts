/**
 * One media item a letibot tool made, as the native attachment the shared renderer draws.
 *
 * The attachment's `filepath` is the fork's media route: the browser never holds head-api's key, so
 * it asks that route, which reads head-api under the requesting user's own key and streams the
 * item through. The mapper and the client build the attachment here, so a letibot chat and a
 * native one hand the attachment components one shape.
 */
import type { TAttachment } from './schemas';
import type { LetibotMediaItem } from './letibot';

/** The fork route that streams one head-hosted item; the browser prefixes the API base. */
export function letibotMediaPath(endpoint: string, model: string, mediaId: string): string {
  const query = `endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(model)}`;
  return `/api/letibot/media/${encodeURIComponent(mediaId)}?${query}`;
}

export type LetibotMediaAttachmentContext = {
  /** The call whose tool fence preceded the media fence; '' attaches to the message itself. */
  callId?: string;
  /** The conversation's endpoint and model: the session the media route reads the item from. */
  endpoint: string;
  model: string;
  messageId?: string;
  userId?: string;
};

/** A media fence item as a native attachment, matched to its call by `toolCallId`. */
export function letibotMediaAttachment(
  item: LetibotMediaItem,
  context: LetibotMediaAttachmentContext,
): TAttachment {
  return {
    file_id: item.id,
    filename: item.name || item.id,
    filepath: letibotMediaPath(context.endpoint, context.model, item.id),
    type: item.mime,
    bytes: item.bytes ?? 0,
    object: 'file',
    embedded: false,
    usage: 0,
    user: context.userId ?? '',
    messageId: context.messageId ?? '',
    toolCallId: context.callId ?? '',
    ...(item.width != null ? { width: item.width } : {}),
    ...(item.height != null ? { height: item.height } : {}),
  } as TAttachment;
}
