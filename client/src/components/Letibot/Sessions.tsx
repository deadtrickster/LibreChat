import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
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

/** A session that is not alive has no colour: it is a row waiting to be woken. */
const STATE_DOT: Record<LetibotSessionState, string> = {
  running: 'bg-status-info animate-pulse',
  asking: 'bg-status-warning',
  idle: 'bg-status-success',
  stopped: 'bg-border-light',
};

const STATE_LABEL: Record<LetibotSessionState, TranslationKeys> = {
  running: 'com_ui_letibot_session_running',
  asking: 'com_ui_letibot_session_asking',
  idle: 'com_ui_letibot_session_idle',
  stopped: 'com_ui_letibot_session_stopped',
};

/** The refusal the panel answers by name; every other one gets the plain sentence. */
const WAKE_FAILURE: Record<string, TranslationKeys> = {
  held_elsewhere: 'com_ui_letibot_sessions_held',
  not_in_store: 'com_ui_letibot_sessions_gone',
  not_owner: 'com_ui_letibot_sessions_not_owner',
};

const ACTIVITY_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 31536e6],
  ['month', 2592e6],
  ['week', 6048e5],
  ['day', 864e5],
  ['hour', 36e5],
  ['minute', 6e4],
];

/** head-api reports an epoch, the row says when: "5m ago" reads, a timestamp does not. */
function relativeActivity(lastActivityMs: number, locale: string): string {
  const delta = lastActivityMs - Date.now();
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'narrow' });
  for (const [unit, unitMs] of ACTIVITY_UNITS) {
    if (Math.abs(delta) >= unitMs) {
      return format.format(Math.round(delta / unitMs), unit);
    }
  }
  return format.format(Math.round(delta / 1000), 'second');
}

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

function SessionRow({ endpoint, session }: { endpoint: string; session: LetibotSession }) {
  const localize = useLocalize();
  const { i18n } = useTranslation();
  const [failure, setFailure] = useState('');
  const wake = useWakeLetibotSessionMutation(endpoint);
  const openSession = useOpenLetibotSession(endpoint);

  const run = () => {
    if (session.live) {
      openSession(session);
      return;
    }
    setFailure('');
    wake.mutate(
      { sessionId: session.id },
      {
        onSuccess: (woken) => openSession(woken),
        onError: (error) => setFailure(letibotErrorCode(error)),
      },
    );
  };

  /** Only the row that was clicked shows itself as waking. */
  const waking = wake.isLoading && wake.variables?.sessionId === session.id;
  const title = session.title !== '' ? session.title : session.model_id;

  return (
    <li
      data-testid="letibot-session-row"
      data-session-id={session.id}
      data-state={session.state}
      data-live={session.live}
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
          <span className="text-text-secondary block truncate text-xs">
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

  /** The head lists sessions newest activity first, so a host ranks by its newest row. */
  const groups = useMemo(() => {
    const byHost = new Map<string, LetibotSession[]>();
    for (const session of data?.sessions ?? []) {
      const rows = byHost.get(session.host);
      if (rows != null) {
        rows.push(session);
      } else {
        byHost.set(session.host, [session]);
      }
    }
    return [...byHost.entries()];
  }, [data]);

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
      className="flex h-full w-full flex-col overflow-hidden pt-2"
    >
      <PanelHeader title={localize('com_ui_letibot_sessions')} titleId={headingId} />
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
        {groups.map(([host, sessions]) => (
          <section key={host} data-testid="letibot-session-group">
            <h3 className="text-text-secondary px-2 pb-1 text-xs font-medium uppercase">
              {host === 'local' ? localize('com_ui_letibot_sessions_local') : host}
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
