import { useEffect, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { Alert, Button } from '@librechat/client';
import { useQueryClient } from '@tanstack/react-query';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
import type { LetibotNotice, LetibotSessionStatus } from 'librechat-data-provider';
import { letibotStatusKey, useLetibotStatusQuery } from '~/data-provider/Letibot/session';
import { noticeKey, noticeLevel, sinceLabel, useNoticeClock } from './notice';
import { useLetibotRetry } from '~/hooks/Letibot/useLetibotRetry';
import { letibotNoticeArrivedAtom } from './state';
import { useChatContext } from '~/Providers';
import { mainTextareaId } from '~/common';
import { useLocalize } from '~/hooks';

/** An info notice is good news (the session resumed): it replaces a warning, then leaves. */
export const LETIBOT_INFO_NOTICE_MS = 10_000;

const ICON = {
  warn: AlertTriangle,
  error: XCircle,
  info: Info,
} as const;

const ALERT_VARIANT = { warn: 'warning', error: 'error', info: 'info' } as const;

export type NoticeBannerProps = {
  notice: LetibotNotice;
  now: number;
  onDismiss: () => void;
  /** Sends the last user message again; offered for an error. */
  onRetry?: () => void;
  /** A turn is in flight: Retry waits for it. */
  retryDisabled?: boolean;
};

/**
 * The session's latest notice, one line in its level's colour: how long it has stood, Retry for an
 * error, and Dismiss. Escape dismisses it while focus is inside, and the focus then returns to the
 * draft rather than falling to the page.
 */
export function NoticeBanner({
  notice,
  now,
  onDismiss,
  onRetry,
  retryDisabled = false,
}: NoticeBannerProps) {
  const localize = useLocalize();
  const banner = useRef<HTMLDivElement>(null);
  const level = noticeLevel(notice.level);
  const Icon = ICON[level];

  const dismiss = () => {
    if (banner.current?.contains(document.activeElement)) {
      document.getElementById(mainTextareaId)?.focus();
    }
    onDismiss();
  };

  return (
    <Alert
      ref={banner}
      variant={ALERT_VARIANT[level]}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      icon={false}
      data-testid="letibot-notice-banner"
      data-level={level}
      data-kind={notice.kind || undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          dismiss();
        }
      }}
      className="mx-4 mb-2"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        <p
          className="text-text-primary min-w-0 flex-1 truncate text-sm"
          title={notice.text}
          data-testid="letibot-notice-text"
        >
          {notice.text}
        </p>
        <span className="text-text-secondary shrink-0 text-xs whitespace-nowrap">
          {localize('com_ui_letibot_notice_since', { since: sinceLabel(notice.since_ms, now) })}
        </span>
        {level === 'error' && onRetry && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-testid="letibot-notice-retry"
            disabled={retryDisabled}
            onClick={onRetry}
          >
            {localize('com_ui_retry')}
          </Button>
        )}
        <Button
          type="button"
          variant="quiet"
          size="icon-xs"
          data-testid="letibot-notice-dismiss"
          aria-label={localize('com_ui_dismiss')}
          onClick={dismiss}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </Alert>
  );
}

export type LetibotNoticeBannerProps = {
  conversationId?: string | null;
  endpoint?: string | null;
  model?: string | null;
};

/**
 * The latest unresolved notice of a letibot session, pinned above the composer. head-api is the
 * source of truth: asked while the chat is open, again when a notice arrives in the stream and
 * when a turn ends. A notice dismissed here stays hidden until a newer one; an info notice leaves
 * on its own. A status that cannot be read shows nothing.
 */
export default function LetibotNoticeBanner({
  conversationId,
  endpoint,
  model,
}: LetibotNoticeBannerProps) {
  const endpointName = endpoint ?? '';
  const modelName = model ?? '';
  const active = endpoint === LETIBOT_ENDPOINT && !!conversationId && !!modelName;
  const queryClient = useQueryClient();
  const { data } = useLetibotStatusQuery(endpointName, modelName, active);
  const { isSubmitting } = useChatContext();
  const retry = useLetibotRetry();
  const now = useNoticeClock();
  const statusKey = letibotStatusKey(endpointName, modelName);

  const arrival = useAtomValue(letibotNoticeArrivedAtom);
  const seen = useRef(0);
  useEffect(() => {
    if (active && arrival?.conversationId === conversationId && arrival.at > seen.current) {
      seen.current = arrival.at;
      void queryClient.invalidateQueries(statusKey);
    }
  }, [arrival, active, conversationId, queryClient, statusKey]);

  /* A retry's turn resolves the notice at head-api: read again once that turn ended. */
  const wasSubmitting = useRef(isSubmitting);
  useEffect(() => {
    if (wasSubmitting.current && !isSubmitting && active) {
      void queryClient.invalidateQueries(statusKey);
    }
    wasSubmitting.current = isSubmitting;
  }, [isSubmitting, active, queryClient, statusKey]);

  const [dismissed, setDismissed] = useState<string | null>(null);
  const [infoHidden, setInfoHidden] = useState<string | null>(null);
  useEffect(() => {
    setDismissed(null);
    setInfoHidden(null);
  }, [conversationId]);

  /* The row's notice is head-api's, as its fence streams it; the banner reads it as that one. */
  const notice = active && data ? (data.notice as LetibotSessionStatus['notice']) : null;
  const key = notice ? noticeKey(notice) : '';

  useEffect(() => {
    if (!notice || noticeLevel(notice.level) !== 'info') {
      return;
    }
    const timer = setTimeout(() => setInfoHidden(noticeKey(notice)), LETIBOT_INFO_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  if (!notice || dismissed === key || infoHidden === key) {
    return null;
  }
  return (
    <NoticeBanner
      notice={notice}
      now={now}
      onDismiss={() => setDismissed(noticeKey(notice))}
      onRetry={retry}
      retryDisabled={isSubmitting}
    />
  );
}
