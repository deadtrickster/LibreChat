import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Lock } from 'lucide-react';
import { Skeleton } from '@librechat/client';
import { PanelContent, PanelHeader } from '~/components/ui';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import { cn } from '~/utils';
import {
  letibotErrorCode,
  useLetibotSessionsQuery,
  useWakeLetibotSessionMutation,
} from '~/data-provider/Letibot/sessions';
import type { LetibotSession, LetibotSessionState } from '~/data-provider/Letibot/sessions';
import useLetibotEndpoint from '~/hooks/Letibot/useLetibotEndpoint';
import useOpenLetibotSession from '~/hooks/Letibot/useOpenLetibotSession';
import { relativeActivity } from './activity';

/** A live session's dot: its state's colour. A session that is not live is an empty ring. */
const STATE_DOT: Record<LetibotSessionState, string> = {
  running: 'bg-status-info animate-pulse',
  asking: 'bg-status-warning',
  idle: 'bg-status-success',
  stopped: 'bg-transparent ring-1 ring-text-tertiary',
};

const STATE_LABEL: Record<LetibotSessionState, TranslationKeys> = {
  running: 'com_ui_letibot_session_running',
  asking: 'com_ui_letibot_session_asking',
  idle: 'com_ui_letibot_session_idle',
  stopped: 'com_ui_letibot_session_stopped',
};

/**
 * The box a session runs on, named as the rooms and boards lists name boxes: the head's `host` for
 * a placed session, else the `@box` of its handle. `local` means the head's own box.
 */
export function sessionBox(session: LetibotSession): string {
  if (session.host !== '' && session.host !== 'local') {
    return session.host;
  }
  const at = session.model_id.lastIndexOf('@');
  return at > 0 ? session.model_id.slice(at + 1) : '';
}

/** The folder a session works in, by its last name: `~/src/letibot` reads `letibot`. */
export function sessionFolder(session: LetibotSession): string {
  const parts = session.workspace.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

/**
 * Where a held session is held, for the row's tooltip: the holding daemon's folder when head-api
 * knows it, else the holder's pid. Empty for a session nobody else holds.
 */
export function heldTooltip(
  session: LetibotSession,
  localize: ReturnType<typeof useLocalize>,
): string {
  const hold = session.held;
  if (hold == null) {
    return '';
  }
  if (hold.head != null && hold.head !== '') {
    return localize('com_ui_letibot_sessions_held_head', { head: hold.head, pid: hold.pid });
  }
  return localize('com_ui_letibot_sessions_held_pid', { pid: hold.pid });
}

/** A held row is neither live nor wakeable: another process owns it. */
export const isHeldElsewhere = (session: LetibotSession): boolean =>
  !session.live && session.held != null;

/** Past this many sessions the panel offers a filter. */
export const SESSION_FILTER_AT = 8;

/** Whether a session matches the filter: its title, folder, box, handle or model. */
export function sessionMatches(session: LetibotSession, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === '') {
    return true;
  }
  return [session.title, sessionFolder(session), sessionBox(session), session.model_id, session.llm]
    .join('\n')
    .toLowerCase()
    .includes(needle);
}

/**
 * Sessions grouped by box, the boxes in name order so a group never moves when another box gets
 * busier, a session with no box last. Inside a group the head's newest-first order stands.
 */
export function sessionGroups(sessions: LetibotSession[]): [string, LetibotSession[]][] {
  const byBox = new Map<string, LetibotSession[]>();
  for (const session of sessions) {
    const box = sessionBox(session);
    const rows = byBox.get(box);
    if (rows != null) {
      rows.push(session);
    } else {
      byBox.set(box, [session]);
    }
  }
  return [...byBox.entries()].sort(
    ([a], [b]) => Number(a === '') - Number(b === '') || a.localeCompare(b),
  );
}

/** The refusal the panel answers by name; every other one gets the plain sentence. */
const WAKE_FAILURE: Record<string, TranslationKeys> = {
  held_elsewhere: 'com_ui_letibot_sessions_held',
  not_in_store: 'com_ui_letibot_sessions_gone',
  not_owner: 'com_ui_letibot_sessions_not_owner',
};

/** Stands in for the rows that are on their way: a dot, a title, a line of detail. */
function SessionRowSkeleton() {
  return (
    <li aria-hidden="true" className="flex items-center gap-2 px-2 py-1.5">
      <Skeleton className="size-2 rounded-full" />
      <div className="flex-1">
        <Skeleton className="h-3.5 w-2/3 rounded" />
        <Skeleton className="mt-1 h-3 w-1/3 rounded" />
      </div>
    </li>
  );
}

