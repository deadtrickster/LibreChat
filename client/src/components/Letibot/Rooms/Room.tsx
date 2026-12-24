import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowLeft, Loader2, Pin } from 'lucide-react';
import { cn, Skeleton } from '@librechat/client';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import {
  DM_PAGE,
  ROOM_PAGE,
  roomRefusal,
  useLetibotRoomMessagesQuery,
} from '~/data-provider/Letibot/rooms';
import type { LetibotRoomMessage, LetibotRoomRef } from '~/data-provider/Letibot/rooms';
import RoomComposer from './Composer';
import RoomPictures from './Pictures';
import RoomText from './Text';
import { wordsWithoutPictures } from './pictureModel';
import { LineMenuButton, LineMenuPanel, Reactions, RefChips, filedRows } from './Marks';
import type { LineMenuState } from './Marks';
import { PinnedStrip, RoomSearch, SearchToggle } from './RoomTools';
import { atEnd, dmLines, dmMarkKey, firstUnreadSeq, OPERATOR } from './model';
import useReadMarks from './readMarks';
import type { LetibotOpenRoom } from './state';

/** The author's seat, as the row's `kind`. A word the room grows later reads as the neutral one. */
const KIND_LABEL: Record<string, TranslationKeys> = {
  operator: 'com_ui_letibot_rooms_kind_operator',
  session: 'com_ui_letibot_rooms_kind_session',
  external: 'com_ui_letibot_rooms_kind_external',
  harness: 'com_ui_letibot_rooms_kind_harness',
};

/**
 * The room's epoch, in either unit. The room prints seconds; a seat that printed milliseconds is
 * still read as the minute it meant rather than as 1970.
 */
function lineDate(ts: number): Date | null {
  if (!Number.isFinite(ts) || ts <= 0) {
    return null;
  }
  return new Date(ts < 1e11 ? ts * 1000 : ts);
}

/** When the line was said: the clock time today, the date on any older one. */
function lineTime(ts: number, locale: string): string {
  const date = lineDate(ts);
  if (date === null) {
    return '';
  }
  const sameDay = new Date().toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: '2-digit', minute: '2-digit' }
      : {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        },
  ).format(date);
}

function MessageSkeleton() {
  return (
    <li aria-hidden="true" className="px-2 py-2">
      <Skeleton className="h-3 w-1/3 rounded" />
      <Skeleton className="mt-1.5 h-3 w-3/4 rounded" />
    </li>
  );
}

