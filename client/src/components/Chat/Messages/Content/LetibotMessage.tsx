import { useContext, useEffect, useMemo } from 'react';
import { useSetAtom } from 'jotai';
import { getToolDisplayLabel, toolOutputFormat } from '@librechat/chat';
import { ChatContext, useMessageContext } from '@librechat/chat/react';
import {
  AttachmentGroup,
  LetibotNoReply,
  Notice,
  ToolCall,
  noticeKey,
} from '@librechat/chat/components';
import {
  cardFromLetibotContract,
  letibotMediaAttachment,
  noticePayload,
  parseLetibotSegments,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { LetibotToolContract, TAttachment } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { useToolLabelTitles } from '~/Providers/ToolLabelTitlesContext';
import { CardView } from './Card/CardView';
import { cardRequestAtom } from './Card/state';
import { isLetibotCardSettled, legacyCardContract } from '~/components/Letibot/legacyCard';
import FileDiff, { FileDiffRevealProvider, fileDiffFromContract } from './Parts/FileDiff';
import ToolPayload, { argsText } from '~/components/Letibot/ToolPayload';
import FileChangesSummary from './Parts/FileChangesSummary';
import type { FileChangeRow } from './Parts/FileChangesSummary';
import { letibotNoticeArrivedAtom } from '~/components/Letibot/state';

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

/** One tool call as the native LibreChat row, labelled with its name, target and outcome; the
 *  media its call made is handed to the row as attachments, as a native call hands its own. */
export function LetibotToolRow({
  tool,
  attachments = [],
  endpoint = '',
  model = '',
}: {
  tool: LetibotToolContract;
  /** The media the call made, drawn by the shared attachment renderer under the row. */
  attachments?: TAttachment[];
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
  // diff cards below has nothing of its own to show there and keeps the host's panel. So does a
  // whole document: the host's panel draws it rendered, the payload panel only as source.
  const isDocument = toolOutputFormat({ name: tool.name, input: args }) === 'markdown';
  const previews =
    argsText(tool.args).length > 0 ||
    (edits.length === 0 && (tool.output_truncated || (!isDocument && tool.output.length > 0)));
  return (
    <div className="not-prose my-1" data-testid="letibot-tool" data-outcome={tool.outcome}>
      <ToolCall
        initialProgress={1}
        isLast={false}
        isSubmitting={false}
        toolCallId={tool.id || undefined}
        name={tool.name}
        args={args}
        /** The fence names the call, so the row says it outright. `args` still carries the intent
         *  for the panel, but the collapsed header no longer reads its label out of that string. */
        headerLabel={toolIntent(tool, label)}
        // An edit's files are its diff cards below the row; the raw output would say it twice.
        output={edits.length > 0 ? '' : tool.output}
        infoBody={
          previews ? <ToolPayload tool={tool} endpoint={endpoint} model={model} /> : undefined
        }
        attachments={attachments.length > 0 ? attachments : undefined}
        runStepStatus={outcomeStatus(tool.outcome)}
      />
      {edits.length > 0 && (
        <div data-testid="letibot-tool-diffs" className="flex min-w-0 flex-col gap-2">
          {edits.map((edit, index) => (
            <FileDiff key={`${edit.path}-${index}`} edit={fileDiffFromContract(edit)} />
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
  const requestCard = useSetAtom(cardRequestAtom);
  const openCard = (card: ReturnType<typeof cardFromLetibotContract>) => {
    if (!message.conversationId) {
      return;
    }
    requestCard({
      conversationId: message.conversationId,
      at: Date.now(),
      reqId: card.decision.id,
      kind: card.kind,
      title: card.title,
      body: card.body,
    });
  };
  const segments = useMemo(() => parseLetibotSegments(text), [text]);
  const hasFence = segments.some((segment) => segment.type !== 'text');
  const legacy = useMemo(() => (hasFence ? null : legacyCardContract(text)), [hasFence, text]);
  const endpointIsLetibot = (chat?.conversation?.endpoint as string | undefined) === 'letibot';
  const letibot = isLetibot ?? endpointIsLetibot;
  const submitting = isSubmitting ?? message.isSubmitting ?? false;
  const endpoint =
    typeof chat?.conversation?.endpoint === 'string' ? chat.conversation.endpoint : '';
  const model = typeof chat?.conversation?.model === 'string' ? chat.conversation.model : '';
  /** The media each fence names, built once per message: an attachment keeps its identity across
   *  renders, so a row whose bytes failed does not ask for them again on every re-render. */
  const attachmentsAt = useMemo(
    () =>
      segments.map((segment) =>
        segment.type === 'media'
          ? segment.media.items.map((item) =>
              letibotMediaAttachment(item, { callId: segment.media.call_id, endpoint, model }),
            )
          : null,
      ),
    [segments, endpoint, model],
  );

  /* A notice arriving mid-turn is news the banner above the composer has not read yet. One
     announcement per notice, not one per re-render of the streaming text. */
  const announce = useSetAtom(letibotNoticeArrivedAtom);
  const arrivedKey = segments
    .filter((segment) => segment.type === 'notice')
    .map((segment) => noticeKey(noticePayload(segment.notice)))
    .join('|');
  useEffect(() => {
    if (submitting && arrivedKey && message.conversationId) {
      announce({ conversationId: message.conversationId, at: Date.now() });
    }
  }, [submitting, arrivedKey, message.conversationId, announce]);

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
    const legacyCard = cardFromLetibotContract(legacy, { reqId });
    content.push(
      <CardView
        key="legacy-card"
        placement="inline"
        card={legacyCard}
        onOpen={legacyCard.decision.status === 'open' ? () => openCard(legacyCard) : undefined}
      />,
    );
  } else {
    const lastText = segments.reduce(
      (last, segment, index) => (segment.type === 'text' ? index : last),
      -1,
    );
    // The media fence of a call follows that call's tool fence, so its attachments join that row.
    let lastTool: { tool: LetibotToolContract; at: number } | null = null;
    const mediaAt: TAttachment[][] = [];
    segments.forEach((segment, index) => {
      if (segment.type === 'text') {
        content.push(
          <div key={`text-${index}`}>{renderMarkdown(segment.text, index === lastText)}</div>,
        );
      } else if (segment.type === 'tool') {
        lastTool = { tool: segment.tool, at: content.length };
        content.push(
          <LetibotToolRow
            key={`tool-${index}`}
            tool={segment.tool}
            endpoint={endpoint}
            model={model}
          />,
        );
      } else if (segment.type === 'media') {
        const fence = segment.media;
        const attachments = attachmentsAt[index] ?? [];
        const under =
          lastTool &&
          (fence.call_id === '' || lastTool.tool.id === '' || fence.call_id === lastTool.tool.id)
            ? lastTool
            : null;
        if (under) {
          const joined = [...(mediaAt[under.at] ?? []), ...attachments];
          mediaAt[under.at] = joined;
          content[under.at] = (
            <LetibotToolRow
              key={`tool-${under.at}`}
              tool={under.tool}
              attachments={joined}
              endpoint={endpoint}
              model={model}
            />
          );
        } else {
          content.push(
            <div key={`media-${index}`} className="not-prose my-1 max-w-full min-w-0">
              <AttachmentGroup attachments={attachments} />
            </div>,
          );
        }
      } else if (segment.type === 'files') {
        content.push(
          <FileChangesSummary
            key={`files-${index}`}
            rows={segment.files.files.map(
              (file): FileChangeRow => ({
                path: file.path,
                added: file.added,
                removed: file.removed,
                created: file.created,
              }),
            )}
          />,
        );
      } else if (segment.type === 'notice') {
        content.push(
          <Notice key={`notice-${index}`} {...noticePayload(segment.notice)} placement="inline" />,
        );
      } else {
        const card = cardFromLetibotContract(segment.card, { reqId });
        const streaming = segment.streaming === true;
        content.push(
          <CardView
            key={`card-${index}`}
            placement="inline"
            card={
              streaming ? { ...card, decision: { ...card.decision, status: 'streaming' } } : card
            }
            streaming={streaming}
            onOpen={
              !streaming && card.decision.status === 'open' ? () => openCard(card) : undefined
            }
          />,
        );
      }
    });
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
      <FileDiffRevealProvider>{content}</FileDiffRevealProvider>
    </div>
  );
}
