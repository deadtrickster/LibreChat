import { useEffect, useRef, useState } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { LETIBOT_ENDPOINT, noticePayload } from 'librechat-data-provider';
import { Notice, noticeKey, noticeLevel, useNoticeClock } from '@librechat/chat/components';
import type { LetibotNotice, NoticePayload } from 'librechat-data-provider';
import type { NoticeAction } from '@librechat/chat/components';
import { letibotStatusKey, useLetibotStatusQuery } from '~/data-provider/Letibot/session';
import { useLetibotRetry } from '~/hooks/Letibot/useLetibotRetry';
import { letibotNoticeArrivedAtom, letibotPinnedNoticeAtom } from './state';
import { useChatContext } from '~/Providers';
import { mainTextareaId } from '~/common';
import { useLocalize } from '~/hooks';

/** An info notice is good news (the session resumed): it replaces a warning, then leaves. */
export const LETIBOT_INFO_NOTICE_MS = 10_000;

export type NoticeBannerProps = {
  notice: NoticePayload;
  /** Read again and again so the relative time on screen stays true. */
  now: number;
  onDismiss: () => void;
  /** Sends the last user message again; offered for an error. */
  onRetry?: () => void;
  /** A turn is in flight: Retry waits for it. */
  retryDisabled?: boolean;
};

/**
 * The session's latest notice above the composer: the shared notice component in its pinned
 * placement, so the line under the composer and the line in the turn are the same component. The
 * host moves the focus when Escape dismisses it — the key only reaches the notice from inside it.
 */
export function NoticeBanner({
  notice,
  now,
  onDismiss,
  onRetry,
  retryDisabled = false,
}: NoticeBannerProps) {
  const localize = useLocalize();
  const actions: NoticeAction[] =
    noticeLevel(notice.level) === 'error' && onRetry
      ? [
          {
            id: 'retry',
            label: localize('com_ui_retry'),
            onClick: onRetry,
            disabled: retryDisabled,
          },
        ]
      : [];

  return (
    <Notice {...notice} now={now} placement="pinned" actions={actions} onDismiss={onDismiss} />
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
  const { data, dataUpdatedAt } = useLetibotStatusQuery(endpointName, modelName, active);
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

  /* The status row's notice is the fence's notice, in the head's own shape; the part shape is what
     the component draws. Its `since_ms` is an age, so the read's own time is what it counts from. */
  /* A head that sends the notice as bare words (an older status row) has no fence to draw. */
  const raw = data?.notice as LetibotNotice | string | null | undefined;
  const notice =
    active && raw != null && typeof raw === 'object' && typeof raw.text === 'string'
      ? noticePayload(raw, dataUpdatedAt || undefined)
      : null;
  const key = notice ? noticeKey(notice) : '';

  useEffect(() => {
    if (!notice || noticeLevel(notice.level) !== 'info') {
      return;
    }
    const timer = setTimeout(() => setInfoHidden(noticeKey(notice)), LETIBOT_INFO_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const shown = notice != null && dismissed !== key && infoHidden !== key;
  const setPinned = useSetAtom(letibotPinnedNoticeAtom);
  const shownText = shown ? notice.text.trim() : '';
  useEffect(() => {
    setPinned(shownText);
    return () => setPinned('');
  }, [shownText, setPinned]);

  if (!shown) {
    return null;
  }
  return (
    <NoticeBanner
      notice={notice}
      /* The clock ticks every 30 s; a read newer than its last tick is the better "now". */
      now={Math.max(now, dataUpdatedAt)}
      onDismiss={() => {
        /* Escape closes the notice; the draft, not the page, takes the focus back. */
        document.getElementById(mainTextareaId)?.focus();
        setDismissed(noticeKey(notice));
      }}
      onRetry={retry}
      retryDisabled={isSubmitting}
    />
  );
}
