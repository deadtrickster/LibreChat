import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useToastContext } from '@librechat/client';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import type { MouseEvent } from 'react';
import { interruptLetibot } from '~/data-provider/Letibot/session';
import { useLocalize } from '~/hooks';

/** head-api ends the open stream itself once interrupted; this is how long it is given. */
export const LETIBOT_STOP_GRACE_MS = 3_000;

/** The reason a stop was refused: head-api's own wording, else the fork's. */
export function stopFailure(error: unknown): string {
  const message = (error as { response?: { data?: { error?: unknown } } } | null)?.response?.data
    ?.error;
  return typeof message === 'string' && message.trim()
    ? message.trim()
    : 'letibot head-api is unreachable';
}

export type LetibotStopOptions = {
  endpoint?: string | null;
  model?: string | null;
  conversationId?: string | null;
  /** The conversation's turn is in flight. */
  isSubmitting: boolean;
  /** The abort itself. */
  stop: (e: MouseEvent<HTMLButtonElement>) => void;
};

/**
 * The composer's Stop for a letibot conversation. Closing the stream does not stop the session's
 * turn, so head-api is asked first and the stream is left a moment to end itself with `_Stopped._`;
 * one that does not end is aborted as before, and so is one whose stop was refused, after a toast.
 * Any other endpoint stops exactly as it did.
 */
export function useLetibotStop({
  endpoint,
  model,
  conversationId,
  isSubmitting,
  stop,
}: LetibotStopOptions) {
  const { showToast } = useToastContext();
  const localize = useLocalize();
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const submitting = useRef(isSubmitting);
  submitting.current = isSubmitting;
  const streamEnded = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!isSubmitting && streamEnded.current) {
      const ended = streamEnded.current;
      streamEnded.current = null;
      ended();
    }
  }, [isSubmitting]);

  /* A composer that goes away does not keep the abort waiting on its timer. */
  useEffect(
    () => () => {
      streamEnded.current?.();
      streamEnded.current = null;
    },
    [],
  );

  const session = useMemo(
    () => ({ endpoint: endpoint ?? '', model: model ?? '', conversationId: conversationId ?? '' }),
    [endpoint, model, conversationId],
  );
  const isLetibot = endpoint === LETIBOT_ENDPOINT && !!model;

  return useCallback(
    (e: MouseEvent<HTMLButtonElement>): void | Promise<void> => {
      if (!isLetibot) {
        return stopRef.current(e);
      }
      return (async () => {
        let interrupting = false;
        try {
          const result = await interruptLetibot(session);
          interrupting = result.interrupting === true;
        } catch (error) {
          showToast({
            message: localize('com_ui_letibot_stop_failed', { message: stopFailure(error) }),
            status: 'error',
          });
        }
        if (interrupting && submitting.current) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, LETIBOT_STOP_GRACE_MS);
            streamEnded.current = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          streamEnded.current = null;
        }
        if (submitting.current) {
          stopRef.current(e);
        }
      })();
    },
    [isLetibot, session, showToast, localize],
  );
}
