import { useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { getToolDisplayLabel } from '@librechat/chat';
import { ToolCall, LetibotNoReply } from '@librechat/chat/components';
import { ContentTypes, parseLetibotSegments } from 'librechat-data-provider';
import { ChatContext, useMessageContext } from '@librechat/chat/react';
import type {
  LetibotMediaContract,
  LetibotToolContract,
  TMessageContentParts,
} from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { useToolLabelTitles } from '~/Providers/ToolLabelTitlesContext';
import { groupSequentialToolCalls } from '~/utils/groupToolCalls';
import ToolCallGroup from './ToolCallGroup';
import type { PartWithIndex } from './ParallelContent';
import { LetibotCardView, isLetibotCardSettled, legacyCardContract } from './LetibotCard';
import { LetibotNoticeView } from './LetibotNotice';
import DiffCard, { LetibotDiffRevealProvider } from '~/components/Letibot/DiffCard';
import ToolPayload, { argsText } from '~/components/Letibot/ToolPayload';
import FilesCard from '~/components/Letibot/FilesCard';
import MediaCard from '~/components/Letibot/Media/MediaCard';

type LetibotStatus = 'running' | 'waiting' | 'done';

const QUESTION = '**The session asks a question**';
const PERMISSION = '**The session needs permission**';

function outcomeStatus(outcome: string): 'completed' | 'failed' {
  return outcome === 'failed' || outcome === 'denied' || outcome === 'timeout'
    ? 'failed'
    : 'completed';
}

/**
 * A fence as the tool-call part native grouping reads: the group header counts these and names
 * each by its own title, and the row inside is still drawn from the fence, media and all. `idx`
 * stays the run's own order; the group's rule (two calls, or one beside reasoning) is native's.
 */
function fencePart(tool: LetibotToolContract, index: number): TMessageContentParts {
  return {
    type: ContentTypes.TOOL_CALL,
    tool_call: {
      id: tool.id || `letibot-call-${index}`,
      name: tool.name,
      args: tool.args,
      output: tool.output,
      progress: 1,
      runStepStatus: outcomeStatus(tool.outcome),
    },
  } as unknown as TMessageContentParts;
}

function toolIntent(tool: LetibotToolContract, label: string): string {
  const head = tool.target ? `${label}: ${tool.target}` : label;
  return `${head} · ${tool.outcome}`;
}

/** One tool call as the native LibreChat row, labelled with its name, target and outcome; the
 *  media its call made is drawn under it, before any diff. */
export function LetibotToolRow({
  tool,
  media = [],
  endpoint = '',
  model = '',
}: {
  tool: LetibotToolContract;
  media?: LetibotMediaContract[];
  /** The session the row belongs to: the panel reads the whole call by its endpoint and model. */
  endpoint?: string;
  model?: string;
}) {
  const localize = useLocalize();
  const labelTitles = useToolLabelTitles();
  /** The tool's own advertised title first, the fence's wording next, the humanized name last: a
   *  person reads a title, never the raw id. */
  const own = tool.label.trim();
  const label = own
    ? (labelTitles?.tools?.[tool.name] ?? own)
    : getToolDisplayLabel(tool.name, localize, undefined, labelTitles);
  const args = JSON.stringify({ intent: toolIntent(tool, label), target: tool.target });
  const { edits } = tool;
  // A version 2 fence previews the call's arguments and output; a row whose output is drawn as
  // diff cards below has nothing of its own to show there and keeps the host's panel.
  const previews =
    argsText(tool.args).length > 0 ||
    (edits.length === 0 && (tool.output.length > 0 || tool.output_truncated));
  return (
    <div className="not-prose my-1" data-testid="letibot-tool" data-outcome={tool.outcome}>
      <ToolCall
        initialProgress={1}
        isLast={false}
        isSubmitting={false}
        toolCallId={tool.id || undefined}
        name={tool.name}
        args={args}
        // An edit's files are its diff cards below the row; the raw output would say it twice.
        output={edits.length > 0 ? '' : tool.output}
        infoBody={
          previews ? <ToolPayload tool={tool} endpoint={endpoint} model={model} /> : undefined
        }
        runStepStatus={outcomeStatus(tool.outcome)}
      />
      {media.length > 0 && (
        <div data-testid="letibot-tool-media" className="flex min-w-0 flex-col gap-2">
          {media.map((fence, index) => (
            <MediaCard
              key={`${fence.call_id}-${index}`}
              media={fence}
              endpoint={endpoint}
              model={model}
            />
          ))}
        </div>
      )}
      {edits.length > 0 && (
        <div data-testid="letibot-tool-diffs" className="flex min-w-0 flex-col gap-2">
          {edits.map((edit, index) => (
            <DiffCard key={`${edit.path}-${index}`} edit={edit} />
          ))}
        </div>
      )}
    </div>
  );
}

const STATUS: Record<LetibotStatus, { label: string; dot: string }> = {
  running: { label: 'Running', dot: 'bg-status-info animate-pulse' },
  waiting: { label: 'Waiting on you', dot: 'bg-status-warning' },
  done: { label: 'Done', dot: 'bg-status-success' },
};

function StatusChip({ status }: { status: LetibotStatus }) {
  const { label, dot } = STATUS[status];
  return (
    <div
      className="not-prose text-text-secondary mb-1 flex items-center gap-1.5 text-xs"
      data-testid="letibot-status"
      data-status={status}
    >
      <span className={`inline-block h-2 w-2 rounded-full ${dot}`} aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

function legacyHeadlineIndex(text: string): number {
  const question = text.indexOf(QUESTION);
  const permission = text.indexOf(PERMISSION);
  if (question < 0) {
    return permission;
  }
  if (permission < 0) {
    return question;
  }
  return Math.min(question, permission);
}

/**
 * One assistant message from a letibot endpoint: readable markdown, tool rows, file diffs, cards
 * and notices in the order they arrived, plus the turn's status. A plain message renders exactly
 * as before. A card is one line that opens the dock at that card; the dock above the composer is
 * where it is answered. A notice is one line in its level's colour. An edit's diff cards and the
 * turn's file summary share one scope, so a summary row can jump to its diff.
 */
export default function LetibotMessage({
  text,
  renderMarkdown,
  isSubmitting,
  isLetibot,
  isLatestMessage,
  reqId,
}: {
  text: string;
  renderMarkdown: (segment: string, isLast: boolean) => ReactNode;
  isSubmitting?: boolean;
  isLetibot?: boolean;
  isLatestMessage?: boolean;
  /** head-api's id for the card the message holds, when its metadata names one. */
  reqId?: string;
}) {
  const chat = useContext(ChatContext);
  const message = useMessageContext();
  const segments = useMemo(() => parseLetibotSegments(text), [text]);
  const hasFence = segments.some((segment) => segment.type !== 'text');
  const legacy = useMemo(() => (hasFence ? null : legacyCardContract(text)), [hasFence, text]);
  const endpointIsLetibot = (chat?.conversation?.endpoint as string | undefined) === 'letibot';
  const letibot = isLetibot ?? endpointIsLetibot;
  const submitting = isSubmitting ?? message.isSubmitting ?? false;
  const endpoint =
    typeof chat?.conversation?.endpoint === 'string' ? chat.conversation.endpoint : '';
  const model = typeof chat?.conversation?.model === 'string' ? chat.conversation.model : '';

  if (!letibot && !hasFence && !legacy) {
    return <>{renderMarkdown(text, true)}</>;
  }

  const waiting =
    segments.some((segment) => segment.type === 'card' && !segment.card.settled) ||
    (legacy != null && !legacy.settled && !isLetibotCardSettled(text));
  let status: LetibotStatus = 'done';
  if (submitting) {
    status = 'running';
  } else if (waiting) {
    status = 'waiting';
  }

  const content: ReactNode[] = [];
  if (legacy) {
    const heading = legacyHeadlineIndex(text);
    const before = heading > 0 ? text.slice(0, heading).trim() : '';
    if (before.length > 0) {
      content.push(<div key="legacy-before">{renderMarkdown(before, false)}</div>);
    }
    content.push(
      <LetibotCardView
        key="legacy-card"
        card={legacy}
        reqId={reqId}
        conversationId={message.conversationId}
      />,
    );
  } else {
    const lastText = segments.reduce(
      (last, segment, index) => (segment.type === 'text' ? index : last),
      -1,
    );
    /* A run of consecutive tool fences is one native tool group: its header says how many calls
       ran and names them by their titles, its body is the per-call rows, and the media a call made
       stays under the row it belongs to. The rule for what folds is native's, not a copy of it. */
    let run: { tool: LetibotToolContract; media: LetibotMediaContract[] }[] = [];
    let lastTool: { tool: LetibotToolContract; media: LetibotMediaContract[] } | null = null;
    const flushRun = () => {
      const items = run;
      lastTool = null;
      run = [];
      if (items.length === 0) {
        return;
      }
      const parts: PartWithIndex[] = items.map((item, at) => ({
        part: fencePart(item.tool, at),
        idx: at,
      }));
      const byPart = new Map(parts.map((entry, at) => [entry.part, items[at]] as const));
      const row = (
        item: { tool: LetibotToolContract; media: LetibotMediaContract[] },
        key: string,
      ) => (
        <LetibotToolRow
          key={key}
          tool={item.tool}
          media={item.media}
          endpoint={endpoint}
          model={model}
        />
      );
      for (const [at, group] of groupSequentialToolCalls(parts).entries()) {
        if (group.type === 'tool-group') {
          content.push(
            <ToolCallGroup
              key={`tool-group-${at}`}
              parts={group.parts}
              isSubmitting={submitting}
              isLast={false}
              showThinking={false}
              lastContentIdx={group.parts.length - 1}
              renderPart={(part) => {
                const item = byPart.get(part);
                return item ? row(item, `tool-${part.idx}`) : null;
              }}
            />,
          );
          continue;
        }
        const item = byPart.get(group.part.part);
        if (item) {
          content.push(row(item, `tool-${group.part.idx}`));
        }
      }
    };
    segments.forEach((segment, index) => {
      if (segment.type === 'text') {
        flushRun();
        content.push(
          <div key={`text-${index}`}>{renderMarkdown(segment.text, index === lastText)}</div>,
        );
      } else if (segment.type === 'tool') {
        lastTool = { tool: segment.tool, media: [] };
        run.push(lastTool);
      } else if (segment.type === 'media') {
        const fence = segment.media;
        const under =
          lastTool &&
          (fence.call_id === '' || lastTool.tool.id === '' || fence.call_id === lastTool.tool.id)
            ? lastTool
            : null;
        if (under) {
          under.media = [...under.media, fence];
        } else {
          flushRun();
          content.push(
            <div key={`media-${index}`} className="not-prose my-1 max-w-full min-w-0">
              <MediaCard media={fence} endpoint={endpoint} model={model} />
            </div>,
          );
        }
      } else if (segment.type === 'files') {
        flushRun();
        content.push(<FilesCard key={`files-${index}`} files={segment.files} />);
      } else if (segment.type === 'notice') {
        flushRun();
        content.push(
          <LetibotNoticeView
            key={`notice-${index}`}
            notice={segment.notice}
            conversationId={message.conversationId}
            arriving={submitting}
          />,
        );
      } else {
        flushRun();
        content.push(
          <LetibotCardView
            key={`card-${index}`}
            card={segment.card}
            reqId={reqId}
            conversationId={message.conversationId}
            streaming={segment.streaming === true}
          />,
        );
      }
    });
    flushRun();
  }

  /* A turn that ended with nothing to read is never a blank bubble: one faint line says the
     session had no reply. A notice is not a reply either, so it stays under the line. */
  const hasBody =
    legacy != null ||
    segments.some(
      (segment) =>
        (segment.type === 'text' && segment.text.trim().length > 0) ||
        segment.type === 'card' ||
        segment.type === 'tool' ||
        segment.type === 'files',
    );
  if (!submitting && !hasBody) {
    content.unshift(<LetibotNoReply key="no-reply" />);
  }

  /* The message is a shrink-to-fit item of a flex column (items-start): unbounded, its min-content
     is a card line's unbroken text, which widens the whole column past the viewport. Bounded to the
     column, the line cuts to an ellipsis and its state chip stays on screen. */
  return (
    <div
      data-testid="letibot-message"
      className="max-w-full min-w-0"
      data-status={status}
      data-latest={isLatestMessage ? 'true' : undefined}
    >
      <StatusChip status={status} />
      <LetibotDiffRevealProvider>{content}</LetibotDiffRevealProvider>
    </div>
  );
}
