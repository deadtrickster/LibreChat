import { useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { getToolDisplayLabel } from '@librechat/chat';
import { ToolCall } from '@librechat/chat/components';
import { parseLetibotSegments } from 'librechat-data-provider';
import { ChatContext, useMessageContext } from '@librechat/chat/react';
import type { LetibotToolContract } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { useToolLabelTitles } from '~/Providers/ToolLabelTitlesContext';
import { LetibotCardView, isLetibotCardSettled, legacyCardContract } from './LetibotCard';
import { LetibotNoticeView } from './LetibotNotice';

type LetibotStatus = 'running' | 'waiting' | 'done';

const QUESTION = '**The session asks a question**';
const PERMISSION = '**The session needs permission**';

function outcomeStatus(outcome: string): 'completed' | 'failed' {
  return outcome === 'failed' || outcome === 'denied' || outcome === 'timeout'
    ? 'failed'
    : 'completed';
}

function toolIntent(tool: LetibotToolContract, label: string): string {
  const head = tool.target ? `${label}: ${tool.target}` : label;
  return `${head} · ${tool.outcome}`;
}

/** One tool call as the native LibreChat row, labelled with its name, target and outcome. */
export function LetibotToolRow({ tool }: { tool: LetibotToolContract }) {
  const localize = useLocalize();
  const labelTitles = useToolLabelTitles();
  const label = getToolDisplayLabel(tool.name, localize, undefined, labelTitles);
  const args = JSON.stringify({ intent: toolIntent(tool, label), target: tool.target });
  return (
    <div className="not-prose my-1" data-testid="letibot-tool" data-outcome={tool.outcome}>
      <ToolCall
        initialProgress={1}
        isLast={false}
        isSubmitting={false}
        toolCallId={tool.id || undefined}
        name={tool.name}
        args={args}
        output={tool.output}
        runStepStatus={outcomeStatus(tool.outcome)}
      />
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
 * One assistant message from a letibot endpoint: readable markdown, tool rows, cards and notices
 * in the order they arrived, plus the turn's status. A plain message renders exactly as before. A
 * card is one line that opens the dock at that card; the dock above the composer is where it is
 * answered. A notice is one line in its level's colour.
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
    segments.forEach((segment, index) => {
      if (segment.type === 'text') {
        content.push(
          <div key={`text-${index}`}>{renderMarkdown(segment.text, index === lastText)}</div>,
        );
      } else if (segment.type === 'tool') {
        content.push(<LetibotToolRow key={`tool-${index}`} tool={segment.tool} />);
      } else if (segment.type === 'notice') {
        content.push(
          <LetibotNoticeView
            key={`notice-${index}`}
            notice={segment.notice}
            conversationId={message.conversationId}
            arriving={submitting}
          />,
        );
      } else {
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
      {content}
    </div>
  );
}