export function SessionRow({
  endpoint,
  session,
  showBox = false,
}: {
  endpoint: string;
  session: LetibotSession;
  /** Name the box on the detail line, where the list is not grouped by box. */
  showBox?: boolean;
}) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const [failure, setFailure] = useState('');
  const wake = useWakeLetibotSessionMutation(endpoint);
  const openSession = useOpenLetibotSession(endpoint);
  const held = isHeldElsewhere(session);

  const run = () => {
    if (session.live) {
      void openSession(session);
      return;
    }
    if (held) {
      return;
    }
    setFailure('');
    wake.mutate(
      { sessionId: session.id },
      {
        onSuccess: (woken) => void openSession(woken),
        onError: (error) => setFailure(letibotErrorCode(error)),
      },
    );
  };

  /** Only the row that was clicked shows itself as waking. */
  const waking = wake.isLoading && wake.variables?.sessionId === session.id;
  const folder = sessionFolder(session);
  const title =
    session.title !== '' ? session.title : folder || localize('com_ui_letibot_sessions_untitled');
  /* A held row names its holder in its own badge, so the detail line does not repeat a state. */
  let stateWord = localize('com_ui_letibot_session_asleep');
  if (session.live) {
    stateWord = localize(STATE_LABEL[session.state]);
  } else if (held) {
    stateWord = '';
  }
  const detail = [
    stateWord,
    folder !== title ? folder : '',
    session.llm,
    relativeActivity(session.last_activity_ms, i18n.language),
  ]
    .filter(Boolean)
    .join(' · ');
  const heldWords = held
    ? localize('com_ui_letibot_sessions_held_on', { box: session.held?.box ?? '' })
    : '';
  const heldTip = heldTooltip(session, localize);

  let dot = 'border-border-heavy border';
  if (session.live) {
    dot = STATE_DOT[session.state];
  }

  const body = (
    <>
      {held ? (
        <Lock
          aria-hidden="true"
          data-testid="letibot-session-held-icon"
          className="text-text-secondary size-3 shrink-0"
        />
      ) : (
        <span
          aria-hidden="true"
          data-testid="letibot-session-dot"
          className={cn('size-2 shrink-0 rounded-full', dot)}
        />
      )}
      <span className="min-w-0 flex-1">
        <span className="text-text-primary block truncate text-sm font-medium">{title}</span>
        <span
          data-testid="letibot-session-detail"
          className="text-text-secondary block truncate text-xs"
        >
          {detail}
        </span>
      </span>
      {session.open_cards > 0 && (
        <span
          data-testid="letibot-session-cards"
          title={localize('com_ui_letibot_sessions_cards', { count: session.open_cards })}
          aria-label={localize('com_ui_letibot_sessions_cards', { count: session.open_cards })}
          className="bg-status-warning-subtle text-status-warning shrink-0 rounded-full px-1.5 text-xs"
        >
          {session.open_cards}
        </span>
      )}
      {held && (
        <span
          data-testid="letibot-session-held"
          title={heldTip}
          className="text-text-secondary max-w-[45%] shrink-0 truncate text-xs font-medium"
        >
          {heldWords}
        </span>
      )}
      {!session.live && !held && (
        <span
          data-testid="letibot-session-wake"
          className="text-text-secondary shrink-0 text-xs font-medium"
        >
          {waking ? (
            <span className="inline-flex items-center gap-1">
              <Loader2 className="size-3 animate-spin" aria-hidden="true" />
              {localize('com_ui_letibot_sessions_waking')}
            </span>
          ) : (
            localize('com_ui_letibot_sessions_wake')
          )}
        </span>
      )}
    </>
  );

  return (
    <li
      data-testid="letibot-session-row"
      data-session-id={session.id}
      data-state={session.state}
      data-live={session.live}
      data-held={held}
    >
      <button
        type="button"
        onClick={run}
        className="hover:bg-surface-hover focus-visible:ring-text-primary flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-hidden focus-visible:ring-2"
      >
        <span
          aria-hidden="true"
          className={cn('size-2 shrink-0 rounded-full', STATE_DOT[session.state])}
        />
        <span className="sr-only">{localize(STATE_LABEL[session.state])}</span>
        <span className="min-w-0 flex-1">
          <span className="text-text-primary block truncate text-sm font-medium">{title}</span>
          <span
            data-testid="letibot-session-detail"
            className="text-text-secondary block truncate text-xs"
          >
            {showBox && sessionBox(session) !== '' ? `${sessionBox(session)} · ` : ''}
            {session.llm} · {relativeActivity(session.last_activity_ms, i18n.language)}
          </span>
        </span>
        {session.open_cards > 0 && (
          <span
            data-testid="letibot-session-cards"
            className="bg-status-warning-subtle text-status-warning shrink-0 rounded-full px-1.5 text-xs"
          >
            {session.open_cards}
          </span>
        )}
        {!session.live && (
          <span
            data-testid="letibot-session-wake"
            className="text-text-secondary shrink-0 text-xs font-medium"
          >
            {waking ? (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                {localize('com_ui_letibot_sessions_waking')}
              </span>
            ) : (
              localize('com_ui_letibot_sessions_wake')
            )}
          </span>
        )}
      </button>
      {failure !== '' && (
        <div
          data-testid="letibot-session-error"
          role="status"
          className="text-status-warning flex items-center justify-between gap-2 px-2 pt-1 text-xs"
        >
          <span>{localize(WAKE_FAILURE[failure] ?? 'com_ui_letibot_sessions_wake_failed')}</span>
          <button
            type="button"
            data-testid="letibot-session-retry"
            onClick={run}
            className="text-text-primary underline"
          >
            {localize('com_ui_letibot_sessions_retry')}
          </button>
        </div>
      )}
    </li>
  );
}

