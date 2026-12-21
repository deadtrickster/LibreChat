import { useState, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Spinner } from '@librechat/client';
import { QueryKeys, request } from 'librechat-data-provider';
import { letibotPairUrl } from '~/data-provider/LetibotPair/pair';
import type { LetibotPairPoll, LetibotPairStart } from '~/data-provider/LetibotPair/pair';

type PairState =
  | 'idle'
  | 'starting'
  | 'pending'
  | 'approved'
  | 'expired'
  | 'denied'
  | 'cancelled'
  | 'error';

const COPY = {
  link: 'Link letibot',
  cancel: 'Cancel',
  code: 'Pairing code',
  requesting: 'Requesting a letibot code…',
  expired: 'The code expired. Ask for a new one.',
  denied: 'The letibot head denied the login.',
  cancelled: 'Pairing cancelled.',
  linked: 'Linked to letibot',
  failed: 'letibot pairing failed',
};

const instruction = (code: string) => `type /login chat ${code} in a letibot head`;

const statusLine = (state: PairState, reason: string, error: string): string => {
  if (state === 'expired') {
    return COPY.expired;
  }
  if (state === 'denied') {
    return reason ? `${COPY.denied} ${reason}` : COPY.denied;
  }
  if (state === 'cancelled') {
    return COPY.cancelled;
  }
  if (state === 'error') {
    return error || COPY.failed;
  }
  return '';
};

const errorMessage = (error: unknown, fallback: string): string => {
  const message = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  return typeof message === 'string' && message.trim() ? message.trim() : fallback;
};

/**
 * Device-code pairing with a letibot `head-api`: the server asks for a code and keeps the
 * device secret, the person types `/login chat <code>` at a letibot head, and this polls the
 * server until the spoken approval lands the token as this account's key for the endpoint.
 */
export default function LetibotPair({ endpoint }: { endpoint: string }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<PairState>('idle');
  const [pairId, setPairId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [label, setLabel] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [interval, setInterval] = useState(2);
  const [tick, setTick] = useState(0);

  const poll = useCallback(
    async (id: string) => {
      try {
        const answer = (await request.post(letibotPairUrl('poll'), {
          pairId: id,
        })) as LetibotPairPoll;
        if (answer.state === 'pending') {
          if (typeof answer.interval === 'number' && answer.interval > 0) {
            setInterval(answer.interval);
          }
          setTick((count) => count + 1);
          return;
        }
        setPairId(null);
        if (answer.state === 'approved') {
          setLabel(answer.label ?? null);
          setState('approved');
          void queryClient.invalidateQueries([QueryKeys.name, endpoint]);
          void queryClient.invalidateQueries([QueryKeys.models]);
          void queryClient.invalidateQueries([QueryKeys.tokenConfig]);
          return;
        }
        if (answer.state === 'expired') {
          setState('expired');
          return;
        }
        setReason(answer.reason ?? '');
        setState('denied');
      } catch (pollError) {
        setPairId(null);
        setError(errorMessage(pollError, COPY.failed));
        setState('error');
      }
    },
    [endpoint, queryClient],
  );

  useEffect(() => {
    if (!pairId || state !== 'pending') {
      return;
    }
    const timer = setTimeout(
      () => {
        void poll(pairId);
      },
      Math.max(interval, 1) * 1000,
    );
    return () => clearTimeout(timer);
  }, [pairId, state, interval, tick, poll]);

  const start = useCallback(async () => {
    setState('starting');
    setError('');
    setReason('');
    setLabel(null);
    setCode('');
    try {
      const answer = (await request.post(letibotPairUrl('start'), {
        endpoint,
      })) as LetibotPairStart;
      setCode(answer.code);
      setInterval(answer.interval > 0 ? answer.interval : 2);
      setPairId(answer.pairId);
      setState('pending');
      setTick((count) => count + 1);
    } catch (startError) {
      setError(errorMessage(startError, 'could not start letibot pairing'));
      setState('error');
    }
  }, [endpoint]);

  const cancel = useCallback(async () => {
    const id = pairId;
    setPairId(null);
    setState('cancelled');
    if (!id) {
      return;
    }
    try {
      await request.post(letibotPairUrl('cancel'), { pairId: id });
    } catch (cancelError) {
      setError(errorMessage(cancelError, 'could not cancel the letibot pairing'));
    }
  }, [pairId]);

  if (state === 'approved') {
    return (
      <div className="text-text-primary flex flex-col gap-1 text-sm">
        <span>{label ? `${COPY.linked} (${label})` : COPY.linked}</span>
      </div>
    );
  }

  if (state === 'pending') {
    return (
      <div className="text-text-primary flex flex-col gap-2 text-sm">
        <div className="flex items-center gap-2">
          <span className="text-text-secondary">{COPY.code}</span>
          <code
            data-testid="letibot-pair-code"
            className="bg-surface-tertiary rounded-md px-2 py-1 font-mono text-base tracking-widest"
          >
            {code}
          </code>
        </div>
        <span className="text-text-secondary">{instruction(code)}</span>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => void cancel()}>
            {COPY.cancel}
          </Button>
          <Spinner className="size-4" />
        </div>
      </div>
    );
  }

  if (state === 'starting') {
    return (
      <div className="text-text-secondary flex items-center gap-2 text-sm">
        <Spinner className="size-4" />
        <span>{COPY.requesting}</span>
      </div>
    );
  }

  const line = statusLine(state, reason, error);

  return (
    <div className="text-text-primary flex flex-col gap-1 text-sm">
      {line && <span className="text-text-secondary">{line}</span>}
      <div>
        <Button variant="outline" onClick={() => void start()}>
          {COPY.link}
        </Button>
      </div>
    </div>
  );
}
