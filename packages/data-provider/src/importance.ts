/**
 * The sidebar ranking's two shared numbers. The server stores the ranking as one key on the
 * conversation (`importanceRank`) and the client places a row by reading that key back, so the
 * band rule and its encoding live here rather than in either layer.
 */

/** A chat with fewer user turns than this has not earned a place by score yet: it pages above
 *  every scored chat, ordered by activity alone, so its first turns never move it down the list. */
export const NEW_CHAT_USER_TURNS = 3;

/**
 * The stored `importanceRank` of that band. It is above every score the ranking can produce, so
 * the band pages first; every row in it carries the same key, which leaves `updatedAt` — and the
 * `_id` tie-break behind it — to order the band on its own.
 */
export const NEW_CHAT_BAND_RANK = 1_000_000_000;
