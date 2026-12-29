import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useAtomValue } from 'jotai';
import { ArrowDown, ArrowLeft, Loader2 } from 'lucide-react';
import { Skeleton } from '@librechat/client';
import { PanelContent } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import {
  DM_PAGE,
  ROOM_PAGE,
  roomRefusal,
  fetchLetibotRoomMessages,
  useLetibotRoomMessagesQuery,
} from '~/data-provider/Letibot/rooms';
import type { LetibotRoomMessage, LetibotSeat } from '~/data-provider/Letibot/rooms';
import RoomComposer from './Composer';
import { AgentBadge, Facepile, RoomAvatar } from './Avatar';
import { DaySeparator, RoomGroup } from './Lines';
import { PinnedStrip, RoomSearch, SearchToggle } from './RoomTools';
import {
  atEnd,
  dmLines,
  dmMarkKey,
  firstUnreadSeq,
  mergeLines,
  olderPage,
  OPERATOR,
} from './model';
import useReadMarks from './readMarks';
import {
  buildTimeline,
  findSeat,
  isPerson,
  recentAuthors,
  seatPresence,
  shortName,
} from './timeline';
import type { Presence } from './timeline';
import type { LetibotOpenRoom } from './state';
import { repeatsAnnouncement } from '../bannerModel';
import { letibotAnnouncementsAtom } from '../state';

function MessageSkeleton() {
  return (
    <li aria-hidden="true" className="flex gap-2 px-1 py-2">
      <Skeleton className="size-8 shrink-0 rounded-full" />
      <div className="flex-1">
        <Skeleton className="h-3 w-1/3 rounded" />
        <Skeleton className="mt-1.5 h-3 w-3/4 rounded" />
      </div>
    </li>
  );
}

/** How many dm room pages one "load older" reads looking for a line with this peer. */
const DM_PAGES_PER_PRESS = 5;

const PRESENCE_LABEL: Record<Presence, TranslationKeys> = {
  live: 'com_ui_letibot_rooms_presence_live',
  held: 'com_ui_letibot_rooms_presence_held',
  asleep: 'com_ui_letibot_rooms_presence_asleep',
};

/**
 * The room's head: back, then who this is. A dm names the peer with its presence and, for an
 * agent, the badge; a group room its member count and the newest voices; a thread says so.
 */
function RoomHeader({
  title,
  headingId,
  backLabel,
  onBack,
  peer,
  seat,
  members,
  faces,
  thread,
  action,
}: {
  title: string;
  headingId: string;
  backLabel: TranslationKeys;
  onBack: () => void;
  peer: string | null;
  seat: LetibotSeat | undefined;
  members: number | null;
  faces: string[];
  thread: boolean;
  action?: ReactNode;
}) {
  const localize = useLocalize();
  const presence = peer != null ? seatPresence(seat) : null;
  const agent = peer != null && seat != null && !isPerson(seat.kind);
  let detail = '';
  if (thread) {
    detail = '';
  } else if (peer != null) {
    detail = presence != null ? localize(PRESENCE_LABEL[presence]) : '';
  } else if (members != null) {
    detail = localize('com_ui_letibot_rooms_members', { count: members });
  }
  return (
    <div
      data-testid="letibot-room-header"
      data-presence={presence ?? undefined}
      className="border-border-light flex min-h-12 shrink-0 items-center gap-2 border-b px-2 pb-2"
    >
      <button
        type="button"
        data-testid="letibot-room-back"
        onClick={onBack}
        aria-label={localize(backLabel)}
        className="text-text-secondary hover:bg-surface-hover hover:text-text-primary focus-visible:ring-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg outline-hidden focus-visible:ring-2"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
      </button>
      {peer != null && <RoomAvatar handle={peer} presence={presence} />}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <h2
            id={headingId}
            title={peer ?? title}
            className="text-text-primary min-w-0 truncate text-sm font-semibold"
          >
            {peer != null ? shortName(peer) : title}
          </h2>
          {agent && <AgentBadge />}
        </div>
        {detail !== '' && (
          <p
            data-testid="letibot-room-header-detail"
            className="text-text-secondary truncate text-xs"
          >
            {detail}
          </p>
        )}
      </div>
      {peer == null && !thread && <Facepile handles={faces} />}
      {action}
    </div>
  );
}

/**
 * One room's lines, oldest first with the newest at the bottom, and the composer under them. With
 * `open.peer` it is one dm conversation: the `dm` room's lines with that seat, said back to it.
 *
 * `last` is the window the live stream fills. "load older" reads pages with `before` beside it and
 * keeps them, so an empty or failed page never takes a line off the screen. A thread is the same
 * list read with `thread=<root seq>`, replies indented under their root.
 */
