import { useContext, useEffect, useRef, useState } from 'react';
import { defaultContext } from '@tanstack/react-query';
import { Progress } from '@librechat/client';
import { useAtomValue } from 'jotai';
import { ChatContext, submissionStartFamily } from '@librechat/chat/react';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import type {
  LetibotProgress,
  LetibotStatusResponse,
  TMessageContentParts,
} from 'librechat-data-provider';
import type { WaitPhase } from './waitLine';
import { contentPhase, contentSignature, formatElapsed, phaseSince, serverPhase } from './waitLine';
import { fetchLetibotStatus, letibotStatusKey } from '~/data-provider/Letibot/session';
import { useLocalize } from '~/hooks';

/** A reply quiet this long gets its line: shorter pauses are the stream's own rhythm. */
export const WAIT_LINE_AFTER_MS = 1000;
/** How often a waiting letibot chat asks its session where the turn is. */
const WAIT_STATUS_POLL_MS = 1000;

/** Time since the reply last changed, null while it changes. */
function useQuietSince(signature: string): number | null {
  const [since, setSince] = useState<number | null>(null);
  const last = useRef(Date.now());
  useEffect(() => {
    last.current = Date.now();
    setSince(null);
    const timer = setInterval(() => {
      if (Date.now() - last.current >= WAIT_LINE_AFTER_MS) {
        setSince((current) => current ?? last.current);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [signature]);
  return since;
}

function useSession(): { letibot: boolean; endpoint: string; model: string } {
  const chat = useContext(ChatContext);
  const endpoint = (chat?.conversation?.endpoint as string | undefined) ?? '';
  const model = (chat?.conversation?.model as string | undefined) ?? '';
  return { letibot: endpoint === LETIBOT_ENDPOINT && model !== '', endpoint, model };
}

/** The session's own report of the turn, asked every second while the line is up. */
function useServerProgress(waiting: boolean): LetibotProgress | null {
  const client = useContext(defaultContext);
  const { letibot, endpoint, model } = useSession();
  const [progress, setProgress] = useState<LetibotProgress | null>(null);
  useEffect(() => {
    if (!waiting || !letibot || client == null) {
      setProgress(null);
      return;
    }
    let live = true;
    const read = async () => {
      try {
        const status = await client.fetchQuery<LetibotStatusResponse>(
          letibotStatusKey(endpoint, model),
          () => fetchLetibotStatus(endpoint, model),
          { staleTime: 0, retry: false },
        );
        if (live) {
          setProgress(status.progress ?? null);
        }
      } catch {
        if (live) {
          setProgress(null);
        }
      }
    };
    void read();
    const timer = setInterval(read, WAIT_STATUS_POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [waiting, letibot, client, endpoint, model]);
  return progress;
}

function useTicker(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

function usePhaseLabel(phase: WaitPhase): string {
  const localize = useLocalize();
  switch (phase.kind) {
    case 'queued':
      return phase.ahead != null && phase.ahead > 0
        ? localize('com_ui_wait_queued', { count: phase.ahead })
        : localize('com_ui_wait_queued_next');
    case 'seat':
      return localize('com_ui_wait_seat');
    case 'prefill':
      return localize('com_ui_wait_prefill', { percent: phase.percent });
    case 'thinking':
      return localize('com_ui_wait_thinking');
    case 'tool':
      return phase.name !== ''
        ? localize('com_ui_wait_tool', { name: phase.name })
        : localize('com_ui_wait_tool_unnamed');
    case 'writing':
      return localize('com_ui_wait_writing');
    case 'working':
      return localize('com_ui_wait_working');
    default:
      return localize('com_ui_wait_model');
  }
}

/**
 * What a live reply quiet for a second waits on, drawn in the footer row beside the turn's
 * elapsed time: the row is there for the whole turn, so this never adds or drops a line. A letibot
 * session's own report wins over what the reply's parts suggest; a card waiting on the person
 * needs no status.
 */
export default function StreamWaitLine({
  index,
  content,
}: {
  index: number;
  content: Array<TMessageContentParts | undefined> | undefined;
}) {
  const localize = useLocalize();
  const turnStart = useAtomValue(submissionStartFamily(index));
  const quietSince = useQuietSince(contentSignature(content));
  const waiting = quietSince != null;
  const progress = useServerProgress(waiting);
  const now = useTicker(waiting);
  const phase = serverPhase(progress) ?? contentPhase(content);
  const label = usePhaseLabel(phase);
  /* A native chat's footer already says it is waiting on the model; a letibot chat's does not. */
  const { letibot } = useSession();
  const show = waiting && phase.kind !== 'card' && (letibot || phase.kind !== 'model');
  /* The footer's clock counts the turn; this one only a phase that began later in it. */
  let since: number | null = null;
  if (progress != null) {
    since = phaseSince(progress.since_ms, turnStart, now);
  } else if (phase.kind !== 'model') {
    since = phaseSince(quietSince, turnStart, now);
  }
  const elapsed = since != null ? formatElapsed(now - since) : '';
  const left =
    phase.kind === 'prefill' && phase.leftS != null
      ? localize(phase.estimated ? 'com_ui_wait_left_about' : 'com_ui_wait_left', {
          time: formatElapsed(phase.leftS * 1000),
        })
      : '';

  return (
    <span
      data-testid="stream-wait-line"
      data-phase={show ? phase.kind : undefined}
      className="text-text-secondary flex min-w-0 items-center gap-x-2 overflow-hidden text-xs whitespace-nowrap"
    >
      {show && (
        <>
          <span role="status" className="min-w-0 truncate">
            {label}
          </span>
          {phase.kind === 'prefill' && (
            <Progress
              data-testid="stream-wait-prefill"
              value={phase.percent}
              className="h-1 w-16 shrink-0"
              aria-label={label}
            />
          )}
          {left !== '' && <span className="shrink-0 tabular-nums">{left}</span>}
          {elapsed !== '' && (
            <span
              aria-hidden="true"
              data-testid="stream-wait-elapsed"
              className="shrink-0 tabular-nums"
            >
              {elapsed}
            </span>
          )}
        </>
      )}
    </span>
  );
}
