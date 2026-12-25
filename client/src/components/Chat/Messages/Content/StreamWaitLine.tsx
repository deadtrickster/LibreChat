import { useContext, useEffect, useRef, useState } from 'react';
import { defaultContext } from '@tanstack/react-query';
import { Progress } from '@librechat/client';
import { ChatContext } from '@librechat/chat/react';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import type {
  LetibotProgress,
  LetibotStatusResponse,
  TMessageContentParts,
} from 'librechat-data-provider';
import type { WaitPhase } from './waitLine';
import { contentPhase, formatElapsed, serverPhase } from './waitLine';
import { fetchLetibotStatus, letibotStatusKey } from '~/data-provider/Letibot/session';
import { useLocalize } from '~/hooks';

/** A reply quiet this long gets its line: shorter pauses are the stream's own rhythm. */
export const WAIT_LINE_AFTER_MS = 1000;
/** How often a waiting letibot chat asks its session where the turn is. */
const WAIT_STATUS_POLL_MS = 1000;

/** Time since the message last changed on screen, null while it changes. */
function useQuietSince(line: HTMLElement | null): number | null {
  const [since, setSince] = useState<number | null>(null);
  const last = useRef(Date.now());
  useEffect(() => {
    const host = line?.parentElement;
    if (host == null) {
      return;
    }
    last.current = Date.now();
    /* Set only on a change of state, so a streaming reply costs no render here. */
    let quiet = false;
    const observer = new MutationObserver((records) => {
      if (records.some((record) => !line?.contains(record.target))) {
        last.current = Date.now();
        if (quiet) {
          quiet = false;
          setSince(null);
        }
      }
    });
    observer.observe(host, { childList: true, subtree: true, characterData: true });
    const timer = setInterval(() => {
      if (!quiet && Date.now() - last.current >= WAIT_LINE_AFTER_MS) {
        quiet = true;
        setSince(last.current);
      }
    }, 250);
    return () => {
      observer.disconnect();
      clearInterval(timer);
    };
  }, [line]);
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
 * One quiet line under a live reply that has not changed for a second: what the turn waits on
 * and for how long, so a pause never reads as a hang. A letibot session's own report wins over
 * what the reply's parts suggest; a card waiting on the person needs no line.
 */
export default function StreamWaitLine({
  content,
}: {
  content: Array<TMessageContentParts | undefined> | undefined;
}) {
  const localize = useLocalize();
  const [line, setLine] = useState<HTMLDivElement | null>(null);
  const quietSince = useQuietSince(line);
  const waiting = quietSince != null;
  const progress = useServerProgress(waiting);
  const now = useTicker(waiting);
  const phase = serverPhase(progress) ?? contentPhase(content);
  const label = usePhaseLabel(phase);
  /* A native chat's footer already says it is waiting on the model; a letibot chat's does not. */
  const { letibot } = useSession();
  const show = waiting && phase.kind !== 'card' && (letibot || phase.kind !== 'model');
  /* The footer counts the whole turn; the line counts only a phase with a start of its own: one
   * head-api names, or a pause after the reply has started. */
  let since: number | null = phase.kind !== 'model' ? quietSince : null;
  if (progress != null) {
    since = progress.since_ms != null && progress.since_ms <= now ? progress.since_ms : null;
  }
  const elapsed = since != null ? formatElapsed(now - since) : '';
  const left =
    phase.kind === 'prefill' && phase.leftS != null
      ? localize(phase.estimated ? 'com_ui_wait_left_about' : 'com_ui_wait_left', {
          seconds: phase.leftS,
        })
      : '';

  return (
    <div
      ref={setLine}
      data-testid="stream-wait-line"
      data-phase={show ? phase.kind : undefined}
      className={`text-text-secondary flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 ps-1.5 text-xs ${
        show ? 'mt-2' : 'hidden'
      }`}
    >
      {show && (
        <>
          <span role="status" className="min-w-0 break-words">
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
    </div>
  );
}
