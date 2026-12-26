import type { TMessage } from 'librechat-data-provider';

/**
 * Whether answering a card starts a follow-on generation. head-api says `follow` only for the
 * session's own card whose turn still runs; a prompt the user sent in the meantime owns the next
 * completion, so the follow yields to it — the tail is a user message, or nothing at all.
 */
export function shouldStartFollow({
  follow,
  messages,
  generating = false,
}: {
  follow: boolean;
  messages?: TMessage[] | null;
  generating?: boolean;
}): boolean {
  if (follow !== true || generating === true) {
    return false;
  }
  const latest = messages?.[messages.length - 1];
  return latest != null && latest.isCreatedByUser !== true;
}
