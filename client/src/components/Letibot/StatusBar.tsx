import { useLayoutEffect, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { Progress, cn } from '@librechat/client';
import {
  LETIBOT_ENDPOINT,
  formatLetibotTokens,
  letibotCachedPct,
  letibotCtxShare,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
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

/** The pieces of the header line in the order they give way: the first goes first. */
export const FACT_DROP_ORDER = ['cached', 'bar', 'ctxLong', 'ctx', 'title'] as const;
export type FactKey = (typeof FACT_DROP_ORDER)[number];

/**
 * Which pieces fit in `available` pixels: the model always stays, and the others are deleted in
 * `FACT_DROP_ORDER` until the rest fit. An unmeasured row (0) keeps every piece.
 */
export function fitFacts(
  widths: Partial<Record<FactKey | 'model', number>>,
  available: number,
  gap: number,
): Set<FactKey> {
  /* A title is a piece only where there is one; the others are kept until measured. */
  const shown = new Set<FactKey>(
    FACT_DROP_ORDER.filter((key) => key !== 'title' || (widths.title ?? 0) > 0),
  );
  if (available <= 0) {
    return shown;
  }
  /* `ctxLong` is the unit the context adds to itself, not a piece of its own: no gap. */
  const total = () => {
    const parts = [widths.model ?? 0, ...[...shown].map((key) => widths[key] ?? 0)].filter(
      (w) => w > 0,
    );
    const pieces = parts.length - (shown.has('ctxLong') && (widths.ctxLong ?? 0) > 0 ? 1 : 0);
    return parts.reduce((sum, w) => sum + w, 0) + gap * Math.max(pieces - 1, 0);
  };
  for (const key of FACT_DROP_ORDER) {
    if (total() <= available) {
      break;
    }
    shown.delete(key);
  }
  /* A title that gave way can leave room for a smaller piece dropped before it: take those back,
     most wanted first. */
  if (!shown.has('title')) {
    for (const key of [...FACT_DROP_ORDER].reverse()) {
      if (key === 'title' || shown.has(key) || (widths[key] ?? 0) <= 0) {
        continue;
      }
      if (key === 'ctxLong' && !shown.has('ctx')) {
        continue;
      }
      shown.add(key);
      if (total() > available) {
        shown.delete(key);
      }
    }
  }
  return shown;
}

/** The gap between the line's pieces, `gap-2`, in CSS pixels at the default rem. */
const FACT_GAP = 8;
/** The narrowest a title is drawn before it gives way: a phone's two lines, else one. */
const TITLE_FLOOR = { compact: 72, wide: 120 };

/**
 * The session's facts in the header's row, beside the title: what the session is doing, the
 * model, how full the window is and what came from cache. They fit by deletion, as the TUI header
 * does: the cache share, the bar, the context's unit, the context and the title give way in that order, and the model
 * stays and shortens last. The row's height never changes, so nothing moves the conversation.
 */
export default function LetibotStatusBar({
  endpoint,
  model,
  active = true,
  withModel = true,
  title,
}: {
  endpoint?: string | null;
  model?: string | null;
  /** Set false where the chat is not on screen, so a hidden chat stops polling. */
  active?: boolean;
  /** False where a chip beside the line already names the model. */
  withModel?: boolean;
  /** The chat's title, one of the pieces that gives way. */
  title?: ReactNode;
}) {
  const localize = useLocalize();
  const isSmallScreen = useDrawerViewport();
  const enabled = active && endpoint === LETIBOT_ENDPOINT && model != null && model !== '';
  const status = useLetibotStatusQuery(endpoint ?? '', model ?? '', enabled);
  const data = enabled ? status.data : undefined;
  const row = useRef<HTMLDivElement>(null);
  const ghost = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Set<FactKey> | null>(null);

  const used = data ? formatLetibotTokens(data.ctx.resident) : '';
  const total = data ? formatLetibotTokens(data.ctx.window) : '';
  const share = data ? letibotCtxShare(data.ctx) : null;
  const cached = data ? letibotCachedPct(data.ctx) : null;
  let variant: ProgressVariant = 'default';
  if (share != null && share >= LETIBOT_CTX_RED_SHARE) {
    variant = 'error';
  } else if (share != null && share >= LETIBOT_CTX_AMBER_SHARE) {
    variant = 'warning';
  }
  /* A phone has no room for the unit; a desktop reads the window out in full. Zero on both counts
   * is head-api for "never measured", and `0 / 0 ctx` would read as an empty conversation. */
  const measured = data != null && (data.ctx.window > 0 || data.ctx.resident > 0);
  /* The context shortens before it goes: `41k / 262k ctx`, then `41k/262k`. */
  let context = '';
  let contextShort = '';
  if (measured && used !== '') {
    contextShort = total === '' ? used : `${used}/${total}`;
    context =
      total === '' || isSmallScreen
        ? contextShort
        : `${used} / ${total} ${localize('com_ui_letibot_ctx')}`;
  }
  const cachedText =
    cached != null && !isSmallScreen
      ? localize('com_ui_letibot_cached_value', { percent: cached })
      : '';
  const llm = withModel && data ? data.llm : '';

  useLayoutEffect(() => {
    const rowNode = row.current;
    const ghostNode = ghost.current;
    if (rowNode == null || ghostNode == null) {
      return;
    }
    const measure = () => {
      const width = (key: string) => {
        const el = ghostNode.querySelector<HTMLElement>(`[data-fact="${key}"]`);
        return el ? Math.ceil(el.getBoundingClientRect().width) : 0;
      };
      const hasTitle = (titleRef.current?.textContent ?? '').trim() !== '';
      const floor = isSmallScreen ? TITLE_FLOOR.compact : TITLE_FLOOR.wide;
      const next = fitFacts(
        {
          model: width('model'),
          ctx: width('ctxShort'),
          ctxLong: Math.max(width('ctx') - width('ctxShort'), 0),
          cached: width('cached'),
          bar: width('bar'),
          title: hasTitle ? floor : 0,
        },
        Math.floor(rowNode.getBoundingClientRect().width),
        FACT_GAP,
      );
      setShown((prev) =>
        prev != null && prev.size === next.size && [...next].every((key) => prev.has(key))
          ? prev
          : next,
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(rowNode);
    observer.observe(ghostNode);
    if (titleRef.current) {
      observer.observe(titleRef.current);
    }
    return () => observer.disconnect();
  }, [isSmallScreen, llm, context, contextShort, cachedText, share]);

  const has = (key: FactKey) => shown == null || shown.has(key);
  const titleShown = title != null && has('title');

  return (
    <div ref={row} className="relative flex min-w-0 flex-[3_1_0%] items-center gap-2">
      {title != null && (
        <div
          ref={titleRef}
          data-testid="header-title-slot"
          className={cn('flex min-w-0 flex-1 items-center', !titleShown && 'hidden')}
        >
          {title}
        </div>
      )}
      {data != null && (
        <div
          role="status"
          data-testid="letibot-status-bar"
          aria-label={`${data.llm}: ${localize(stateLabel[data.state])}`}
          className={cn(
            'text-text-primary flex min-w-0 items-center gap-2 text-xs font-normal whitespace-nowrap',
            !titleShown && 'flex-1',
          )}
        >
          <span
            aria-hidden="true"
            data-testid="letibot-state-dot"
            className={cn('size-2 shrink-0 rounded-full', stateDot[data.state])}
          />
          {llm !== '' && (
            <span
              data-testid="letibot-status-llm"
              className="text-text-primary truncate font-medium"
            >
              {llm}
            </span>
          )}
          {context !== '' && has('ctx') && (
            <span
              data-testid="letibot-status-context"
              className={cn(
                'text-text-secondary shrink-0 tabular-nums',
                variant === 'error' && 'text-status-error',
                variant === 'warning' && 'text-status-warning',
              )}
            >
              {has('ctxLong') ? context : contextShort}
            </span>
          )}
          {cachedText !== '' && has('cached') && (
            <span
              data-testid="letibot-status-cached"
              title={localize('com_ui_letibot_cached')}
              className="text-text-secondary shrink-0 tabular-nums"
            >
              {cachedText}
            </span>
          )}
          {share != null && has('bar') && (
            <Progress
              data-testid="letibot-status-progress"
              value={share}
              variant={variant}
              className="h-1 w-16 shrink-0"
            />
          )}
        </div>
      )}
      {/* An invisible copy of every piece at its natural width: a deleted piece has none to read. */}
      <div
        ref={ghost}
        aria-hidden="true"
        className="pointer-events-none invisible absolute start-0 top-0 flex gap-2 text-xs font-normal whitespace-nowrap"
      >
        <span data-fact="model" className="flex items-center gap-2 font-medium">
          {data != null && <span className="size-2" />}
          {llm}
        </span>
        {context !== '' && (
          <span data-fact="ctx" className="tabular-nums">
            {context}
          </span>
        )}
        {contextShort !== '' && (
          <span data-fact="ctxShort" className="tabular-nums">
            {contextShort}
          </span>
        )}
        {cachedText !== '' && (
          <span data-fact="cached" className="tabular-nums">
            {cachedText}
          </span>
        )}
        {share != null && <span data-fact="bar" className="block h-1 w-16" />}
      </div>
    </div>
  );
}

/**
 * A notice head-api is saying about the session, as a caption line above the prompt. The pinned
 * notice above already says it; this repeats one only once that one is gone.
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
  const line = enabled && status.data ? letibotNoticeLine(status.data.notice) : '';
  if (line === '' || line === pinned) {
    return null;
  }
  return (
    <div
      role="status"
      data-testid="letibot-status-notice-row"
      className="mb-1 flex min-w-0 items-center px-3 py-0.5 text-xs"
    >
      <span
        data-testid="letibot-status-notice"
        title={line}
        className="text-text-secondary min-w-0 flex-1 truncate"
      >
        {line}
      </span>
    </div>
  );
}
