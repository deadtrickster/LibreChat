import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Search } from 'lucide-react';
import { Skeleton, disabledInkClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import useOpenLetibotSession from '~/hooks/Letibot/useOpenLetibotSession';
import {
  letibotSeatTodosKey,
  letibotSeatsKey,
  moveLetibotSeatTodo,
  seatRefusal,
  useFileLetibotSeatTodo,
  useLetibotSeatTodosQuery,
} from '~/data-provider/Letibot/seats';
import type { LetibotSeatTodo } from '~/data-provider/Letibot/seats';
import { useLetibotSessionsQuery } from '~/data-provider/Letibot/sessions';
import type { LetibotSession } from '~/data-provider/Letibot/sessions';
import { cn } from '~/utils';
import BoardRow from './BoardRow';
import type { BoardLinks } from './BoardRow';
import { BOARD_FILTERS, ageWords, boardCounts, rowIsDone, visibleRows } from './rows';
import type { BoardCounts, BoardFilter, WaitTarget } from './rows';

/** The board's counts in words, the zero ones left out: `2 for you · 9 doing · 142 open`. */
export function countWords(localize: ReturnType<typeof useLocalize>, counts: BoardCounts): string {
  const parts: string[] = [];
  if (counts.for_you > 0) {
    parts.push(localize('com_ui_letibot_board_count_you', { count: counts.for_you }));
  }
  if (counts.doing > 0) {
    parts.push(localize('com_ui_letibot_board_doing_count', { count: counts.doing }));
  }
  parts.push(localize('com_ui_letibot_board_count_open', { count: counts.open }));
  return parts.join(' · ');
}

/** When the board was written, in the words of its age. */
export function updatedWords(localize: ReturnType<typeof useLocalize>, ageMs: number): string {
  return ageMs < 60_000
    ? localize('com_ui_letibot_board_updated_now')
    : localize('com_ui_letibot_board_updated', { age: ageWords(ageMs) });
}

/** A long board draws this many rows, then offers the rest. */
export const ROWS_PAGE = 60;

const FILTER_LABEL: Record<BoardFilter, TranslationKeys> = {
  for_you: 'com_ui_letibot_board_filter_for_you',
  doing: 'com_ui_letibot_board_filter_doing',
  open: 'com_ui_letibot_board_filter_open',
  mine: 'com_ui_letibot_board_filter_mine',
  quiet: 'com_ui_letibot_board_filter_quiet',
  done: 'com_ui_letibot_board_filter_done',
};

const FILTER_EMPTY: Record<BoardFilter, TranslationKeys> = {
  for_you: 'com_ui_letibot_board_empty_for_you',
  doing: 'com_ui_letibot_board_empty_doing',
  open: 'com_ui_letibot_boards_no_rows',
  mine: 'com_ui_letibot_board_empty_mine',
  quiet: 'com_ui_letibot_board_empty_quiet',
  done: 'com_ui_letibot_board_empty_done',
};

/** The view chips: each says how many rows it holds; `done` counts once it has been read. */
export function BoardFilters({
  counts,
  doneKnown,
  value,
  onChange,
  filters = BOARD_FILTERS,
}: {
  counts: BoardCounts;
  doneKnown: boolean;
  value: BoardFilter;
  onChange: (filter: BoardFilter) => void;
  filters?: readonly BoardFilter[];
}) {
  const localize = useLocalize();
  return (
    <div
      role="tablist"
      aria-label={localize('com_ui_letibot_board_filters')}
      data-testid="letibot-board-filters"
      className="flex min-w-0 flex-wrap gap-1"
    >
      {filters.map((filter) => {
        const count = filter === 'done' && !doneKnown ? null : counts[filter];
        if (count === 0 && filter !== 'open' && filter !== value) {
          return null;
        }
        const active = filter === value;
        return (
          <button
            key={filter}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid="letibot-board-filter"
            data-filter={filter}
            onClick={() => onChange(filter)}
            className={cn(
              'focus-visible:ring-text-primary inline-flex min-h-10 items-center gap-1 rounded-full border px-2.5 text-xs font-medium outline-hidden focus-visible:ring-2 md:min-h-7',
              active
                ? 'bg-surface-inverted text-text-inverted border-transparent'
                : 'border-border-medium text-text-secondary hover:bg-surface-hover',
              !active && filter === 'for_you' && 'border-status-warning/50 text-status-warning',
            )}
          >
            {localize(FILTER_LABEL[filter])}
            {count != null && <span className="tabular-nums opacity-80">{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** The operator's row, added at the top of the board: the route a room line files through. */
function AddRow({ endpoint, seatId }: { endpoint: string; seatId: string }) {
  const localize = useLocalize();
  const file = useFileLetibotSeatTodo(endpoint);
  const [text, setText] = useState('');
  const submit = () => {
    const words = text.trim();
    if (words === '' || file.isLoading) {
      return;
    }
    file.mutate({ seatId, filing: { content: words } }, { onSuccess: () => setText('') });
  };
  return (
    <form
      data-testid="letibot-board-add"
      className="flex min-w-0 items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <input
        type="text"
        data-testid="letibot-board-add-input"
        value={text}
        maxLength={1000}
        onChange={(event) => setText(event.target.value)}
        placeholder={localize('com_ui_letibot_board_add_placeholder')}
        aria-label={localize('com_ui_letibot_board_add')}
        className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-tertiary min-h-10 min-w-0 flex-1 rounded-lg border px-2 text-sm md:min-h-8"
      />
      <button
        type="submit"
        data-testid="letibot-board-add-submit"
        disabled={text.trim() === '' || file.isLoading}
        aria-label={localize('com_ui_letibot_board_add')}
        className={cn(
          'border-border-medium text-text-primary hover:bg-surface-hover focus-visible:ring-text-primary inline-flex size-10 shrink-0 items-center justify-center rounded-lg border outline-hidden focus-visible:ring-2 md:size-8',
          disabledInkClasses,
        )}
      >
        {file.isLoading ? (
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
        ) : (
          <Plus className="size-4" aria-hidden="true" />
        )}
      </button>
      {file.isError && (
        <span
          role="status"
          data-testid="letibot-board-add-error"
          className="text-status-error text-xs"
        >
          {seatRefusal(file.error).message || localize('com_ui_letibot_todo_write_failed')}
        </span>
      )}
    </form>
  );
}

/** Set every quiet row aside, one move at a time, after a second press says yes. */
function SetAsideAll({
  endpoint,
  seatId,
  rows,
}: {
  endpoint: string;
  seatId: string;
  rows: LetibotSeatTodo[];
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const [armed, setArmed] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [refused, setRefused] = useState('');
  const theirs = rows.filter((row) => row.by !== 'operator' && row.status !== 'postponed');
  if (theirs.length === 0) {
    return null;
  }
  const run = async () => {
    setRefused('');
    setDone(0);
    for (const [index, row] of theirs.entries()) {
      try {
        await moveLetibotSeatTodo(endpoint, seatId, { content: row.content, status: 'postponed' });
      } catch (error) {
        setRefused(seatRefusal(error).message || localize('com_ui_letibot_boards_move_failed'));
        break;
      }
      setDone(index + 1);
    }
    setArmed(false);
    setDone(null);
    queryClient.invalidateQueries({ queryKey: letibotSeatTodosKey(endpoint, seatId) });
    queryClient.invalidateQueries({ queryKey: letibotSeatsKey(endpoint) });
  };
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-2 text-xs"
      data-testid="letibot-board-aside-all"
    >
      <span className="text-text-secondary">{localize('com_ui_letibot_board_quiet_hint')}</span>
      <button
        type="button"
        data-testid="letibot-board-aside-all-button"
        data-armed={armed}
        disabled={done != null}
        onClick={() => (armed ? void run() : setArmed(true))}
        className={cn(
          'focus-visible:ring-text-primary inline-flex min-h-10 items-center gap-1 rounded-lg border px-2 font-medium outline-hidden focus-visible:ring-2 md:min-h-7',
          armed
            ? 'border-status-warning text-status-warning'
            : 'border-border-medium text-text-primary hover:bg-surface-hover',
          disabledInkClasses,
        )}
      >
        {done != null && <Loader2 className="size-3 animate-spin" aria-hidden="true" />}
        {done != null
          ? localize('com_ui_letibot_board_aside_progress', { done, count: theirs.length })
          : localize(
              armed ? 'com_ui_letibot_board_aside_confirm' : 'com_ui_letibot_board_aside_all',
              {
                count: theirs.length,
              },
            )}
      </button>
      {refused !== '' && (
        <span
          role="status"
          data-testid="letibot-board-aside-error"
          className="text-status-error break-words"
        >
          {refused}
        </span>
      )}
    </div>
  );
}

/** A head-api session for a child id: the id itself, or the same id with its box in front. */
export function findSession(sessions: LetibotSession[], id: string): LetibotSession | null {
  const bare = id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
  return sessions.find((s) => s.id === id || s.id === bare || s.id.endsWith(`/${bare}`)) ?? null;
}

/** Wait chips' doors, shared by a board in the panel and on the page. */
export function useBoardLinks(
  endpoint: string,
  onOpenSeat: (seat: string) => void,
  onJumpRow: (content: string) => void,
  wantSessions: boolean,
): BoardLinks {
  const sessionsQuery = useLetibotSessionsQuery(wantSessions ? endpoint : '');
  const openSession = useOpenLetibotSession(endpoint);
  const sessions = sessionsQuery.data?.sessions ?? [];
  return {
    reachable: (target: NonNullable<WaitTarget>) =>
      target.type !== 'session' || findSession(sessions, target.id) != null,
    open: (target: NonNullable<WaitTarget>) => {
      if (target.type === 'session') {
        const session = findSession(sessions, target.id);
        if (session != null) {
          void openSession(session);
        }
      } else if (target.type === 'seat') {
        onOpenSeat(target.seat);
      } else {
        onJumpRow(target.content);
      }
    },
    sessionTitle: (id: string) => {
      const session = findSession(sessions, id);
      return session != null && session.title !== '' ? session.title : null;
    },
  };
}

/** Now, moved on once a minute: ages and quiet rows follow the clock without a render per second. */
export function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** The box head-api's `no_board` sentence names: `... is on \`box\`; ...`. */
export function boardBoxFrom(message: string): string {
  return /is on `([^`]+)`/.exec(message)?.[1] ?? '';
}

/** A board another box keeps: a fact about where it lives, not a failure. */
export function BoardElsewhere({ box }: { box: string }) {
  const localize = useLocalize();
  return (
    <p
      data-testid="letibot-seat-board-remote"
      data-box={box}
      className="text-text-secondary py-1 text-xs break-words"
    >
      {localize('com_ui_letibot_boards_board_remote', { box })}
    </p>
  );
}

function BoardSkeleton() {
  return (
    <ul aria-hidden="true">
      {Array.from({ length: 3 }, (_, index) => (
        <li key={index} className="flex gap-2 py-2">
          <Skeleton className="size-4 rounded-full" />
          <div className="flex-1">
            <Skeleton className="h-3.5 w-3/4 rounded" />
            <Skeleton className="mt-1.5 h-3 w-1/3 rounded" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * One seat's board: counts, view chips, a text filter, the operator's add, and the rows in reading
 * order (questions, work in progress, the rest newest first). Finished rows are read only when the
 * Done view asks for them.
 */
export default function SeatBoard({
  endpoint,
  seatId,
  box = '',
  onOpenSeat,
}: {
  endpoint: string;
  seatId: string;
  /** The seat's box, for the note a board kept elsewhere gets. */
  box?: string;
  onOpenSeat: (seat: string) => void;
}) {
  const localize = useLocalize();
  const now = useMinuteClock();
  const [chosen, setChosen] = useState<BoardFilter | null>(null);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(ROWS_PAGE);
  const [flash, setFlash] = useState<string | null>(null);
  const list = useRef<HTMLUListElement | null>(null);
  const open = useLetibotSeatTodosQuery(endpoint, seatId);
  const all = useLetibotSeatTodosQuery(endpoint, seatId, { all: true, enabled: chosen === 'done' });
  const doneKnown = all.isSuccess;
  /* Open by default: questions read first in it, and an answered row stays in view. */
  const filter = chosen ?? 'open';
  /* A read that is switched off answers to no invalidation, so every view draws from the read that
   * is live for it. The finished-rows read is only on inside Done: outside it, it holds the count
   * of finished rows and never the rows on screen. */
  const rows = useMemo(() => {
    if (filter === 'done' && all.data != null) {
      return all.data.rows;
    }
    return open.data?.rows ?? [];
  }, [filter, all.data, open.data]);
  const counts = useMemo(() => {
    const counted = boardCounts(rows, now);
    if (all.data != null) {
      counted.done = all.data.rows.filter(rowIsDone).length;
    }
    return counted;
  }, [rows, all.data, now]);
  const shown = useMemo(() => visibleRows(rows, filter, query, now), [rows, filter, query, now]);
  const wantSessions = rows.some((row) => row.needs.some((need) => need.kind === 'child'));

  useEffect(() => {
    if (flash == null) {
      return;
    }
    const el = Array.from(list.current?.children ?? []).find(
      (child) => (child as HTMLElement).dataset.content === flash,
    );
    el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    const timer = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(timer);
  }, [flash, filter]);

  /* A row wait can name a finished row: the finished-rows read holds it once it has been taken. */
  const onBoard = (content: string): boolean =>
    rows.some((row) => row.content.trim() === content.trim()) ||
    (all.data?.rows ?? []).some((row) => row.content.trim() === content.trim());

  const jumpRow = (content: string) => {
    const wanted = content.trim();
    const target =
      rows.find((row) => row.content.trim() === wanted) ??
      (all.data?.rows ?? []).find((row) => row.content.trim() === wanted);
    if (target == null) {
      return;
    }
    if (!visibleRows([target], filter, query, now).length) {
      setQuery('');
      setChosen(rowIsDone(target) ? 'done' : 'open');
    }
    setLimit(Number.MAX_SAFE_INTEGER);
    setFlash(target.content);
  };
  const seatLinks = useBoardLinks(endpoint, onOpenSeat, jumpRow, wantSessions);
  /* A row wait leads somewhere only while that row is on this board. */
  const links: BoardLinks = {
    ...seatLinks,
    reachable: (target) =>
      target.type === 'row' ? onBoard(target.content) : seatLinks.reachable(target),
  };
  const refusal = open.isError ? seatRefusal(open.error) : null;
  const updated = open.data?.updated_ms ?? null;

  if (open.isLoading) {
    return <BoardSkeleton />;
  }
  if (refusal?.code === 'no_board') {
    return (
      <BoardElsewhere
        box={box || boardBoxFrom(refusal.message) || localize('com_ui_letibot_rooms_unknown_box')}
      />
    );
  }
  if (open.isError) {
    return (
      <div
        data-testid="letibot-seat-board-failed"
        role="status"
        className="text-status-error flex items-center justify-between gap-2 py-1 text-xs"
      >
        <span className="break-words">
          {refusal?.message || localize('com_ui_letibot_boards_board_failed')}
        </span>
        <button
          type="button"
          data-testid="letibot-seat-board-retry"
          onClick={() => void open.refetch()}
          className="text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md px-2 text-xs underline"
        >
          {localize('com_ui_letibot_boards_retry')}
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="letibot-seat-board-rows"
      data-filter={filter}
      className="flex min-w-0 flex-col gap-2"
    >
      <p data-testid="letibot-board-counts" className="text-text-secondary text-xs tabular-nums">
        {countWords(localize, counts)}
        {updated != null && (
          <span data-testid="letibot-board-updated">
            {' · '}
            {updatedWords(localize, now - updated)}
          </span>
        )}
      </p>
      <BoardFilters
        counts={counts}
        doneKnown={doneKnown}
        value={filter}
        onChange={(next) => {
          setChosen(next);
          setLimit(ROWS_PAGE);
        }}
      />
      <AddRow endpoint={endpoint} seatId={seatId} />
      {rows.length > 8 && (
        <label className="border-border-medium bg-surface-primary flex min-h-10 min-w-0 items-center gap-1.5 rounded-lg border px-2 md:min-h-8">
          <Search className="text-text-tertiary size-3.5 shrink-0" aria-hidden="true" />
          <input
            type="search"
            data-testid="letibot-board-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={localize('com_ui_letibot_board_search')}
            aria-label={localize('com_ui_letibot_board_search')}
            className="text-text-primary placeholder:text-text-tertiary h-10 min-w-0 flex-1 bg-transparent text-sm outline-hidden md:h-8"
          />
        </label>
      )}
      {filter === 'quiet' && <SetAsideAll endpoint={endpoint} seatId={seatId} rows={shown} />}
      {filter === 'done' && all.isLoading && <BoardSkeleton />}
      {shown.length === 0 && !(filter === 'done' && all.isLoading) && (
        <p data-testid="letibot-seat-board-empty" className="text-text-secondary py-2 text-xs">
          {localize(
            query.trim() !== '' ? 'com_ui_letibot_board_empty_search' : FILTER_EMPTY[filter],
          )}
        </p>
      )}
      <ul ref={list} data-testid="letibot-seat-todos" className="min-w-0">
        {shown.slice(0, limit).map((row, index) => (
          <BoardRow
            key={`${row.content}-${index}`}
            endpoint={endpoint}
            seatId={seatId}
            row={row}
            now={now}
            links={links}
            flash={flash === row.content}
          />
        ))}
      </ul>
      {shown.length > limit && (
        <button
          type="button"
          data-testid="letibot-board-more"
          onClick={() => setLimit((n) => n + ROWS_PAGE)}
          className="text-text-primary hover:bg-surface-hover inline-flex min-h-10 items-center justify-center rounded-lg text-xs font-medium underline md:min-h-8"
        >
          {localize('com_ui_letibot_board_show_more', { count: shown.length - limit })}
        </button>
      )}
    </div>
  );
}
