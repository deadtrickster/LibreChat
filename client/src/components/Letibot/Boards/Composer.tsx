import { useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { cn, disabledInkClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import { seatRefusal, usePostLetibotSeatMessage } from '~/data-provider/Letibot/seats';

/**
 * Say one direct message to a seat. The author is the operator — head-api opens the operator's own
 * seat on the coordinator — so there is nothing here to choose but the words. A refusal is
 * head-api's own sentence, passed through untouched.
 */
export default function SeatComposer({ endpoint, seatId }: { endpoint: string; seatId: string }) {
  const localize = useLocalize();
  const [text, setText] = useState('');
  const post = usePostLetibotSeatMessage(endpoint, seatId);

  const failure = post.isError ? seatRefusal(post.error) : null;
  const sendable = text.trim() !== '' && !post.isLoading;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!sendable) {
      return;
    }
    post.mutate(text, {
      onSuccess: () => setText(''),
    });
  };

  /** Enter sends it, Shift+Enter makes a new line. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit(event);
    }
  };

  return (
    <form
      data-testid="letibot-seat-composer"
      data-seat={seatId}
      onSubmit={submit}
      className="border-border-light shrink-0 space-y-1 border-t p-2"
    >
      <label className="sr-only" htmlFor={`letibot-seat-input-${seatId}`}>
        {localize('com_ui_letibot_boards_placeholder')}
      </label>
      <textarea
        id={`letibot-seat-input-${seatId}`}
        data-testid="letibot-seat-input"
        rows={2}
        value={text}
        placeholder={localize('com_ui_letibot_boards_placeholder')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        className="border-border-medium bg-surface-primary text-text-primary focus:border-border-medium placeholder:text-text-secondary w-full resize-none rounded-lg border px-2 py-1.5 text-sm outline-none"
      />
      {failure != null && (
        <p
          data-testid="letibot-seat-post-error"
          role="status"
          className="text-status-error text-xs break-words"
        >
          {failure.message !== '' ? failure.message : localize('com_ui_letibot_boards_post_failed')}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <button
          type="submit"
          data-testid="letibot-seat-send"
          disabled={!sendable}
          className={cn(
            'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover',
            'inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-lg px-3 text-sm font-medium md:min-h-0',
            disabledInkClasses,
          )}
        >
          {post.isLoading && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
          {localize(
            post.isLoading ? 'com_ui_letibot_boards_sending' : 'com_ui_letibot_boards_send',
          )}
        </button>
      </div>
    </form>
  );
}
