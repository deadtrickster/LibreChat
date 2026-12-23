import { atom } from 'jotai';
import type { LetibotHeadCard, LetibotOpenCards } from 'librechat-data-provider';

/**
 * The user's open letibot cards, kept current by `LetibotCardsLayer` (the one query, the event
 * stream, the window focus and the interval) for the sidebar badge and the tab title to read.
 */
export const letibotOpenCardsAtom = atom<LetibotOpenCards>({ total: 0, conversations: [] });

/** A card as a message's line names it, for the dock of the same conversation to show. */
export type LetibotCardRef = {
  conversationId: string;
  /** When the line was clicked: the dock acts on the first card list fetched after this. */
  at: number;
  /** `metadata.letibotReqId` of the message; empty for a card that arrived inside a completion. */
  reqId: string;
  kind: string;
  title: string;
  body: string;
};

/**
 * The card line a message was clicked for, waiting for its dock to show it. The dock takes one
 * request and clears it.
 */
export const letibotCardRequestAtom = atom<LetibotCardRef | null>(null);

/** A notice fence that arrived in a streaming message, for that conversation's banner to look again. */
export type LetibotNoticeArrival = { conversationId: string; at: number };

/** The last notice that arrived in a message, set by its line while the message streams. */
export const letibotNoticeArrivedAtom = atom<LetibotNoticeArrival | null>(null);
/** The key of one session's mode choice. */
export const letibotModeKey = (endpoint: string, model: string): string => `${endpoint}/${model}`;

/**
 * The mode the user last set per session. No endpoint reports the mode a session runs in, so a
 * reload starts it empty again and the chip shows the mode without claiming one.
 */
export const letibotModeAtom = atom<Record<string, string>>({});

/** Whether head-api's card is the one a message line named: by its id, else by its text. */
export function isRequestedCard(card: LetibotHeadCard, ref: LetibotCardRef): boolean {
  if (ref.reqId) {
    return card.req_id === ref.reqId;
  }
  const same = (a: string, b: string) => a.trim() === b.trim();
  return same(card.kind, ref.kind) && same(card.title, ref.title) && same(card.body, ref.body);
}

/** The two things the session drawer shows: what the session is running, and its board. */
export type LetibotDrawerTab = 'subagents' | 'board';

/** Which drawer tab is open, by the key of the chat it is open beside; absent means closed. */
export const letibotDrawerAtom = atom<Record<string, LetibotDrawerTab | null>>({});

/** The child a subagent row opened, by the same key; null is the list. */
export const letibotDrawerChildAtom = atom<Record<string, string | null>>({});

/** The key of one chat's drawer: its endpoint and model, as every letibot query keys itself. */
export const letibotDrawerKey = (endpoint: string, model: string): string => `${endpoint}/${model}`;
