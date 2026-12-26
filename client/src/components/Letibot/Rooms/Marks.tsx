/**
 * What hangs off one room line: the rows and asks it points at, its reactions, the board row it
 * was filed as, and the menu that pins it, reacts to it or files it onto a seat's board.
 */
import { useMemo, useState } from 'react';
import { useSetAtom } from 'jotai';
import { ClipboardList, MoreHorizontal, Pin, PinOff } from 'lucide-react';
import { cn, disabledInkClasses } from '@librechat/client';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import { useLocalize } from '~/hooks';
import {
  QUICK_REACTIONS,
  todoRefParts,
  usePinLetibotRoomLine,
  useReactLetibotRoomLine,
} from '~/data-provider/Letibot/rooms';
import type { LetibotRoomMessage, LetibotRoomRef } from '~/data-provider/Letibot/rooms';
import {
  seatRefusal,
  seatsForPicker,
  useFileLetibotSeatTodo,
  useLetibotSeatsQuery,
} from '~/data-provider/Letibot/seats';
import { letibotOpenSeatAtom } from '../Boards/state';

const SMALL_BUTTON =
  'border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-medium outline-hidden focus-visible:ring-2';

const CHIP =
  'bg-surface-tertiary text-text-secondary inline-flex max-w-full min-w-0 items-center rounded px-1.5 py-0.5 text-xs';

/** The longest row a line prefills: one line of what was said, cut where a board row would wrap. */
export const ROW_PREFILL_CHARS = 200;

