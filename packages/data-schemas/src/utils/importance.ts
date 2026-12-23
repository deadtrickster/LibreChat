/** A conversation's sidebar ranking. Length and curation raise it; age halves it weekly, so a
 *  long chat from last month cannot hold its place against one started today. */
export const IMPORTANCE_HALF_LIFE_DAYS = 7;

/** Conversations with at most this many user turns are "quiet": they may be auto-archived. */
export const QUIET_CONVERSATION_MAX_USER_TURNS = 1;

/* The new-chat band lives in `librechat-data-provider` because the client places rows by the same
   stored key; it is re-exported here so the ranking reads as one rule set. */
import { NEW_CHAT_BAND_RANK, NEW_CHAT_USER_TURNS } from 'librechat-data-provider';

export { NEW_CHAT_BAND_RANK, NEW_CHAT_USER_TURNS };

const DAY_MS = 86_400_000;

export type ImportanceInputs = {
  userTurnCount?: number | null;
  totalCharCount?: number | null;
  attachmentCount?: number | null;
  pinned?: boolean | null;
  tagCount?: number | null;
  shared?: boolean | null;
  updatedAt?: Date | string | null;
};

const count = (value: number | null | undefined): number => {
  const number = Number(value ?? 0);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

export function computeImportanceScore(inputs: ImportanceInputs, now: Date = new Date()): number {
  const raw =
    1 +
    3 * count(inputs.userTurnCount) +
    2 * Math.log2(1 + count(inputs.totalCharCount)) +
    2 * Math.min(count(inputs.tagCount), 5) +
    3 * Math.min(count(inputs.attachmentCount), 5) +
    (inputs.pinned ? 4 : 0) +
    (inputs.shared ? 4 : 0);

  const updatedAt = inputs.updatedAt ? new Date(inputs.updatedAt) : null;
  const ageMs =
    updatedAt && !Number.isNaN(updatedAt.getTime())
      ? Math.max(0, now.getTime() - updatedAt.getTime())
      : 0;
  const decay = Math.pow(0.5, ageMs / DAY_MS / IMPORTANCE_HALF_LIFE_DAYS);

  return Math.round(raw * decay * 10000) / 10000;
}

/**
 * The key the ranked sidebar list pages by: the score, except for a chat that has not reached
 * `NEW_CHAT_USER_TURNS` user turns yet, which carries `NEW_CHAT_BAND_RANK` and so pages above
 * every scored chat. Every row in that band holds the same key, so within it the list falls
 * through to `updatedAt` and the `_id` tie-break — a first turn, or a second, cannot move the
 * chat down. Storing the band rather than computing it in the query keeps the sort on one
 * indexed field, which is what lets the existing keyset cursor page it without an in-memory sort.
 */
export function computeImportanceRank(inputs: {
  userTurnCount?: number | null;
  importanceScore?: number | null;
}): number {
  if (count(inputs.userTurnCount) < NEW_CHAT_USER_TURNS) {
    return NEW_CHAT_BAND_RANK;
  }
  /* Clamped below the band so no score can reach it. The score gains three points a user turn,
     so a chat would need a third of a billion questions in one thread to get near, and one that
     somehow did still pages after every new chat, which is what the band promises. */
  return Math.min(count(inputs.importanceScore), NEW_CHAT_BAND_RANK - 1);
}

/** Characters a saved message contributes to `totalCharCount`; text is the canonical field. */
export function messageCharLength(
  message:
    | {
        text?: unknown;
        content?: unknown;
      }
    | null
    | undefined,
): number {
  if (typeof message?.text === 'string') {
    return message.text.length;
  }
  if (Array.isArray(message?.content)) {
    return JSON.stringify(message.content).length;
  }
  return 0;
}
