import { atom } from 'jotai';
import type { LetibotOpenCards } from 'librechat-data-provider';
import type { LetibotAnnouncement } from '~/data-provider/Letibot/banners';

/**
 * The user's open cards, kept current by `LetibotCardsLayer` (the one query, the event stream, the
 * window focus and the interval) for the sidebar badge and the tab title to read. A native chat's
 * paused ask or approval is a card too, so the summary counts both kinds.
 */
export const letibotOpenCardsAtom = atom<LetibotOpenCards>({ total: 0, conversations: [] });

/**
 * The island's dismissals, by card set: shared so the dock counts the island exactly when it is
 * drawn. A new card in a dismissed conversation makes a new signature and raises it again.
 */
export const letibotIslandDismissedAtom = atom<string[]>([]);

/**
 * The session model whose cards the dock on screen lists, or null when no letibot chat is shown.
 * The dock lists every card of its model, other conversations' too, so an island over it would
 * name a card already on screen (`islandTargetOf`).
 */
export const letibotDockModelAtom = atom<string | null>(null);

/** A notice fence that arrived in a streaming message, for that conversation's banner to look again. */
export type LetibotNoticeArrival = { conversationId: string; at: number };

/** The last notice that arrived in a message, set by its line while the message streams. */
export const letibotNoticeArrivedAtom = atom<LetibotNoticeArrival | null>(null);

/** The sentence the pinned notice shows now, so the status bar under it does not say it twice. */
export const letibotPinnedNoticeAtom = atom<string>('');

/** The room announcements the top banner shows, so a relayed copy of one is not drawn again. */
export const letibotAnnouncementsAtom = atom<LetibotAnnouncement[]>([]);

/** Every announcement unfolded at the top. On a short screen they fold into the dock's row. */
export const letibotBannersExpandedAtom = atom<boolean>(false);

/** The person's last send from a composer: the card that answers it may open on arrival. */
export type LetibotPromptSent = { conversationId: string | null; at: number };

export const letibotPromptSentAtom = atom<LetibotPromptSent | null>(null);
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
