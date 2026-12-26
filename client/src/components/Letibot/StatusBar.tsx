import { useAtomValue } from 'jotai';
import { Progress, cn } from '@librechat/client';
import {
  LETIBOT_ENDPOINT,
  formatLetibotTokens,
  letibotCachedPct,
  letibotCtxShare,
} from 'librechat-data-provider';
import type { LetibotNotice, LetibotSessionState } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useLetibotStatusQuery } from '~/data-provider/Letibot/session';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import { useLocalize } from '~/hooks';
import { letibotPinnedNoticeAtom } from './state';

/** The share of the window at which the bar turns amber, then red. The last few percent is where a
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

/**
 * What the session is doing and how full its context is, pinned above the prompt. It is the one
 * place the user sees the run without opening the session: a turn that starts while the window is
 * nearly full is a turn that loses the top of the conversation.
 *
 * A caption line, not a third bar: the card pill above it and the composer below are the boxes.
 * Every piece names its own colour token. The bar sits in the composer's dock, which is not a text
 * context the header's ink reaches, so a span that inherits one reads as dark ink on a dark bar.
 */
export default function LetibotStatusBar({
  endpoint,
  model,
  active = true,
}: {
  endpoint?: string | null;
  model?: string | null;
  /** Set false where the composer is not on screen, so a hidden chat stops polling. */
  active?: boolean;
}) {
  const localize = useLocalize();
  const isSmallScreen = useDrawerViewport();
  const enabled = active && endpoint === LETIBOT_ENDPOINT && model != null && model !== '';
  const status = useLetibotStatusQuery(endpoint ?? '', model ?? '', enabled);
  const data = status.data;
  const pinned = useAtomValue(letibotPinnedNoticeAtom);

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
  /* A phone has one line and no room for the unit; a desktop reads the window out in full.
   * Zero on both counts is head-api for "never measured", and `0 / 0 ctx` would read as an empty
   * conversation rather than an unmeasured one, so nothing is said. */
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
  /* The pinned notice above already says it; the bar repeats a notice only once that one is gone. */
  const line = letibotNoticeLine(data.notice);
  const notice = line === pinned ? '' : line;

  return (
    <div
      role="status"
      data-testid="letibot-status-bar"
      aria-label={`${data.llm}: ${localize(stateLabel[data.state])}`}
      className="letibot-ident text-text-primary mb-1 flex min-w-0 items-center gap-2 px-3 py-0.5 text-xs"
    >
      <span
        aria-hidden="true"
        data-testid="letibot-state-dot"
        className={cn('size-2 shrink-0 rounded-full', stateDot[data.state])}
      />
      {/* The name of the model is the one fact worth reading on any bar: it carries its own ink. */}
      <span data-testid="letibot-status-llm" className="text-text-primary truncate font-medium">
        {data.llm}
      </span>
      {context !== '' && (
        <span
          data-testid="letibot-status-context"
          className={cn(
            'text-text-secondary shrink-0 tabular-nums',
            variant === 'error' && 'text-status-error',
            variant === 'warning' && 'text-status-warning',
          )}
        >
          {context}
        </span>
      )}
      {cached != null && !isSmallScreen && (
        <span
          data-testid="letibot-status-cached"
          title={localize('com_ui_letibot_cached')}
          className="text-text-secondary shrink-0 tabular-nums"
        >
          {localize('com_ui_letibot_cached_value', { percent: cached })}
        </span>
      )}
      {share != null && (
        <Progress
          data-testid="letibot-status-progress"
          value={share}
          variant={variant}
          className="ms-auto h-1 w-16 shrink-0"
        />
      )}
      {notice !== '' && (
        <span
          data-testid="letibot-status-notice"
          title={notice}
          className="text-text-secondary min-w-0 flex-1 truncate"
        >
          {notice}
        </span>
      )}
    </div>
  );
}
