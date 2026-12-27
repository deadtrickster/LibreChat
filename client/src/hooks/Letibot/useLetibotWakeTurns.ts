import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Constants, LETIBOT_ENDPOINT, QueryKeys } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { readLetibotWakes } from '~/data-provider/Letibot/wakes';

/** The cached messages with the wake replies appended; a reply already held is not added twice. */
export function withWakes(cached: TMessage[] | undefined, wakes: readonly TMessage[]): TMessage[] {
  const held = new Set((cached ?? []).map((message) => message.messageId));
  const fresh = wakes.filter((message) => !held.has(message.messageId));
  return fresh.length === 0 ? (cached ?? []) : [...(cached ?? []), ...fresh];
}

/** How often an open, visible chat asks for turns the session ran on its own. */
export const WAKE_POLL_MS = 15_000;

/**
 * Brings in the turns a letibot session ran on its own (a room message, a restart woke it) while
 * no stream was open: on open, when the page is looked at again, when a streamed turn ends, and
 * every few seconds while the chat is on screen, so a wake shows up without a reload. Never while
 * a turn streams; that stream owns the newest reply.
 */
export function useLetibotWakeTurns(
  conversationId: string | null | undefined,
  endpoint: string | null | undefined,
  isSubmitting: boolean,
): void {
  const queryClient = useQueryClient();
  const busy = useRef(false);
  const submitting = useRef(isSubmitting);
  submitting.current = isSubmitting;
  const readRef = useRef<(() => void) | null>(null);
  const active =
    endpoint === LETIBOT_ENDPOINT && !!conversationId && conversationId !== Constants.NEW_CONVO;

  useEffect(() => {
    if (!active || conversationId == null) {
      return;
    }
    let live = true;
    const read = () => {
      if (busy.current || submitting.current || document.visibilityState !== 'visible') {
        return;
      }
      busy.current = true;
      readLetibotWakes({ conversationId })
        .then(({ messages }) => {
          if (!live || !Array.isArray(messages) || messages.length === 0) {
            return;
          }
          const key = [QueryKeys.messages, conversationId];
          if (queryClient.getQueryData<TMessage[]>(key) == null) {
            /* Nothing drawn yet: the list's own read brings the saved replies. */
            void queryClient.invalidateQueries({ queryKey: key });
            return;
          }
          queryClient.setQueryData<TMessage[]>(key, (cached) => withWakes(cached, messages));
        })
        .catch(() => {
          /* A head that cannot answer now is asked again on the next look. */
        })
        .finally(() => {
          busy.current = false;
        });
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        read();
      }
    };
    read();
    readRef.current = read;
    const timer = setInterval(read, WAKE_POLL_MS);
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      live = false;
      readRef.current = null;
      clearInterval(timer);
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [active, conversationId, queryClient]);

  /* A wake queued behind a streamed turn runs right after it: look once the stream ends. */
  const wasSubmitting = useRef(isSubmitting);
  useEffect(() => {
    if (wasSubmitting.current && !isSubmitting) {
      readRef.current?.();
    }
    wasSubmitting.current = isSubmitting;
  }, [isSubmitting]);
}

export default useLetibotWakeTurns;
