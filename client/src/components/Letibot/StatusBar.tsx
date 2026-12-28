import { useAtomValue } from 'jotai';
import { cn } from '@librechat/client';
import {
  LETIBOT_ENDPOINT,
  formatLetibotTokens,
  letibotCachedPct,
  letibotCtxShare,
} from 'librechat-data-provider';
import type { LetibotLastTurn, LetibotNotice, LetibotSessionState } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useLetibotStatusQuery } from '~/data-provider/Letibot/session';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { useLocalize } from '~/hooks';
import { letibotPinnedNoticeAtom } from './state';

/** The share of the window at which the context turns amber, then red. The last few percent is where a
 *  turn stops fitting, so the colour warns about the next message rather than the last one. */
export const LETIBOT_CTX_AMBER_SHARE = 80;
export const LETIBOT_CTX_RED_SHARE = 95;

type ProgressVariant = 'default' | 'warning' | 'error';

const stateDot: Record<LetibotSessionState, string> = {
  running: 'bg-status-success',
  asking: 'bg-status-warning',
  idle: 'bg-text-tertiary',
  /* No daemon stands behind a stored session: the dot is a ring, not a filled point. */
  stopped: 'bg-transparent ring-border-medium ring-1',
};

const stateLabel: Record<LetibotSessionState, TranslationKeys> = {
  running: 'com_ui_letibot_state_running',
  asking: 'com_ui_letibot_state_asking',
  idle: 'com_ui_letibot_state_idle',
  stopped: 'com_ui_letibot_state_stopped',
};

/** What the bar shows for a standing notice: its own sentence, whatever carried it here. */
export function letibotNoticeLine(notice: unknown): string {
  if (typeof notice === 'string') {
    return notice.trim();
  }
  const row = notice as LetibotNotice | null;
  return typeof row?.text === 'string' ? row.text.trim() : '';
}

/** A phone drops the provider's path prefix (`deepseek41/`): it names the door, not the model. */
function shortLlm(label: string): string {
  const tail = label.slice(label.lastIndexOf('/') + 1).trim();
  return tail === '' ? label : tail;
}

/** A turn's wall time as the TUI header writes it: `12.3s`, then `2m05s`. */
export function formatTurnTime(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(1)}s`;
  }
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`;
}

/** The last turn's tail facts, in the order they give way: the last one goes first. */
export function lastTurnFacts(
  turn: LetibotLastTurn | null | undefined,
  localize: ReturnType<typeof useLocalize>,
): { key: string; text: string }[] {
  if (turn == null) {
    return [];
  }
  const out: { key: string; text: string }[] = [];
  if (turn.tok_per_s != null) {
    out.push({
      key: 'rate',
      text: localize('com_ui_letibot_tok_s', { rate: Math.round(turn.tok_per_s) }),
    });
  }
  if (turn.duration_ms != null) {
    out.push({ key: 'time', text: formatTurnTime(turn.duration_ms) });
  }
  const tokens = formatLetibotTokens(turn.out_tokens);
  if (tokens !== '') {
    out.push({ key: 'out', text: localize('com_ui_letibot_out', { tokens }) });
  }
  return out;
}

/**
 * The header's session facts, after the TUI's header: model · ctx/window · % cached · the last
 * turn's tok/s · wall time · out. The row has one fixed line and wraps into a clipped second one,
 * so a fact that does not fit is deleted whole from the tail, and the model goes last.
 */
