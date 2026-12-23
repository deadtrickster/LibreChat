import { atom } from 'jotai';
import type { LetibotOpenCards } from 'librechat-data-provider';

/**
 * The user's open cards, kept current by `LetibotCardsLayer` (the one query, the event stream, the
 * window focus and the interval) for the sidebar badge and the tab title to read. A native chat's
 * paused ask or approval is a card too, so the summary counts both kinds.
 */
export const letibotOpenCardsAtom = atom<LetibotOpenCards>({ total: 0, conversations: [] });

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

/** The two things the session drawer shows: what the session is running, and its board. */
export type LetibotDrawerTab = 'subagents' | 'board';

/** Which drawer tab is open, by the key of the chat it is open beside; absent means closed. */
export const letibotDrawerAtom = atom<Record<string, LetibotDrawerTab | null>>({});

/** The child a subagent row opened, by the same key; null is the list. */
export const letibotDrawerChildAtom = atom<Record<string, string | null>>({});

/** The key of one chat's drawer: its endpoint and model, as every letibot query keys itself. */
export const letibotDrawerKey = (endpoint: string, model: string): string => `${endpoint}/${model}`;
