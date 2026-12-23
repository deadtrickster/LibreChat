import type { TurnRefusal, TurnRefusalCode } from '@librechat/chat/react';
import type { TranslationKeys } from '~/hooks';

/** The line under the composer for each refusal, in a person's words. */
const REFUSAL_KEYS: Record<TurnRefusalCode, TranslationKeys> = {
  busy: 'com_ui_turn_not_sent_busy',
  uploading: 'com_ui_turn_not_sent_uploading',
  not_ready: 'com_ui_turn_not_sent_not_ready',
  no_endpoint: 'com_ui_turn_not_sent_no_endpoint',
  search_view: 'com_ui_turn_not_sent_search_view',
  history_loading: 'com_ui_turn_not_sent_history',
  history_revalidating: 'com_ui_turn_not_sent_history',
  nothing_to_continue: 'com_ui_turn_not_sent_nothing_to_continue',
  pending_parent: 'com_ui_turn_not_sent_pending_parent',
  code_workspace: 'com_error_code_workspace_required',
  start_failed: 'com_ui_turn_not_sent_start_failed',
  collab_busy: 'com_error_collab_busy',
  collab_not_addressed: 'com_error_collab_not_addressed',
  collab_foreign_turn: 'com_error_collab_foreign_turn',
  convo_access: 'com_error_convo_access',
  refused: 'com_ui_turn_not_sent',
};

/** The server's own sentence when it refused in words of its own, else the localized line. */
export function turnRefusalSentence(
  refusal: TurnRefusal,
  localize: (key: TranslationKeys) => string,
): string {
  if (refusal.code === 'refused' && refusal.detail) {
    return refusal.detail;
  }
  return localize(REFUSAL_KEYS[refusal.code] ?? 'com_ui_turn_not_sent');
}

/** Refusal codes a request answers with, named in its body's `type` or `error`. */
const NAMED_REFUSALS = new Set<string>([
  'collab_busy',
  'collab_not_addressed',
  'collab_foreign_turn',
  'convo_access',
]);

type RefusalBody = { type?: unknown; error?: unknown; message?: unknown };

/**
 * A request the server refused: its named code picks the sentence, anything else shows the
 * server's own words, so a refusal is never just a message that vanished from the chat.
 */
export function refusedTurn(error: unknown): TurnRefusal {
  const body = (error as { response?: { data?: RefusalBody } })?.response?.data;
  const named = [body?.type, body?.error].find(
    (value): value is string => typeof value === 'string' && NAMED_REFUSALS.has(value),
  );
  if (named != null) {
    return { code: named as TurnRefusalCode };
  }
  const detail = [body?.message, body?.error].find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  return { code: 'refused', ...(detail != null ? { detail } : {}) };
}

/**
 * The refusal for a turn the server rejected before it started: only the codes this chat names,
 * so any other start failure keeps its error card, and the words that never left ride along for
 * the composer to hand back.
 */
export function startFailureRefusal(errorData: unknown, text?: string): TurnRefusal | null {
  const refusal = refusedTurn({ response: { data: errorData } });
  if (refusal.code === 'refused') {
    return null;
  }
  return { ...refusal, ...(text != null ? { text } : {}) };
}