function MessageRow({
  endpoint,
  message,
  replies,
  filed,
  onOpenThread,
  room,
  marks,
}: {
  endpoint: string;
  message: LetibotRoomMessage;
  replies: number;
  /** The board rows filed from this line, read off its replies. */
  filed: LetibotRoomRef[];
  onOpenThread: (seq: number) => void;
  room: string;
  /** Pins, reactions and filing: a room's lines have them, a dm conversation's do not. */
  marks: boolean;
}) {
  const localize = useLocalize();
  const [menu, setMenu] = useState<LineMenuState>('none');
  const pictures = message.attachments ?? [];
  const words = wordsWithoutPictures(message.text, pictures);
  const { i18n } = useTranslation();
  const reply = message.thread != null;
  const kindKey = KIND_LABEL[message.kind] ?? 'com_ui_letibot_rooms_kind_external';
  return (
    <li
      data-testid="letibot-room-message"
      data-seq={message.seq}
      data-kind={message.kind}
      data-thread={message.thread ?? ''}
      data-pinned={message.pinned != null ? 'true' : undefined}
      className={cn(
        'border-border-light data-[flash=true]:bg-surface-tertiary border-b py-2 transition-colors last:border-b-0',
        reply && 'ps-4',
      )}
    >
      <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <span
          className="text-text-primary min-w-0 truncate text-xs font-medium"
          title={message.author}
        >
          {message.author}
        </span>
        <span className="bg-surface-tertiary text-text-secondary shrink-0 rounded px-1 text-xs">
          {localize(kindKey)}
        </span>
        <time className="text-text-secondary shrink-0 text-xs tabular-nums">
          {lineTime(message.ts, i18n.language)}
        </time>
        {message.to != null && (
          <span
            data-testid="letibot-room-to"
            className="text-text-secondary min-w-0 truncate text-xs"
            title={message.to}
          >
            {localize('com_ui_letibot_rooms_addressed_to', { seat: message.to })}
          </span>
        )}
        {message.pinned != null && (
          <span
            data-testid="letibot-room-pinned-mark"
            title={localize('com_ui_letibot_rooms_pinned_by', { by: message.pinned.by })}
            className="text-text-secondary shrink-0 text-xs"
          >
            <Pin className="inline size-3" aria-hidden="true" />
            <span className="sr-only">
              {localize('com_ui_letibot_rooms_pinned_by', { by: message.pinned.by })}
            </span>
          </span>
        )}
        {marks && (
          <span className="ms-auto flex shrink-0 self-start">
            <LineMenuButton
              state={menu}
              onToggle={() => setMenu((was) => (was === 'none' ? 'menu' : 'none'))}
            />
          </span>
        )}
      </div>
      {words !== '' && (
        <div className="text-text-primary mt-0.5 text-sm break-words whitespace-pre-wrap">
          <RoomText text={words} />
        </div>
      )}
      {pictures.length > 0 && <RoomPictures endpoint={endpoint} pictures={pictures} />}
      <RefChips refs={message.refs ?? []} />
      <RefChips
        refs={filed}
        lead={localize('com_ui_letibot_rooms_filed')}
        testId="letibot-room-filed"
      />
      <Reactions message={message} endpoint={endpoint} room={room} />
      {marks && (
        <LineMenuPanel
          message={message}
          endpoint={endpoint}
          room={room}
          state={menu}
          setState={setMenu}
        />
      )}
      {replies > 0 && (
        <button
          type="button"
          data-testid="letibot-room-thread"
          onClick={() => onOpenThread(message.thread ?? message.seq)}
          className="text-text-secondary hover:text-text-primary focus-visible:ring-text-primary mt-0.5 inline-flex min-h-10 min-w-10 items-center justify-center rounded-md px-2 text-xs font-medium underline outline-hidden focus-visible:ring-2"
        >
          {localize('com_ui_letibot_rooms_replies', { count: replies })}
        </button>
      )}
    </li>
  );
}

/**
 * One room's lines, oldest first with the newest at the bottom, and the composer under them. With
 * `open.peer` it is one dm conversation: the `dm` room's lines with that seat, said back to it.
 *
 * `last` is the window: the read asks for the newest N lines, and "load older" is that window
 * widened, because `since` reads *after* a `seq` — it is how the tail arrives, not how history
 * does. A thread is the same list read with `thread=<root seq>`, replies indented under their root.
 */
