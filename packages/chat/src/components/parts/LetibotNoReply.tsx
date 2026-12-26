import { useLocalize } from '@librechat/client';
import type { ReactElement } from 'react';
import type { TMessage } from 'librechat-data-provider';

const LETIBOT = 'letibot';

/**
 * A letibot turn saved with nothing to read: no parts but notices, no text. A running turn is not
 * silent — the text still has somewhere to arrive — and a failed or truncated turn states itself
 * another way. A notice is not a reply, so a turn that left only one still says it had none.
 */
export function isSilentLetibotTurn(
  message: TMessage,
  isSubmitting: boolean,
  conversationEndpoint?: string | null,
): boolean {
  if (message.isCreatedByUser === true || message.error === true) {
    return false;
  }
  if (isSubmitting || message.unfinished === true) {
    return false;
  }
  /* A wake turn that holds only its delivery: the session has not answered it, not ended silent. */
  if (message.metadata?.letibotWake === true) {
    return false;
  }
  const replied = (message.content ?? []).some(
    (part) => part != null && (part as { type?: unknown }).type !== 'notice',
  );
  if (replied || (message.text ?? '').trim().length > 0) {
    return false;
  }
  return (message.endpoint ?? conversationEndpoint ?? '') === LETIBOT;
}

/** The one faint line every silent letibot turn shows, in the transcript and in a shared chat. */
export default function LetibotNoReply(): ReactElement {
  const localize = useLocalize();
  return (
    <div data-testid="letibot-no-reply" className="text-text-tertiary text-sm">
      {localize('com_ui_letibot_no_reply')}
    </div>
  );
}
