/** A conversation's sidebar ranking. Length and curation raise it; age halves it weekly, so a
 *  long chat from last month cannot hold its place against one started today. */
export const IMPORTANCE_HALF_LIFE_DAYS = 7;

/** Conversations with at most this many user turns are "quiet": they may be auto-archived. */
export const QUIET_CONVERSATION_MAX_USER_TURNS = 1;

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
