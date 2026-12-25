import { useContext } from 'react';
import { Button, useLocalize } from '@librechat/client';
import type { TMessage } from 'librechat-data-provider';
import { ChatContext } from '../../react/chat/context';

/** The mark the abort route and the run's own terminal save write on a reply Stop cut short. */
export const STOPPED_FINISH_REASON = 'incomplete';

/** Whether a reply was stopped before it finished, once nothing is streaming into it. */
export function isStoppedReply(message: TMessage, isSubmitting: boolean): boolean {
  return (
    message.isCreatedByUser !== true &&
    !isSubmitting &&
    message.finish_reason === STOPPED_FINISH_REASON
  );
}

/**
 * Says that a reply is not a whole answer: the person stopped it. Offers a new version of it on
 * the newest reply of a live chat; a shared link or a search result shows the sentence alone.
 */
export default function StoppedNotice({
  message,
  onRetry,
}: {
  message: TMessage;
  onRetry?: () => void;
}): React.ReactElement {
  const localize = useLocalize();
  const chat = useContext(ChatContext);
  const canRetry =
    onRetry != null &&
    chat != null &&
    chat.isSubmitting !== true &&
    chat.latestMessageId === message.messageId;
  return (
    <div
      data-testid="stopped-notice"
      className="text-text-secondary mt-1 flex flex-wrap items-center gap-2 text-sm"
    >
      <span>{localize('com_ui_stopped_reply')}</span>
      {canRetry && (
        <Button type="button" size="sm" variant="outline" className="rounded-md max-md:min-h-10" onClick={onRetry}>
          {localize('com_ui_try_again')}
        </Button>
      )}
    </div>
  );
}