export default function LetibotStatusBar({
  endpoint,
  model,
  active = true,
  hideModel = false,
  className,
}: {
  endpoint?: string | null;
  model?: string | null;
  /** Set false where the chat is not on screen, so a hidden chat stops polling. */
  active?: boolean;
  /** The wide header names the model on its own chip. */
  hideModel?: boolean;
  className?: string;
}) {
  const localize = useLocalize();
  const isSmallScreen = useDrawerViewport();
  const enabled = active && endpoint === LETIBOT_ENDPOINT && model != null && model !== '';
  const status = useLetibotStatusQuery(endpoint ?? '', model ?? '', enabled);
  const data = status.data;

  if (!enabled || data == null) {
    return null;
  }

  const used = formatLetibotTokens(data.ctx.resident);
  const total = formatLetibotTokens(data.ctx.window);
  const share = letibotCtxShare(data.ctx);
  const cached = letibotCachedPct(data.ctx);
  let variant: ProgressVariant = 'default';
  if (share != null && share >= LETIBOT_CTX_RED_SHARE) {
    variant = 'error';
  } else if (share != null && share >= LETIBOT_CTX_AMBER_SHARE) {
    variant = 'warning';
  }
  /* A phone has no room for the unit. Zero on both counts is head-api for "never measured", and
   * `0 / 0 ctx` would read as an empty conversation rather than an unmeasured one. */
  const measured = data.ctx.window > 0 || data.ctx.resident > 0;
  let context = '';
  if (measured && used !== '') {
    if (total === '') {
      context = used;
    } else if (isSmallScreen) {
      context = `${used}/${total}`;
    } else {
      context = `${used} / ${total} ${localize('com_ui_letibot_ctx')}`;
    }
  }
  const tail: { key: string; text: string; className?: string; title?: string }[] = [];
  if (context !== '') {
    tail.push({
      key: 'context',
      text: context,
      title: share != null ? `${share}%` : undefined,
      className: cn(
        variant === 'error' && 'text-status-error',
        variant === 'warning' && 'text-status-warning',
      ),
    });
  }
  if (cached != null) {
    tail.push({
      key: 'cached',
      text: localize('com_ui_letibot_cached_value', { percent: cached }),
      title: localize('com_ui_letibot_cached'),
    });
  }
  for (const fact of lastTurnFacts(data.last_turn, localize)) {
    tail.push({ ...fact, title: localize('com_ui_letibot_last_turn') });
  }

  return (
    <div
      role="status"
      data-testid="letibot-status-bar"
      data-variant={variant}
      aria-label={`${data.llm}: ${localize(stateLabel[data.state])}`}
      className={cn(
        'letibot-ident text-text-secondary flex h-6 min-w-0 flex-wrap items-center gap-x-1.5 overflow-hidden text-xs leading-6 font-normal',
        className,
      )}
    >
      {/* The dot and the model are one item: the first item of a wrapping row never wraps away,
          it shrinks, so the model is cut last and never alone on a hidden line. */}
      <span className="flex max-w-full min-w-0 items-center gap-1.5">
        <span
          aria-hidden="true"
          data-testid="letibot-state-dot"
          className={cn('size-2 shrink-0 rounded-full', stateDot[data.state])}
        />
        {!hideModel && (
          <span
            data-testid="letibot-status-llm"
            title={data.llm}
            className="text-text-primary min-w-0 truncate font-medium"
          >
            {isSmallScreen ? shortLlm(data.llm) : data.llm}
          </span>
        )}
      </span>
      {/* Each separator goes with its fact, so a deleted fact takes its dot with it. */}
      {tail.map((fact, i) => (
        <span key={fact.key} className="shrink-0 whitespace-nowrap">
          {(i > 0 || !hideModel) && (
            <span aria-hidden="true" className="text-text-tertiary me-1.5">
              ·
            </span>
          )}
          <span
            data-testid={`letibot-status-${fact.key}`}
            title={fact.title}
            className={cn('tabular-nums', fact.className)}
          >
            {fact.text}
          </span>
        </span>
      ))}
    </div>
  );
}

/**
 * A standing notice from head-api, above the prompt. The session's figures moved to the header;
 * a notice is a sentence and keeps its own line, shown only while there is one to say.
 */
export function LetibotStatusNotice({
  endpoint,
  model,
  active = true,
}: {
  endpoint?: string | null;
  model?: string | null;
  active?: boolean;
}) {
  const enabled = active && endpoint === LETIBOT_ENDPOINT && model != null && model !== '';
  const status = useLetibotStatusQuery(endpoint ?? '', model ?? '', enabled);
  const pinned = useAtomValue(letibotPinnedNoticeAtom);
  if (!enabled || status.data == null) {
    return null;
  }
  /* The pinned notice above already says it; this line repeats a notice only once that one is gone. */
  const line = letibotNoticeLine(status.data.notice);
  if (line === '' || line === pinned) {
    return null;
  }
  return (
    <div
      role="status"
      data-testid="letibot-status-notice"
      title={line}
      className="text-text-secondary mb-1 truncate px-3 py-0.5 text-xs"
    >
      {line}
    </div>
  );
}
