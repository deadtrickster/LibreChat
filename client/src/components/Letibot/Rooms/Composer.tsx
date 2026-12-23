import { useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { cn, disabledInkClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import {
  MAX_ROOM_TEXT_BYTES,
  roomRefusal,
  roomTextBytes,
  roomTextRefusal,
  usePostLetibotRoomMessage,
} from '~/data-provider/Letibot/rooms';

/** From here the composer counts bytes out loud, so a long line says where it stands. */
const COUNTER_FROM = MAX_ROOM_TEXT_BYTES / 2;

/**
 * Say one line in the room. The author is the operator — head-api opens the operator's own seat on
 * the coordinator — so there is nothing here to choose but the words.
 *
 * A line over the room's cap is refused **before** it is sent, in the room's own sentence: the room
 * would answer with those words and nothing would have been said, and the operator reading them in
 * the chat should read the same ones they read in the TUI. Every other refusal is the room's
 * sentence too, passed through untouched — its cap, its unknown room, its `kind` word, its
 * unreachable coordinator.
 */
export default function RoomComposer({
  endpoint,
  room,
  thread,
  to = null,
}: {
  endpoint: string;
  room: string;
  thread: number | null;
  /** The seat a dm goes to; a room's composer has none. */
  to?: string | null;
}) {
  const localize = useLocalize();
  const [text, setText] = useState('');
  const post = usePostLetibotRoomMessage(endpoint, room);

  const placeholder =
    to != null
      ? localize('com_ui_letibot_rooms_dm_placeholder', { seat: to })
      : localize('com_ui_letibot_rooms_placeholder');
  const bytes = roomTextBytes(text);
  const tooLong = roomTextRefusal(text);
  const failure = post.isError ? roomRefusal(post.error) : null;
  const sendable = text.trim() !== '' && tooLong == null && !post.isLoading;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!sendable) {
      return;
    }
    post.mutate(to != null ? { text, thread, to } : { text, thread }, {
      onSuccess: () => setText(''),
    });
  };

  /** Enter says it, Shift+Enter makes a new line — the same keys the TUI's room pane uses. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit(event);
    }
  };

  return (
    <form
      data-testid="letibot-room-composer"
      data-room={room}
      onSubmit={submit}
      className="border-border-light shrink-0 space-y-1 border-t p-2"
    >
      <label className="sr-only" htmlFor={`letibot-room-input-${room}`}>
        {placeholder}
      </label>
      <textarea
        id={`letibot-room-input-${room}`}
        data-testid="letibot-room-input"
        rows={2}
        value={text}
        placeholder={placeholder}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        className="border-border-medium bg-surface-primary text-text-primary focus:border-border-medium placeholder:text-text-secondary w-full resize-none rounded-lg border px-2 py-1.5 text-sm outline-none"
      />
      {tooLong != null && (
        <p
          data-testid="letibot-room-refusal"
          role="status"
          className="text-status-error text-xs break-words"
        >
          {tooLong}
        </p>
      )}
      {tooLong == null && failure != null && (
        <p
          data-testid="letibot-room-error"
          role="status"
          className="text-status-error text-xs break-words"
        >
          {failure.message !== '' ? failure.message : localize('com_ui_letibot_rooms_post_failed')}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <span data-testid="letibot-room-count" className="text-text-secondary text-xs tabular-nums">
          {bytes >= COUNTER_FROM ? `${bytes} / ${MAX_ROOM_TEXT_BYTES}` : ''}
        </span>
        <button
          type="submit"
          data-testid="letibot-room-send"
          disabled={!sendable}
          className={cn(
            'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover',
            'inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-lg px-3 text-sm font-medium md:min-h-0',
            disabledInkClasses,
          )}
        >
          {post.isLoading && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
          {localize(post.isLoading ? 'com_ui_letibot_rooms_sending' : 'com_ui_letibot_rooms_send')}
        </button>
      </div>
    </form>
  );
}