export default function RoomView({
  endpoint,
  open,
  title,
  you = '',
  onBack,
  onOpenThread,
  headingId,
  seats = [],
  members = null,
}: {
  endpoint: string;
  open: LetibotOpenRoom;
  title?: string;
  you?: string;
  onBack: () => void;
  onOpenThread: (root: number) => void;
  headingId: string;
  /** The live seats from `who`, for a dm's presence and badge. */
  seats?: LetibotSeat[];
  /** The room's member count, for a group room's header. */
  members?: number | null;
}) {
  const localize = useLocalize();
  const peer = open.peer ?? null;
  /* Pins, reactions, search and filing belong to a room's own lines, not to a dm conversation. */
  const marks = peer == null;
  const [searching, setSearching] = useState(false);
  const last = peer != null ? DM_PAGE : ROOM_PAGE;
  const { data, isLoading, isFetching, isError, error, refetch } = useLetibotRoomMessagesQuery(
    endpoint,
    open.room,
    { last, thread: open.thread },
  );
  /** Pages read back from the window's oldest line; the dm room's raw lines, every peer's. */
  const [older, setOlder] = useState<LetibotRoomMessage[]>([]);
  const [olderEnd, setOlderEnd] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  /* The window drops its oldest lines as new ones are pushed: once pages are loaded under it,
   * those lines are kept with them, or a gap would open between the two. */
  const windowBefore = useRef<LetibotRoomMessage[]>([]);
  useEffect(() => {
    const now = data?.messages ?? [];
    const kept = new Set(now.map((line) => line.seq));
    const slid = windowBefore.current.filter((line) => !kept.has(line.seq));
    windowBefore.current = now;
    if (slid.length > 0) {
      setOlder((pages) => (pages.length === 0 ? pages : mergeLines(pages, slid)));
    }
  }, [data]);
  const announced = useAtomValue(letibotAnnouncementsAtom);
  // Its own memo: a fresh `?? []` each render would make every memo below it recompute each render.
  const loaded = useMemo(() => mergeLines(older, data?.messages ?? []), [older, data]);
  const rows = useMemo(() => {
    const all = loaded;
    if (peer != null) {
      return dmLines(all, peer, you);
    }
    /* The pinned line stays where it was said; a copy of it elsewhere in the room is not drawn. */
    const pins = announced.filter((a) => a.room === open.room);
    return pins.length === 0
      ? all
      : all.filter(
          (line) =>
            pins.some((pin) => pin.seq === line.seq) || !repeatsAnnouncement(line.text, pins),
        );
  }, [loaded, peer, you, announced, open.room]);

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

  const timeline = useMemo(() => buildTimeline(rows, you), [rows, you]);
  const roots = useMemo(() => new Map(rows.map((row) => [row.seq, row])), [rows]);
  const faces = useMemo(() => recentAuthors(rows, you), [rows, you]);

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

  /*
   * One page under the oldest loaded line. In a dm the page is the whole dm room's, so pages are
   * read until one holds a line with this peer, a few at most per press.
   */
  const loadOlder = async () => {
    const oldest = loaded[0]?.seq;
    if (olderBusy || oldest == null) {
      return;
    }
    heightBefore.current = scroller.current?.scrollHeight ?? null;
    setOlderBusy(true);
    setOlderFailed(false);
    const found: LetibotRoomMessage[] = [];
    let cursor = oldest;
    let end = false;
    try {
      for (let read = 0; read < (peer != null ? DM_PAGES_PER_PRESS : 1); read += 1) {
        const page = await fetchLetibotRoomMessages(endpoint, open.room, {
          last,
          thread: open.thread,
          before: cursor,
        });
        const step = olderPage(page.messages, cursor, last);
        found.push(...step.lines);
        end = step.end;
        if (end || (peer != null && dmLines(step.lines, peer, you).length > 0)) {
          break;
        }
        cursor = step.lines[0].seq;
      }
    } catch {
      setOlderFailed(true);
    }
    const shown = peer != null ? dmLines(found, peer, you) : found;
    if (shown.length === 0) {
      heightBefore.current = null;
    }
    if (found.length > 0) {
      setOlder((pages) => mergeLines(found, pages));
    }
    setOlderEnd(end);
    setOlderBusy(false);
  };

  const refusal = isError ? roomRefusal(error) : null;
  const backLabel =
    open.thread == null ? 'com_ui_letibot_rooms_back' : 'com_ui_letibot_rooms_back_room';
  /** A full window says the room had more lines than it could hand over; an empty page says not. */
  const olderPossible =
    data != null && !olderEnd && (older.length > 0 || data.messages.length >= last);

  return (
    <>
      <RoomHeader
        title={open.thread == null ? (title ?? open.room) : localize('com_ui_letibot_rooms_thread')}
        headingId={headingId}
        backLabel={backLabel}
        onBack={onBack}
        peer={open.thread == null ? peer : null}
        seat={peer != null ? findSeat(seats, peer) : undefined}
        members={members}
        faces={faces}
        thread={open.thread != null}
        action={
          marks && open.thread == null ? (
            <SearchToggle open={searching} onToggle={() => setSearching((was) => !was)} />
          ) : undefined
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
              className="font-theme-ui px-3 pt-1 pb-2"
            >
              {olderPossible && (
                <li>
                  <button
                    type="button"
                    data-testid="letibot-room-older"
                    onClick={() => void loadOlder()}
                    disabled={olderBusy}
                    className="text-text-secondary hover:text-text-primary inline-flex min-h-10 items-center gap-1 rounded-md text-xs font-medium underline"
                  >
                    {olderBusy && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
                    {localize('com_ui_letibot_rooms_load_older')}
                  </button>
                  {olderFailed && (
                    <span
                      data-testid="letibot-room-older-failed"
                      role="status"
                      className="text-status-error ms-2 text-xs"
                    >
                      {localize('com_ui_letibot_rooms_older_failed')}
                    </span>
                  )}
                </li>
              )}
              {timeline.map((item) =>
                item.type === 'day' ? (
                  <DaySeparator key={item.key} item={item} />
                ) : (
                  <RoomGroup
                    key={item.key}
                    endpoint={endpoint}
                    group={item}
                    you={you}
                    dm={peer != null}
                    inThread={open.thread != null}
                    roots={roots}
                    rows={rows}
                    room={open.room}
                    marks={marks}
                    repliesByRoot={repliesByRoot}
                    onOpenThread={onOpenThread}
                  />
                ),
              )}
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
