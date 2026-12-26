/**
 * A room's pinned strip and its search. The strip is what the room decided, where a reader lands:
 * the newest pin folded to one line, the rest a tap away. Search asks the room's log, so a hit
 * older than what is loaded is found too.
 */
import { useEffect, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight, Pin, PinOff, Search, X } from 'lucide-react';
import { cn } from '@librechat/client';
import { useLocalize } from '~/hooks';
import {
  usePinLetibotRoomLine,
  useLetibotRoomPinsQuery,
  useLetibotRoomSearchQuery,
} from '~/data-provider/Letibot/rooms';
import type { LetibotRoomMessage, LetibotRoomPin } from '~/data-provider/Letibot/rooms';
import { Reactions } from './Marks';
import { letibotAnnouncementsAtom } from '../state';

/** Bring a loaded line into view and flash it; false when the line is not loaded here. */
export function jumpToLine(seq: number): boolean {
  const row = document.querySelector<HTMLElement>(
    `[data-testid="letibot-room-message"][data-seq="${seq}"]`,
  );
  if (row == null) {
    return false;
  }
  row.scrollIntoView({ block: 'center' });
  row.dataset.flash = 'true';
  window.setTimeout(() => {
    delete row.dataset.flash;
  }, 1600);
  return true;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

function PinRow({
  pin,
  onUnpin,
  busy,
  after,
}: {
  pin: LetibotRoomPin;
  onUnpin: (seq: number) => void;
  busy: boolean;
  /** What closes the row on its right: the fold toggle on the newest pin. */
  after?: ReactNode;
}) {
  const localize = useLocalize();
  return (
    <li data-testid="letibot-room-pin-row" data-seq={pin.seq} className="flex min-w-0 items-center">
      <button
        type="button"
        data-testid="letibot-room-pin-jump"
        onClick={() => jumpToLine(pin.seq)}
        title={`${pin.author}: ${pin.text}`}
        className="hover:bg-surface-hover focus-visible:ring-text-primary text-text-primary flex min-h-10 min-w-0 flex-1 items-center rounded-md px-1 text-left text-xs outline-hidden focus-visible:ring-2"
      >
        <span className="min-w-0 truncate">{oneLine(pin.text)}</span>
      </button>
      <button
        type="button"
        data-testid="letibot-room-pin-unpin"
        disabled={busy}
        onClick={() => onUnpin(pin.seq)}
        aria-label={localize('com_ui_letibot_rooms_unpin_line', { seq: pin.seq })}
        title={localize('com_ui_letibot_rooms_pinned_by', { by: pin.by })}
        className="text-text-secondary hover:bg-surface-hover hover:text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md"
      >
        <PinOff className="size-3.5" aria-hidden="true" />
      </button>
      {after}
    </li>
  );
}

/**
 * The room's pins: none draws nothing, one is a line, more fold under the newest with a count that
 * opens them. Each row is the pinned words; who said it and who pinned it are in its titles.
 */
export function PinnedStrip({ endpoint, room }: { endpoint: string; room: string }) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const pins = useLetibotRoomPinsQuery(endpoint, room);
  const unpin = usePinLetibotRoomLine(endpoint, room);
  const announced = useAtomValue(letibotAnnouncementsAtom);
  /* A pin the top banner shows as an announcement is not listed twice. */
  const list = (pins.data?.pins ?? []).filter(
    (pin) => !announced.some((a) => a.room === room && a.seq === pin.seq),
  );
  if (list.length === 0) {
    return null;
  }
  const Chevron = open ? ChevronDown : ChevronRight;
  const toggle =
    list.length > 1 ? (
      <button
        type="button"
        data-testid="letibot-room-pins-toggle"
        aria-expanded={open}
        aria-label={localize('com_ui_letibot_rooms_pins_count', { count: list.length })}
        onClick={() => setOpen((was) => !was)}
        className="text-text-secondary hover:bg-surface-hover hover:text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-0.5 rounded-md text-xs tabular-nums"
      >
        <Chevron className="size-3.5" aria-hidden="true" />
        {list.length}
      </button>
    ) : null;
  const unpinOne = (seq: number) => unpin.mutate({ seq, on: false });
  /* The rows under the newest keep their unpin buttons in one column with its. */
  const spacer =
    toggle != null ? <span aria-hidden="true" className="min-w-10 shrink-0" /> : undefined;
  return (
    <section
      data-testid="letibot-room-pins"
      data-count={list.length}
      data-open={open}
      aria-label={localize('com_ui_letibot_rooms_pins_count', { count: list.length })}
      className="border-border-light bg-surface-primary-alt mx-2 mb-1 flex min-w-0 items-start gap-1 rounded-lg border ps-2"
    >
      <Pin className="text-text-secondary mt-3 size-3.5 shrink-0" aria-hidden="true" />
      <ul className="min-w-0 flex-1">
        {(open ? list : list.slice(0, 1)).map((pin, index) => (
          <PinRow
            key={pin.seq}
            pin={pin}
            busy={unpin.isLoading}
            onUnpin={unpinOne}
            after={index === 0 ? toggle : spacer}
          />
        ))}
      </ul>
    </section>
  );
}

