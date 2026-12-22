import { Progress, cn } from '@librechat/client';
import { LETIBOT_ENDPOINT, formatLetibotTokens } from 'librechat-data-provider';
import type { LetibotSessionState } from 'librechat-data-provider';
import { useLetibotStatusQuery } from '~/data-provider/Letibot/session';
import { useLocalize } from '~/hooks';
import type { TranslationKeys } from '~/hooks';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';

/** The share of the window at which the bar turns amber, then red. The last few percent is where a
 *  turn stops fitting, so the colour warns about the next message rather than the last one. */
export const LETIBOT_CTX_AMBER_SHARE = 80;
export const LETIBOT_CTX_RED_SHARE = 95;

type ProgressVariant = 'default' | 'warning' | 'error';

const stateDot: Record<LetibotSessionState, string> = {
  running: 'bg-status-success',
  asking: 'bg-status-warning',
  idle: 'bg-border-light',
};

const stateLabel: Record<LetibotSessionState, TranslationKeys> = {
  running: 'com_ui_letibot_state_running',
  asking: 'com_ui_letibot_state_asking',
  idle: 'com_ui_letibot_state_idle',
};

/**
 * What the session is doing and how full its context is, pinned above the prompt. It is the one
 * place the user sees the run without opening the session: a turn that starts while the window is
 * nearly full is a turn that loses the top of the conversation.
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

  if (!enabled || data == null) {
    return null;
  }

  const used = formatLetibotTokens(data.context_tokens);
  const total = formatLetibotTokens(data.context_window);
  const share =
    data.context_tokens != null && data.context_window != null && data.context_window > 0
      ? Math.min(100, Math.round((data.context_tokens / data.context_window) * 100))
      : null;
  let variant: ProgressVariant = 'default';
  if (share != null && share >= LETIBOT_CTX_RED_SHARE) {
    variant = 'error';
  } else if (share != null && share >= LETIBOT_CTX_AMBER_SHARE) {
    variant = 'warning';
  }
  /* A phone has one line and no room for the unit; a desktop reads the window out in full. */
  let context = '';
  if (used !== '') {
    if (total === '') {
      context = used;
    } else if (isSmallScreen) {
      context = `${used}/${total}`;
    } else {
      context = `${used} / ${total} ${localize('com_ui_letibot_ctx')}`;
    }
  }
  const notice = typeof data.notice === 'string' ? data.notice.trim() : '';

  return (
    <div
      role="status"
      data-testid="letibot-status-bar"
      aria-label={`${data.llm}: ${localize(stateLabel[data.state])}`}
      className="border-border-medium bg-surface-secondary mx-4 mb-2 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs"
    >
      <span
        aria-hidden="true"
        data-testid="letibot-state-dot"
        className={cn('size-2 shrink-0 rounded-full', stateDot[data.state])}
      />
      <span data-testid="letibot-status-llm" className="truncate">
        {data.llm}
      </span>
      {context !== '' && (
        <span
          data-testid="letibot-status-context"
          className="text-text-tertiary shrink-0 tabular-nums"
        >
          {context}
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
          className="text-text-tertiary min-w-0 flex-1 truncate"
        >
          {notice}
        </span>
      )}
    </div>
  );
}
