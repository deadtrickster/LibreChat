import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent, FormEvent, KeyboardEvent } from 'react';
import { ImagePlus, Loader2, SendHorizontal, Smile, X } from 'lucide-react';
import { cn, disabledInkClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import {
  MAX_ROOM_ATTACHMENTS,
  MAX_ROOM_TEXT_BYTES,
  roomRefusal,
  roomTextBytes,
  roomTextRefusal,
  uploadLetibotRoomBlob,
  usePostLetibotRoomMessage,
} from '~/data-provider/Letibot/rooms';
import type { LetibotRoomAttachment } from '~/data-provider/Letibot/rooms';
import { readRoomDraft, roomDraftKey, writeRoomDraft } from './draft';
import { roomReady } from './pictureModel';
import { emojiSuggestions, insertEmoji, rememberEmoji, shortcodeAtCaret } from './emoji';
import EmojiPicker from './EmojiPicker';
import { shortName } from './timeline';

/** How tall the room's box may grow before it scrolls: about eight lines of text. */
const ROOM_INPUT_MAX_PX = 176;

/** From here the composer counts bytes out loud, so a long line says where it stands. */
const COUNTER_FROM = MAX_ROOM_TEXT_BYTES / 2;

/** A picture picked for the next line: shown at once, uploaded at once, named when it is said. */
type Pending = {
  key: string;
  name: string;
  preview: string;
  state: 'uploading' | 'ready' | 'failed';
  attachment?: LetibotRoomAttachment;
  why?: string;
};

let nextKey = 0;

/** The pictures among what was dropped, pasted or picked. */
function picturesOf(files: FileList | File[] | null | undefined): File[] {
  return Array.from(files ?? []).filter((file) => file.type.startsWith('image/'));
}

/**
 * Say one line in the room. The author is the operator — head-api opens the operator's own seat on
 * the coordinator — so there is nothing here to choose but the words and the pictures.
 *
 * A line over the room's cap is refused **before** it is sent, in the room's own sentence: the room
 * would answer with those words and nothing would have been said, and the operator reading them in
 * the chat should read the same ones they read in the TUI. Every other refusal is the room's
 * sentence too, passed through untouched — its cap, its unknown room, its `kind` word, its
 * unreachable coordinator.
 *
 * A picture is uploaded the moment it is picked, dropped or pasted, so Send only names ids. A phone
 * photo over the room's 8 MiB is drawn smaller here first; the room never sees the original.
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
  const draftKey = roomDraftKey(endpoint, room, thread, to);
  const [text, setText] = useState(() => readRoomDraft(draftKey));
  /* Where the caret is, so a `:code` being typed can be offered as its emoji. */
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  /* Grows with what is typed, to about six lines (fewer on a short screen), then scrolls. */
  const input = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = input.current;
    if (el == null) {
      return;
    }
    el.style.height = 'auto';
    /* Empty, the box is one line: a long placeholder wraps but is not something to make room for. */
    if (text !== '') {
      el.style.height = `${Math.min(el.scrollHeight + 2, ROOM_INPUT_MAX_PX)}px`;
    }
  }, [text]);
  const [pending, setPending] = useState<Pending[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement | null>(null);
  const previews = useRef<string[]>([]);
  const post = usePostLetibotRoomMessage(endpoint, room);

  /* The words outlive a reload: the page can reload under the composer (a deploy, a crash). */
  useEffect(() => writeRoomDraft(draftKey, text), [draftKey, text]);

  /* The previews are object URLs: each is let go when the composer goes. */
  useEffect(
    () => () => {
      previews.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );

  const typing = shortcodeAtCaret(text, caret);
  const suggestions =
    typing != null && typing.start !== dismissed ? emojiSuggestions(typing.query) : [];
  const choose = (emoji: string) => {
    if (typing == null) {
      return;
    }
    const next = `${text.slice(0, typing.start)}${emoji} ${text.slice(caret)}`;
    const at = typing.start + emoji.length + 1;
    setText(next);
    setCaret(at);
    setPick(0);
    requestAnimationFrame(() => {
      const el = input.current;
      if (el != null) {
        el.focus();
        el.setSelectionRange(at, at);
      }
    });
  };

  const [picking, setPicking] = useState(false);
  /* Where the draft's selection stood when the picker took the focus. */
  const selection = useRef<[number, number]>([0, 0]);
  const openPicker = () => {
    const el = input.current;
    selection.current = [el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length];
    setPicking((was) => !was);
  };
  const closePicker = () => {
    setPicking(false);
    requestAnimationFrame(() => input.current?.focus());
  };
  const pickEmoji = (emoji: string) => {
    const [start, end] = selection.current;
    const next = insertEmoji(text, Math.min(start, text.length), Math.min(end, text.length), emoji);
    rememberEmoji(emoji);
    setText(next.text);
    setCaret(next.caret);
    setPicking(false);
    requestAnimationFrame(() => {
      const el = input.current;
      if (el != null) {
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      }
    });
  };

  const placeholder =
    to != null
      ? localize('com_ui_letibot_rooms_dm_placeholder', { seat: shortName(to) })
      : localize('com_ui_letibot_rooms_placeholder');
  const bytes = roomTextBytes(text);
  const tooLong = roomTextRefusal(text);
  const failure = post.isError ? roomRefusal(post.error) : null;
  const ready = pending.filter((p) => p.state === 'ready');
  const uploading = pending.some((p) => p.state === 'uploading');
  const failed = pending.some((p) => p.state === 'failed');
  const sendable =
    (text.trim() !== '' || ready.length > 0) &&
    tooLong == null &&
    !uploading &&
    !failed &&
    !post.isLoading;

  const settle = (key: string, change: Partial<Pending>) =>
    setPending((list) => list.map((p) => (p.key === key ? { ...p, ...change } : p)));

  const add = (files: File[]) => {
    if (files.length === 0) {
      return;
    }
    const free = MAX_ROOM_ATTACHMENTS - pending.length;
    setNotice(
      files.length > free
        ? localize('com_ui_letibot_rooms_pictures_max', { count: MAX_ROOM_ATTACHMENTS })
        : null,
    );
    const taken = files.slice(0, Math.max(0, free));
    const added = taken.map<Pending>((file) => {
      const preview = URL.createObjectURL(file);
      previews.current.push(preview);
      return { key: `p${nextKey++}`, name: file.name || 'picture', preview, state: 'uploading' };
    });
    setPending((list) => [...list, ...added]);
    taken.forEach((file, at) => {
      const { key, name } = added[at];
      roomReady(file)
        .then(({ blob, name: sent }) => uploadLetibotRoomBlob(endpoint, blob, sent))
        // A photo drawn smaller went up as a JPEG: the line names it by the name it was stored under.
        .then((attachment) =>
          settle(key, { state: 'ready', attachment, name: attachment.name || name }),
        )
        .catch((error: unknown) => {
          const refusal = roomRefusal(error);
          let why = refusal.message;
          if (why === '') {
            why = error instanceof Error ? error.message : String(error);
          }
          settle(key, {
            state: 'failed',
            why: localize('com_ui_letibot_rooms_picture_upload_failed', { name, why }),
          });
        });
    });
  };

  const remove = (key: string) => {
    setPending((list) => list.filter((p) => p.key !== key));
    setNotice(null);
  };

  /* Words, pictures or a line in flight: the update watcher must not reload under any of them. */
  const hasDraft = text.trim() !== '' || pending.length > 0 || post.isLoading;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!sendable) {
      return;
    }
    const attachments = ready.map((p) => ({
      id: (p.attachment as LetibotRoomAttachment).id,
      name: p.name,
    }));
    const line = { text, thread, ...(attachments.length > 0 ? { attachments } : {}) };
    post.mutate(to != null ? { ...line, to } : line, {
      onSuccess: () => {
        setText('');
        setPending([]);
        setNotice(null);
      },
    });
  };

  /** Enter says it, Shift+Enter makes a new line — the same keys the TUI's room pane uses. */
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length > 0) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setPick((at) => (at + step + suggestions.length) % suggestions.length);
        return;
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        event.preventDefault();
        choose(suggestions[Math.min(pick, suggestions.length - 1)].emoji);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissed(typing?.start ?? null);
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit(event);
    }
  };

  /** A pasted picture is attached; pasted words stay the textarea's own. */
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = picturesOf(event.clipboardData?.files);
    if (files.length > 0) {
      event.preventDefault();
      add(files);
    }
  };

  const hasFiles = (event: DragEvent) =>
    Array.from(event.dataTransfer?.types ?? []).includes('Files');
  const onDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (hasFiles(event)) {
      event.preventDefault();
      setDragging(true);
    }
  };
  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    setDragging(false);
    if (!hasFiles(event)) {
      return;
    }
    event.preventDefault();
    const all = Array.from(event.dataTransfer.files);
    const files = picturesOf(all);
    if (files.length < all.length) {
      const other = all.find((file) => !file.type.startsWith('image/'));
      setNotice(localize('com_ui_letibot_rooms_picture_not_image', { name: other?.name ?? '' }));
    }
    add(files);
  };

  return (
    <form
      data-testid="letibot-room-composer"
      data-room={room}
      data-draft={hasDraft ? 'true' : undefined}
      data-dragging={dragging || undefined}
      onSubmit={submit}
      onDragOver={onDragOver}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      className={cn(
        'border-border-light @container relative shrink-0 space-y-1.5 border-t px-2 py-2',
        dragging && 'bg-surface-secondary',
      )}
    >
      {dragging && (
        <p
          aria-hidden="true"
          className="border-border-medium text-text-secondary pointer-events-none absolute inset-1 flex items-center justify-center rounded-lg border-2 border-dashed text-sm"
        >
          {localize('com_ui_letibot_rooms_drop')}
        </p>
      )}
      {pending.length > 0 && (
        <ul
          data-testid="letibot-room-pending"
          aria-label={localize('com_ui_letibot_rooms_pictures')}
          className="flex flex-wrap gap-1.5"
        >
          {pending.map((p) => (
            <li
              key={p.key}
              data-testid="letibot-room-pending-picture"
              data-state={p.state}
              className="border-border-light relative size-16 shrink-0 overflow-hidden rounded-lg border"
            >
              <img src={p.preview} alt={p.name} className="size-full object-cover" />
              {p.state === 'uploading' && (
                <span
                  role="status"
                  aria-label={localize('com_ui_letibot_rooms_picture_uploading', { name: p.name })}
                  className="bg-surface-primary/60 absolute inset-0 flex items-center justify-center"
                >
                  <Loader2 className="text-text-primary size-4 animate-spin" aria-hidden="true" />
                </span>
              )}
              {p.state === 'failed' && (
                <span
                  aria-hidden="true"
                  className="border-status-error-strong bg-status-error-strong/30 absolute inset-0 border-2"
                />
              )}
              <button
                type="button"
                data-testid="letibot-room-pending-remove"
                onClick={() => remove(p.key)}
                aria-label={localize('com_ui_letibot_rooms_picture_remove', { name: p.name })}
                className="bg-surface-primary/80 text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary absolute end-0 top-0 inline-flex size-10 items-center justify-center rounded-bl-lg outline-hidden focus-visible:ring-2"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {pending
        .filter((p) => p.state === 'failed' && p.why)
        .map((p) => (
          <p
            key={`why-${p.key}`}
            data-testid="letibot-room-upload-error"
            role="status"
            className="text-status-error text-xs break-words"
          >
            {p.why}
          </p>
        ))}
      {notice != null && (
        <p
          data-testid="letibot-room-attach-notice"
          role="status"
          className="text-status-error text-xs break-words"
        >
          {notice}
        </p>
      )}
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
        <div
          data-testid="letibot-room-error"
          role="status"
          className="text-status-error flex items-center justify-between gap-2 text-xs"
        >
          <span className="break-words">
            {failure.message !== ''
              ? failure.message
              : localize('com_ui_letibot_rooms_post_failed')}
          </span>
          {/* The words and pictures are still here: the same line goes again. */}
          <button
            type="button"
            data-testid="letibot-room-send-retry"
            onClick={() => submit()}
            disabled={!sendable}
            className={cn(
              'text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md px-2 text-xs underline',
              disabledInkClasses,
            )}
          >
            {localize('com_ui_letibot_rooms_retry')}
          </button>
        </div>
      )}
      {suggestions.length > 0 && (
        <ul
          id={`letibot-room-emoji-${room}`}
          role="listbox"
          data-testid="letibot-room-emoji"
          aria-label={localize('com_ui_letibot_rooms_emoji')}
          className="border-border-light bg-surface-primary flex flex-wrap gap-1 rounded-lg border p-1 shadow-sm"
        >
          {suggestions.map((s, index) => (
            <li key={s.code} role="option" aria-selected={index === pick}>
              <button
                type="button"
                data-testid="letibot-room-emoji-option"
                data-code={s.code}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(s.emoji)}
                className={cn(
                  'hover:bg-surface-hover inline-flex min-h-10 items-center gap-1 rounded-md px-2 text-xs',
                  index === pick && 'bg-surface-hover',
                )}
              >
                <span className="text-base leading-none">{s.emoji}</span>
                <span className="text-text-secondary">:{s.code}:</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {picking && <EmojiPicker room={room} onPick={pickEmoji} onClose={closePicker} />}
      <label className="sr-only" htmlFor={`letibot-room-input-${room}`}>
        {placeholder}
      </label>
      <div className="flex items-end gap-1.5">
        {/* No `capture`: a phone offers the camera and the gallery both. */}
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          data-testid="letibot-room-file"
          onChange={(event) => {
            add(picturesOf(event.target.files));
            event.target.value = '';
          }}
        />
        <button
          type="button"
          data-testid="letibot-room-attach"
          onClick={() => picker.current?.click()}
          disabled={pending.length >= MAX_ROOM_ATTACHMENTS}
          aria-label={localize('com_ui_letibot_rooms_attach')}
          title={localize('com_ui_letibot_rooms_attach')}
          className={cn(
            'text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-hidden focus-visible:ring-2',
            disabledInkClasses,
          )}
        >
          <ImagePlus className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="letibot-room-emoji-open"
          onClick={openPicker}
          aria-expanded={picking}
          aria-controls={picking ? `letibot-room-emoji-picker-${room}` : undefined}
          aria-label={localize('com_ui_letibot_rooms_emoji_open')}
          title={localize('com_ui_letibot_rooms_emoji_open')}
          className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary aria-expanded:bg-surface-hover inline-flex size-10 shrink-0 items-center justify-center rounded-full outline-hidden focus-visible:ring-2"
        >
          <Smile className="size-4" aria-hidden="true" />
        </button>
        <div className="relative min-w-0 flex-1">
          <textarea
            id={`letibot-room-input-${room}`}
            ref={input}
            data-testid="letibot-room-input"
            rows={1}
            value={text}
            placeholder={placeholder}
            aria-autocomplete="list"
            aria-controls={suggestions.length > 0 ? `letibot-room-emoji-${room}` : undefined}
            onChange={(event) => {
              setText(event.target.value);
              setCaret(event.target.selectionStart ?? event.target.value.length);
              setPick(0);
            }}
            onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            className="border-border-medium bg-surface-primary text-text-primary focus:border-border-heavy placeholder:text-text-secondary block max-h-[min(22dvh,8.5rem)] min-h-10 w-full resize-none overflow-y-auto rounded-3xl border px-3 py-2 text-sm leading-5 outline-none placeholder:truncate"
          />
          {bytes >= COUNTER_FROM && (
            <span
              data-testid="letibot-room-count"
              className="text-text-secondary text-3xs pointer-events-none absolute end-3 -top-4 tabular-nums"
            >
              {`${bytes} / ${MAX_ROOM_TEXT_BYTES}`}
            </span>
          )}
        </div>
        <button
          type="submit"
          data-testid="letibot-room-send"
          disabled={!sendable}
          className={cn(
            'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover',
            'inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-full px-3 text-sm font-medium',
            disabledInkClasses,
          )}
        >
          {post.isLoading ? (
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <SendHorizontal className="size-4" aria-hidden="true" />
          )}
          {/* A narrow panel keeps the icon: the label would cut the placeholder beside it. */}
          <span className="sr-only @sm:not-sr-only">
            {localize(
              post.isLoading ? 'com_ui_letibot_rooms_sending' : 'com_ui_letibot_rooms_send',
            )}
          </span>
        </button>
      </div>
    </form>
  );
}