export default function RoomView({
  endpoint,
  open,
  title,
  you = '',
  onBack,
  onOpenThread,
  headingId,
}: {
  endpoint: string;
  open: LetibotOpenRoom;
  title?: string;
  you?: string;
  onBack: () => void;
  onOpenThread: (root: number) => void;
  headingId: string;
}) {
  const localize = useLocalize();
  const peer = open.peer ?? null;
  /* Pins, reactions, search and filing belong to a room's own lines, not to a dm conversation. */
  const marks = peer == null;
  const [searching, setSearching] = useState(false);
  const [last, setLast] = useState(peer != null ? DM_PAGE : ROOM_PAGE);
  const { data, isLoading, isFetching, isError, error, refetch } = useLetibotRoomMessagesQuery(
    endpoint,
    open.room,
    { last, thread: open.thread },
  );
  // Its own memo: a fresh `?? []` each render would make every memo below it recompute each render.
  const rows = useMemo(() => {
    const all = data?.messages ?? [];
    return peer != null ? dmLines(all, peer, you) : all;
  }, [data, peer, you]);

  /* What is on screen is read: the mark moves to the newest line this view was handed, on the head
   * when it keeps marks, so the other devices of the account see it read too. */
  const { marks: readMarks, ack, ready: marksReady } = useReadMarks(endpoint);
  /** The view has been put on its opening line; the newest seq it has followed since. */
  const placed = useRef(false);
  const followed = useRef(0);
  /* Lines pushed while the room was closed are already in its cached read: the mark waits until
   * the view has opened on the first of them, or it would move past them unseen. */
  useEffect(() => {
    if (data == null || endpoint === '' || !marksReady) {
      return;
    }
    if (!placed.current && rows.length > 0) {
      return;
    }
    if (peer != null) {
      const newestHere = rows.length > 0 ? rows[rows.length - 1].seq : 0;
      ack({ [dmMarkKey(peer)]: newestHere });
    } else if (open.thread == null) {
      ack({ [open.room]: data.last_seq });
    }
  }, [data, rows, peer, endpoint, open.room, open.thread, ack, marksReady, isFetching]);
  const scroller = useRef<HTMLDivElement | null>(null);
  /** How tall the list was before a widened window landed, so reading older does not jump. */
  const heightBefore = useRef<number | null>(null);

  /** How many replies each root has in what is loaded here — the room's own count, not the box's. */
  const repliesByRoot = useMemo(() => {
    const counts = new Map<number, number>();
    for (const row of rows) {
      if (row.thread != null) {
        counts.set(row.thread, (counts.get(row.thread) ?? 0) + 1);
      }
    }
    return counts;
  }, [rows]);

  const newest = rows.length > 0 ? rows[rows.length - 1].seq : 0;

  const atNewest = useRef(true);
  /** Lines from others that arrived while the reader was scrolled up. */
  const [fresh, setFresh] = useState(0);

  const toNewest = () => {
    const el = scroller.current;
    if (el != null) {
      el.scrollTop = el.scrollHeight;
    }
    atNewest.current = true;
    setFresh(0);
  };

  /*
   * Open on the first unread line, else on the newest. A layout effect runs before the effect
   * above moves the mark, so the mark read here is where the reader left the room.
   */
  useLayoutEffect(() => {
    const el = scroller.current;
    // A cached room is refetched on open: placing on the cached lines would miss what is unread.
    if (placed.current || el == null || rows.length === 0 || isFetching || !marksReady) {
      return;
    }
    placed.current = true;
    followed.current = newest;
    let key: string | null = null;
    if (peer != null) {
      key = dmMarkKey(peer);
    } else if (open.thread == null) {
      key = open.room;
    }
    const first = firstUnreadSeq(rows, key == null ? null : (readMarks[key] ?? null));
    const target = first == null ? null : el.querySelector(`[data-seq="${first}"]`);
    if (target == null) {
      el.scrollTop = el.scrollHeight;
    } else {
      el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top;
    }
    atNewest.current = atEnd(el);
  }, [rows, newest, peer, open.room, open.thread, isFetching, marksReady, readMarks]);

  /* A new line: followed when the reader is at the newest or said it, else counted on the pill. */
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!placed.current || el == null || newest <= followed.current) {
      return;
    }
    const added = rows.filter((row) => row.seq > followed.current);
    followed.current = newest;
    const theirs = added.filter((row) => row.author !== OPERATOR).length;
    if (atNewest.current || theirs === 0) {
      el.scrollTop = el.scrollHeight;
      atNewest.current = true;
      setFresh(0);
    } else {
      setFresh((count) => count + theirs);
    }
  }, [newest, rows]);

  /* Where the reader is, kept as they scroll: reaching the newest line clears the pill. */
  useEffect(() => {
    const el = scroller.current;
    if (el == null) {
      return;
    }
    const onScroll = () => {
      atNewest.current = atEnd(el);
      if (atNewest.current) {
        setFresh(0);
      }
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [isLoading]);

  /** Older lines went on top: put the line the reader was on back where it was. */
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el == null || heightBefore.current == null) {
      return;
    }
    el.scrollTop = el.scrollHeight - heightBefore.current;
    heightBefore.current = null;
  }, [rows.length]);

  const loadOlder = () => {
    heightBefore.current = scroller.current?.scrollHeight ?? null;
    setLast((size) => size + ROOM_PAGE);
  };

  const refusal = isError ? roomRefusal(error) : null;
  const backLabel =
    open.thread == null ? 'com_ui_letibot_rooms_back' : 'com_ui_letibot_rooms_back_room';
  /** A full window says the room had more lines than it could hand over. */
  const olderPossible = !isError && (data?.messages.length ?? 0) >= last;

  return (
    <>
      <PanelHeader
        title={open.thread == null ? (title ?? open.room) : `#${open.thread}`}
        titleId={headingId}
        action={
          <span className="flex shrink-0 items-center gap-0.5">
            {marks && open.thread == null && (
              <SearchToggle open={searching} onToggle={() => setSearching((was) => !was)} />
            )}
            <button
              type="button"
              data-testid="letibot-room-back"
              onClick={onBack}
              aria-label={localize(backLabel)}
              className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2"
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </button>
          </span>
        }
      />
      {marks && open.thread == null && !searching && (
        <PinnedStrip endpoint={endpoint} room={open.room} />
      )}
      {searching ? (
        <RoomSearch endpoint={endpoint} room={open.room} onClose={() => setSearching(false)} />
      ) : (
        <>
          <PanelContent
            ref={scroller}
            isLoading={isLoading}
            isEmpty={rows.length === 0}
            skeleton={
              <ul aria-hidden="true">
                {Array.from({ length: 4 }, (_, index) => (
                  <MessageSkeleton key={index} />
                ))}
              </ul>
            }
            empty={
              <p data-testid="letibot-room-empty" className="text-text-secondary px-3 py-2 text-xs">
                {peer != null
                  ? localize('com_ui_letibot_rooms_dm_empty', { seat: peer })
                  : localize('com_ui_letibot_rooms_no_lines')}
              </p>
            }
          >
            <ul
              data-testid="letibot-room-messages"
              data-room={open.room}
              data-peer={peer ?? ''}
              className="px-2"
            >
              {olderPossible && (
                <li>
                  <button
                    type="button"
                    data-testid="letibot-room-older"
                    onClick={loadOlder}
                    disabled={isFetching}
                    className="text-text-secondary hover:text-text-primary inline-flex min-h-10 items-center gap-1 rounded-md text-xs font-medium underline"
                  >
                    {isFetching && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                    {localize('com_ui_letibot_rooms_load_older')}
                  </button>
                </li>
              )}
              {rows.map((message) => (
                <MessageRow
                  key={message.seq}
                  endpoint={endpoint}
                  message={message}
                  replies={repliesByRoot.get(message.seq) ?? 0}
                  filed={marks ? filedRows(message.seq, rows) : []}
                  onOpenThread={onOpenThread}
                  room={open.room}
                  marks={marks}
                />
              ))}
            </ul>
            {isError && (
              <div
                data-testid="letibot-room-failed"
                role="status"
                className="text-status-error flex items-center justify-between gap-2 px-3 py-2 text-xs"
              >
                <span className="break-words">
                  {refusal?.message !== ''
                    ? refusal?.message
                    : localize('com_ui_letibot_rooms_failed')}
                </span>
                <button
                  type="button"
                  data-testid="letibot-room-retry"
                  onClick={() => void refetch()}
                  className="text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md px-2 text-xs underline"
                >
                  {localize('com_ui_letibot_rooms_retry')}
                </button>
              </div>
            )}
          </PanelContent>
          {fresh > 0 && (
            <div className="relative z-10 h-0">
              <button
                type="button"
                data-testid="letibot-room-new-lines"
                onClick={toNewest}
                className="bg-surface-inverted text-text-inverted hover:bg-surface-inverted-hover focus-visible:ring-text-primary absolute inset-x-0 bottom-2 mx-auto inline-flex min-h-10 w-fit items-center gap-1 rounded-full px-3 text-xs font-medium shadow-md outline-hidden focus-visible:ring-2"
              >
                {localize('com_ui_letibot_rooms_new_lines')}
                <ArrowDown className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
          <RoomComposer endpoint={endpoint} room={open.room} thread={open.thread} to={peer} />
        </>
      )}
    </>
  );
}