/** The search button for the room header. */
export function SearchToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const localize = useLocalize();
  return (
    <button
      type="button"
      data-testid="letibot-room-search-toggle"
      aria-pressed={open}
      onClick={onToggle}
      aria-label={localize('com_ui_letibot_rooms_search')}
      className={cn(
        'text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2',
        open && 'bg-surface-tertiary text-text-primary',
      )}
    >
      <Search className="size-4" aria-hidden="true" />
    </button>
  );
}

function hitTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) {
    return '';
  }
  const date = new Date(ts < 1e11 ? ts * 1000 : ts);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * The search field and its hits, in place of the room's lines while it is open. A tap on a hit
 * closes the search and brings the line into view when it is loaded here. A hit is a line of the
 * room, so it carries the line's pin and reactions and follows the live marks as the room does.
 */
export function RoomSearch({
  endpoint,
  room,
  onClose,
}: {
  endpoint: string;
  room: string;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  /* The field takes the caret when the search opens: the person asked to type. */
  const field = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const hits = useLetibotRoomSearchQuery(endpoint, room, q);
  const rows: LetibotRoomMessage[] = hits.data?.messages ?? [];
  return (
    <div data-testid="letibot-room-search" className="flex min-h-0 flex-1 flex-col">
      <form
        className="flex items-center gap-1 px-2 pb-1"
        onSubmit={(event) => {
          event.preventDefault();
          setQ(draft.trim());
        }}
      >
        <input
          ref={field}
          type="search"
          data-testid="letibot-room-search-input"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={localize('com_ui_letibot_rooms_search_placeholder')}
          aria-label={localize('com_ui_letibot_rooms_search')}
          className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 min-w-0 flex-1 rounded-lg border px-2 text-sm"
        />
        <button
          type="button"
          data-testid="letibot-room-search-close"
          onClick={onClose}
          aria-label={localize('com_ui_close')}
          className="text-text-secondary hover:bg-surface-hover inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </form>
      <div className="min-h-0 flex-1 overflow-y-auto px-2">
        {q !== '' && hits.isSuccess && rows.length === 0 && (
          <p
            data-testid="letibot-room-search-none"
            className="text-text-secondary px-1 py-2 text-xs"
          >
            {localize('com_ui_letibot_rooms_search_none', { q })}
          </p>
        )}
        {hits.isError && (
          <p role="status" className="text-status-error px-1 py-2 text-xs">
            {localize('com_ui_letibot_rooms_failed')}
          </p>
        )}
        <ul data-testid="letibot-room-search-hits">
          {rows.map((hit) => (
            <li
              key={hit.seq}
              data-seq={hit.seq}
              data-pinned={hit.pinned != null ? 'true' : undefined}
              className="pb-1"
            >
              <button
                type="button"
                data-testid="letibot-room-search-hit"
                onClick={() => {
                  onClose();
                  window.setTimeout(() => jumpToLine(hit.seq), 50);
                }}
                className="hover:bg-surface-hover border-border-light flex w-full min-w-0 flex-col gap-0.5 border-b px-1 py-2 text-left"
              >
                <span className="flex min-w-0 items-baseline gap-1.5 text-xs">
                  <span className="text-text-primary min-w-0 truncate font-medium">
                    {hit.author}
                  </span>
                  <span className="text-text-secondary shrink-0 tabular-nums">
                    {`#${hit.seq} · ${hitTime(hit.ts)}`}
                  </span>
                  {hit.pinned != null && (
                    <span
                      data-testid="letibot-room-pinned-mark"
                      title={localize('com_ui_letibot_rooms_pinned_by', { by: hit.pinned.by })}
                      className="text-text-secondary shrink-0 text-xs"
                    >
                      <Pin className="inline size-3" aria-hidden="true" />
                      <span className="sr-only">
                        {localize('com_ui_letibot_rooms_pinned_by', { by: hit.pinned.by })}
                      </span>
                    </span>
                  )}
                </span>
                <span className="text-text-primary line-clamp-2 text-sm break-words">
                  {hit.text}
                </span>
              </button>
              <div className="px-1">
                <Reactions message={hit} endpoint={endpoint} room={room} />
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
