import { useState } from 'react';
import { ScrollText } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Progress, Spinner } from '@librechat/client';
import {
  ContextGauge as Gauge,
  ContextUsagePopover as UsagePopover,
} from '@librechat/chat/components';
import { formatLetibotTokens, letibotCachedPct, letibotCtxShare } from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';
import { letibotStatusKey, useLetibotStatusQuery } from '~/data-provider/Letibot/session';
import {
  refusalMessage,
  useLetibotVerbsQuery,
  useRunLetibotVerbMutation,
  verbRefusal,
} from '~/data-provider/Letibot/verbs';
import { useLocalize } from '~/hooks';

/** The verb head-api answers itself with the TUI's own compaction frame. */
const COMPACT_VERB = 'compact';

type Outcome = { ok: boolean; text: string };

/** The card's compaction control. Shown only when the session's verb list offers `/compact`. */
function CompactSession({
  endpoint,
  model,
  stopped,
  running,
  outcome,
  onCompact,
}: {
  endpoint: string;
  model: string;
  stopped: boolean;
  running: boolean;
  outcome: Outcome | null;
  onCompact: () => void;
}) {
  const localize = useLocalize();
  const verbs = useLetibotVerbsQuery(endpoint, model, true);
  const offered = verbs.data?.verbs?.some((v) => v.verb === COMPACT_VERB) === true;
  if (!offered) {
    return null;
  }
  return (
    <>
      <div className="border-border-light border-t" role="separator" />
      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          onClick={onCompact}
          disabled={stopped || running}
          aria-busy={running}
          data-testid="letibot-compact"
          className="h-10 w-full justify-center md:[@media(pointer:fine)]:h-8"
        >
          {running ? (
            <Spinner className="size-4" />
          ) : (
            <ScrollText className="size-4" aria-hidden="true" />
          )}
          {localize(running ? 'com_ui_context_compacting' : 'com_ui_context_compact')}
        </Button>
        <p className="text-text-secondary text-xs">{localize('com_ui_letibot_compact_info')}</p>
        {outcome != null && (
          <p
            role="status"
            data-testid="letibot-compact-outcome"
            className={outcome.ok ? 'text-text-secondary text-xs' : 'text-status-error text-xs'}
          >
            {outcome.text}
          </p>
        )}
      </div>
    </>
  );
}

/**
 * The composer's context ring on a letibot chat. The session keeps its own context, so the ring
 * reads head-api's measurement (the status strip's source), never this chat's local copy, and
 * compaction is the session's `/compact`, never a summary turn written into this chat.
 */
export default function LetibotTokenUsage({
  conversation,
}: {
  conversation: TConversation | null;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const endpoint = conversation?.endpoint ?? '';
  const model = conversation?.model ?? '';
  const status = useLetibotStatusQuery(endpoint, model, model !== '');
  const compact = useRunLetibotVerbMutation();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const ctx = status.data?.ctx;
  const share = letibotCtxShare(ctx);
  if (ctx == null || share == null) {
    return null;
  }
  const used = formatLetibotTokens(ctx.resident);
  const total = formatLetibotTokens(ctx.window);
  const cached = letibotCachedPct(ctx);
  const running = compact.isLoading;

  const onCompact = () => {
    setOutcome(null);
    compact.mutate(
      { endpoint, model, line: `/${COMPACT_VERB}` },
      {
        onSuccess: (answer) => {
          setOutcome({ ok: answer.ok !== false, text: answer.text });
          queryClient.invalidateQueries(letibotStatusKey(endpoint, model));
        },
        onError: (error) => setOutcome({ ok: false, text: refusalMessage(verbRefusal(error)) }),
      },
    );
  };

  return (
    <UsagePopover
      resetKey={conversation?.conversationId ?? ''}
      label={localize('com_ui_context_usage_label', { 0: used, 1: total, 2: String(share) })}
      cardLabel={localize('com_ui_context_usage')}
      busy={running}
      trigger={(open) =>
        running && !open ? (
          <Spinner tone="secondary" className="size-5" />
        ) : (
          <span
            role="meter"
            aria-valuemin={0}
            aria-valuemax={ctx.window}
            aria-valuenow={ctx.resident}
            aria-label={localize('com_ui_context_usage')}
            className="flex items-center justify-center"
            data-testid="letibot-context-ring"
          >
            <Gauge percent={share} indeterminate={false} />
          </span>
        )
      }
    >
      <div className="space-y-3" data-testid="token-usage-card" data-source="letibot">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4">
            <span className="text-text-primary text-sm font-medium">
              {localize('com_ui_context_window')}
            </span>
            <span
              className="text-text-secondary text-xs font-medium tabular-nums"
              data-testid="letibot-context-figures"
            >
              {`${used} / ${total} (${share}%)`}
            </span>
          </div>
          <Progress value={share} aria-label={localize('com_ui_context_usage')} />
          {cached != null && (
            <div className="text-text-secondary flex justify-between gap-4 text-xs">
              <span>{localize('com_ui_letibot_cached')}</span>
              <span className="tabular-nums" data-testid="letibot-context-cached">
                {`${cached}%`}
              </span>
            </div>
          )}
        </div>
        <CompactSession
          endpoint={endpoint}
          model={model}
          stopped={status.data?.state === 'stopped'}
          running={running}
          outcome={outcome}
          onCompact={onCompact}
        />
      </div>
    </UsagePopover>
  );
}