/** The row a line prefills: its first line, trimmed, cut at a word near the limit. */
export function rowPrefill(text: string): string {
  const first = (text.split('\n').find((line) => line.trim() !== '') ?? '').trim();
  if (first.length <= ROW_PREFILL_CHARS) {
    return first;
  }
  const cut = first.slice(0, ROW_PREFILL_CHARS);
  const space = cut.lastIndexOf(' ');
  return `${(space > ROW_PREFILL_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Open the Boards panel on one seat: a todo ref is a door into that board. */
export function useOpenBoard() {
  const setActive = useSetAtom(activePanelAtom);
  const setSeat = useSetAtom(letibotOpenSeatAtom);
  return (seatId: string) => {
    setSeat(seatId);
    setActive('letibot-boards');
  };
}

function TodoRef({ id }: { id: string }) {
  const localize = useLocalize();
  const openBoard = useOpenBoard();
  const parts = todoRefParts(id);
  if (parts == null) {
    return <span className={CHIP}>{id}</span>;
  }
  return (
    <button
      type="button"
      data-testid="letibot-room-ref-todo"
      data-seat={parts.seatId}
      onClick={() => openBoard(parts.seatId)}
      title={localize('com_ui_letibot_rooms_ref_open_board', { seat: parts.seatId })}
      className="text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex min-h-10 max-w-full min-w-0 items-center gap-1 rounded-md px-1 text-xs underline underline-offset-2 outline-hidden focus-visible:ring-2"
    >
      <ClipboardList className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{parts.content || parts.seatId}</span>
    </button>
  );
}

/** A sha or an address is evidence a person can follow; anything else is a word. */
function EvidenceRef({ id }: { id: string }) {
  if (/^https?:\/\/\S+$/.test(id)) {
    return (
      <a
        href={id}
        target="_blank"
        rel="noopener noreferrer nofollow"
        data-testid="letibot-room-ref-evidence"
        className={cn(CHIP, 'underline')}
      >
        <span className="truncate">{id}</span>
      </a>
    );
  }
  return (
    <span
      data-testid="letibot-room-ref-evidence"
      className={cn(CHIP, /^[0-9a-f]{7,40}$/.test(id) && 'font-mono')}
    >
      <span className="truncate">{id}</span>
    </span>
  );
}

/** Every ref a line carries, drawn by what it is. */
export function RefChips({
  refs,
  lead,
  testId = 'letibot-room-refs',
}: {
  refs: LetibotRoomRef[];
  /** A word before the chips, on the same wrapping line. */
  lead?: string;
  testId?: string;
}) {
  const localize = useLocalize();
  if (refs.length === 0) {
    return null;
  }
  return (
    <div data-testid={testId} className="mt-0.5 flex min-w-0 flex-wrap items-center gap-1">
      {lead != null && <span className="text-text-secondary text-xs">{lead}</span>}
      {refs.map((ref, index) => {
        const key = `${ref.kind}:${ref.id}:${index}`;
        if (ref.kind === 'todo') {
          return <TodoRef key={key} id={ref.id} />;
        }
        if (ref.kind === 'evidence') {
          return <EvidenceRef key={key} id={ref.id} />;
        }
        return (
          <span key={key} data-testid={`letibot-room-ref-${ref.kind}`} className={CHIP}>
            <span className="truncate">
              {localize('com_ui_letibot_rooms_ref', { kind: ref.kind, id: ref.id })}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/** The rows filed from this line: replies to it that carry a todo ref. */
export function filedRows(seq: number, rows: LetibotRoomMessage[]): LetibotRoomRef[] {
  return rows
    .filter((row) => row.thread === seq)
    .flatMap((row) => (row.refs ?? []).filter((ref) => ref.kind === 'todo'));
}

/** The line's reactions; a tap on one toggles the operator's own. */
export function Reactions({
  message,
  endpoint,
  room,
}: {
  message: LetibotRoomMessage;
  endpoint: string;
  room: string;
}) {
  const localize = useLocalize();
  const react = useReactLetibotRoomLine(endpoint, room);
  const reactions = message.reactions ?? [];
  if (reactions.length === 0) {
    return null;
  }
  return (
    <div data-testid="letibot-room-reactions" className="mt-1 flex flex-wrap gap-1">
      {reactions.map((reaction) => (
        <button
          key={reaction.emoji}
          type="button"
          data-testid="letibot-room-reaction"
          data-emoji={reaction.emoji}
          aria-pressed={reaction.mine}
          disabled={react.isLoading}
          title={reaction.by.join(', ')}
          aria-label={localize('com_ui_letibot_rooms_reaction_label', {
            emoji: reaction.emoji,
            count: reaction.count,
          })}
          onClick={() =>
            react.mutate({ seq: message.seq, emoji: reaction.emoji, on: !reaction.mine })
          }
          className={cn(
            'inline-flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-full border px-2 text-xs tabular-nums md:pointer-fine:min-h-8',
            reaction.mine
              ? 'border-text-primary bg-surface-tertiary text-text-primary'
              : 'border-border-light text-text-secondary hover:bg-surface-hover',
          )}
        >
          <span aria-hidden="true">{reaction.emoji}</span>
          {reaction.count}
        </button>
      ))}
    </div>
  );
}

/** The form that files a line onto a seat's board: which seat, and the row's words. */
function FileForm({
  message,
  endpoint,
  room,
  onDone,
}: {
  message: LetibotRoomMessage;
  endpoint: string;
  room: string;
  onDone: () => void;
}) {
  const localize = useLocalize();
  const seatsQuery = useLetibotSeatsQuery(endpoint);
  const seats = useMemo(() => seatsForPicker(seatsQuery.data?.seats ?? []), [seatsQuery.data]);
  const [seatId, setSeatId] = useState('');
  const [content, setContent] = useState(() => rowPrefill(message.text));
  const file = useFileLetibotSeatTodo(endpoint);
  const chosen = seatId || seats[0]?.id || '';
  const refusal = file.isError ? seatRefusal(file.error) : null;
  const submit = () => {
    if (chosen === '' || content.trim() === '') {
      return;
    }
    file.mutate(
      { seatId: chosen, filing: { content: content.trim(), room, seq: message.seq } },
      { onSuccess: onDone },
    );
  };
  return (
    <form
      data-testid="letibot-room-file"
      className="border-border-light mt-1 flex flex-col gap-1.5 rounded-lg border p-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label className="text-text-secondary text-xs" htmlFor={`file-seat-${message.seq}`}>
        {localize('com_ui_letibot_rooms_file_seat')}
      </label>
      <select
        id={`file-seat-${message.seq}`}
        data-testid="letibot-room-file-seat"
        value={chosen}
        onChange={(event) => setSeatId(event.target.value)}
        disabled={seats.length === 0}
        className="border-border-medium bg-surface-primary text-text-primary min-h-10 w-full min-w-0 rounded-lg border px-2 text-sm"
      >
        {seats.length === 0 && (
          <option value="">{localize('com_ui_letibot_rooms_file_no_seats')}</option>
        )}
        {seats.map((seat) => (
          <option key={seat.id} value={seat.id}>
            {`${seat.name || seat.id}${seat.live ? '' : ` (${localize('com_ui_letibot_boards_offline')})`}`}
          </option>
        ))}
      </select>
      <label className="text-text-secondary text-xs" htmlFor={`file-row-${message.seq}`}>
        {localize('com_ui_letibot_rooms_file_row')}
      </label>
      <textarea
        id={`file-row-${message.seq}`}
        data-testid="letibot-room-file-row"
        value={content}
        rows={2}
        onChange={(event) => setContent(event.target.value)}
        className="border-border-medium bg-surface-primary text-text-primary w-full min-w-0 resize-y rounded-lg border px-2 py-1 text-sm"
      />
      {refusal != null && (
        <p role="alert" data-testid="letibot-room-file-error" className="text-status-error text-xs">
          {refusal.message || localize('com_ui_letibot_rooms_file_failed')}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onDone} className={SMALL_BUTTON}>
          {localize('com_ui_cancel')}
        </button>
        <button
          type="submit"
          data-testid="letibot-room-file-send"
          disabled={file.isLoading || chosen === '' || content.trim() === ''}
          className={cn(
            'bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover inline-flex min-h-10 items-center rounded-lg px-3 text-xs font-medium',
            disabledInkClasses,
          )}
        >
          {localize('com_ui_letibot_rooms_file_send')}
        </button>
      </div>
    </form>
  );
}

/** Which of the line's menu parts is open: none, the actions, or the filing form. */
export type LineMenuState = 'none' | 'menu' | 'file';

/** The `...` on a line: it opens the actions under the line, where the panel has its full width. */
export function LineMenuButton({
  state,
  onToggle,
}: {
  state: LineMenuState;
  onToggle: () => void;
}) {
  const localize = useLocalize();
  return (
    <button
      type="button"
      data-testid="letibot-room-line-menu"
      aria-expanded={state !== 'none'}
      aria-label={localize('com_ui_letibot_rooms_line_menu')}
      onClick={onToggle}
      className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2 md:pointer-fine:min-h-8 md:pointer-fine:min-w-8"
    >
      <MoreHorizontal className="size-4" aria-hidden="true" />
    </button>
  );
}

/**
 * The line's menu, opened in place under the line rather than floating: a scrolled panel never
 * clips it, and on a phone it is as wide as the line. Quick reactions, pin, and file to a board.
 */
export function LineMenuPanel({
  message,
  endpoint,
  room,
  state,
  setState,
}: {
  message: LetibotRoomMessage;
  endpoint: string;
  room: string;
  state: LineMenuState;
  setState: (state: LineMenuState) => void;
}) {
  const localize = useLocalize();
  const pin = usePinLetibotRoomLine(endpoint, room);
  const react = useReactLetibotRoomLine(endpoint, room);
  const pinned = message.pinned != null;
  const mine = new Set((message.reactions ?? []).filter((r) => r.mine).map((r) => r.emoji));
  if (state === 'file') {
    return (
      <FileForm message={message} endpoint={endpoint} room={room} onDone={() => setState('none')} />
    );
  }
  if (state !== 'menu') {
    return null;
  }
  return (
    <div
      data-testid="letibot-room-line-actions"
      className="border-border-light mt-1 flex flex-wrap items-center gap-1 rounded-lg border p-1"
    >
      {QUICK_REACTIONS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          data-testid="letibot-room-react"
          data-emoji={emoji}
          aria-pressed={mine.has(emoji)}
          aria-label={localize('com_ui_letibot_rooms_react', { emoji })}
          onClick={() => {
            react.mutate({ seq: message.seq, emoji, on: !mine.has(emoji) });
            setState('none');
          }}
          className={cn(
            'hover:bg-surface-hover inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-base',
            mine.has(emoji) && 'bg-surface-tertiary',
          )}
        >
          <span aria-hidden="true">{emoji}</span>
        </button>
      ))}
      <button
        type="button"
        data-testid="letibot-room-pin"
        data-pinned={pinned}
        onClick={() => {
          pin.mutate({ seq: message.seq, on: !pinned });
          setState('none');
        }}
        className={SMALL_BUTTON}
      >
        {pinned ? (
          <PinOff className="size-3.5" aria-hidden="true" />
        ) : (
          <Pin className="size-3.5" aria-hidden="true" />
        )}
        {localize(pinned ? 'com_ui_letibot_rooms_unpin' : 'com_ui_letibot_rooms_pin')}
      </button>
      <button
        type="button"
        data-testid="letibot-room-file-open"
        onClick={() => setState('file')}
        className={SMALL_BUTTON}
      >
        <ClipboardList className="size-3.5" aria-hidden="true" />
        {localize('com_ui_letibot_rooms_file_open')}
      </button>
    </div>
  );
}
