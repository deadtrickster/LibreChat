/**
 * Server-side card events for one user's letibot conversations.
 *
 * `POST /api/letibot/notify` posts a card head-api raised with no LibreChat request attached, and
 * a resolved notice when it was answered elsewhere. Both land here so the browser can refetch its
 * open cards, and so push notifications (R685) can subscribe to `letibotEvents` without the route
 * knowing who listens: `card-opened` carries `{ userId, conversationId, title, reqId }`,
 * `card-resolved` carries `{ userId, conversationId, reqId }`.
 */
import { EventEmitter } from 'events';

export type LetibotCardOpenedEvent = {
  userId: string;
  conversationId: string;
  title: string;
  /** head-api's id for the card; null when the sender named no `req_id`. */
  reqId: string | null;
};

export type LetibotCardResolvedEvent = {
  userId: string;
  conversationId: string;
  reqId: string | null;
};

/** The one in-process bus; every subscriber of a user hears that user's card events. */
export const letibotEvents: EventEmitter = new EventEmitter();
letibotEvents.setMaxListeners(0);

export const LETIBOT_CARD_OPENED = 'card-opened';
export const LETIBOT_CARD_RESOLVED = 'card-resolved';

export function emitLetibotCardOpened(event: LetibotCardOpenedEvent): void {
  letibotEvents.emit(LETIBOT_CARD_OPENED, event);
}

export function emitLetibotCardResolved(event: LetibotCardResolvedEvent): void {
  letibotEvents.emit(LETIBOT_CARD_RESOLVED, event);
}