/**
 * The user's letibot sessions, grouped by the machine each one runs on. A stopped row wakes its
 * session and opens the chat with it; a live row only opens it.
 */
export default function LetibotSessionsPanel() {
  const localize = useLocalize();
  const headingId = useId();
  const endpoint = useLetibotEndpoint();
  const { data, isLoading, isError, error } = useLetibotSessionsQuery(endpoint);
  const [query, setQuery] = useState('');
  const all = useMemo(() => data?.sessions ?? [], [data]);
  const filterable = all.length > SESSION_FILTER_AT;

  const groups = useMemo(
    () => sessionGroups(filterable ? all.filter((s) => sessionMatches(s, query)) : all),
    [all, filterable, query],
  );

  const refused = isError && letibotErrorCode(error) === 'not_owner';
  let emptyKey: TranslationKeys = 'com_ui_letibot_sessions_empty';
  if (refused) {
    emptyKey = 'com_ui_letibot_sessions_not_owner';
  } else if (isError) {
    emptyKey = 'com_ui_letibot_sessions_failed';
  }

  return (
    <div
      role="region"
      aria-labelledby={headingId}
      data-testid="letibot-sessions-panel"
      className="letibot-ident flex h-full w-full flex-col overflow-hidden pt-2"
    >
      <PanelHeader title={localize('com_ui_letibot_sessions')} titleId={headingId} />
      {/* head-api lists only sessions with remote control on unless asked for all. */}
      <p data-testid="letibot-sessions-hint" className="text-text-secondary px-3 pb-2 text-xs">
        {localize('com_ui_letibot_sessions_hint')}
      </p>
      {filterable && (
        <div className="px-3 pb-2">
          <input
            type="search"
            data-testid="letibot-sessions-filter"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={localize('com_ui_letibot_sessions_filter')}
            aria-label={localize('com_ui_letibot_sessions_filter')}
            className="border-border-medium bg-surface-primary text-text-primary placeholder:text-text-secondary min-h-10 w-full rounded-lg border px-2.5 py-1 text-sm md:min-h-8"
          />
        </div>
      )}
      <PanelContent
        isLoading={isLoading && endpoint !== ''}
        isEmpty={isError || (data?.sessions.length ?? 0) === 0}
        skeleton={
          <ul className="space-y-0.5">
            {[0, 1, 2, 3].map((slot) => (
              <SessionRowSkeleton key={slot} />
            ))}
          </ul>
        }
        empty={<p className="text-text-secondary px-3 text-sm">{localize(emptyKey)}</p>}
        className="space-y-3 px-1 pb-3"
      >
        {filterable && groups.length === 0 && (
          <p data-testid="letibot-sessions-no-match" className="text-text-secondary px-3 text-sm">
            {localize('com_ui_letibot_sessions_no_match')}
          </p>
        )}
        {groups.map(([host, sessions]) => (
          <section key={host} data-testid="letibot-session-group">
            <h3 className="text-text-secondary px-2 pb-1 text-xs font-medium">
              {host === '' ? localize('com_ui_letibot_rooms_unknown_box') : host}
            </h3>
            <ul className="space-y-0.5">
              {sessions.map((session) => (
                <SessionRow key={session.id} endpoint={endpoint} session={session} />
              ))}
            </ul>
          </section>
        ))}
      </PanelContent>
    </div>
  );
}
