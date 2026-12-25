import { useContext, useEffect, useMemo } from 'react';
import { useSetAtom } from 'jotai';
import { ChatContext, useMessageContext } from '@librechat/chat/react';
import {
  AttachmentGroup,
  LetibotNoReply,
  isTranscriptNote,
  noticeKey,
} from '@librechat/chat/components';
import {
  LETIBOT_TURN_CONTINUES,
  cardFromLetibotContract,
  letibotMediaAttachment,
  noticePayload,
  parseLetibotSegments,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { TAttachment } from 'librechat-data-provider';
import { CardView } from './Card/CardView';
import { cardRequestAtom } from './Card/state';
import { legacyCardContract } from '~/components/Letibot/legacyCard';
import FileChangesSummary from './Parts/FileChangesSummary';
import LetibotNotice from './Parts/LetibotNotice';
import BackgroundGroup from './BackgroundGroup';
import { backgroundRuns, textKind } from './background';
import type { BackgroundItem, BackgroundKind } from './background';
import type { BackgroundNoteProps } from './BackgroundGroup';
import type { FileChangeRow } from './Parts/FileChangesSummary';
import { letibotNoticeArrivedAtom } from '~/components/Letibot/state';
import LetibotReplyRecovery from '~/components/Letibot/ReplyRecovery';

const QUESTION = '**The session asks a question**';
const PERMISSION = '**The session needs permission**';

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
 * One assistant message from a letibot endpoint: readable markdown, media, file summaries, cards
 * and notices in the order they arrived. Running and done are the native turn's own indicators,
 * never a letibot line. A plain message renders exactly as before. A card is one line that opens the dock at that card. A tool call is not drawn here:
 * the API maps each tool fence into a `tool_call` part, drawn by the shared native row.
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
    /* Runs of background turns (notes and the no-op answers to them) fold into one block. */
    const kinds: BackgroundKind[] = segments.map((segment) => {
      if (segment.type === 'text') {
        return textKind(segment.text);
      }
      if (segment.type === 'notice') {
        const notice = noticePayload(segment.notice);
        /* A prompt another head sent is the person's, never background. */
        return notice.level === 'info' && notice.kind !== 'prompt' && isTranscriptNote(notice.kind)
          ? 'note'
          : 'other';
      }
      return 'other';
    });
    const runAt = new Map(backgroundRuns(kinds).map((run) => [run.start, run.end]));
    let skipTo = -1;
    // Consecutive media fences read as one group of attachments, spaced as a native tool's are.
    let mediaRun: { at: number; attachments: TAttachment[] } | null = null;
    segments.forEach((segment, index) => {
      if (index <= skipTo) {
        return;
      }
      const runEnd = runAt.get(index);
      if (runEnd != null) {
        skipTo = runEnd;
        mediaRun = null;
        const items = segments
          .slice(index, runEnd + 1)
          .flatMap((s): BackgroundItem<BackgroundNoteProps>[] => {
            if (s.type === 'notice') {
              return [{ type: 'note', note: noticePayload(s.notice) }];
            }
            if (s.type === 'text' && s.text.trim() !== '') {
              return [{ type: 'reply', text: s.text.trim() }];
            }
            return [];
          });
        content.push(<BackgroundGroup key={`background-${index}`} items={items} />);
        return;
      }
      if (segment.type !== 'media') {
        mediaRun = null;
      }
      if (segment.type === 'text') {
        content.push(
          <div key={`text-${index}`}>{renderMarkdown(segment.text, index === lastText)}</div>,
        );
      } else if (segment.type === 'media') {
        const attachments = [...(mediaRun?.attachments ?? []), ...(attachmentsAt[index] ?? [])];
        const at = mediaRun?.at ?? content.length;
        mediaRun = { at, attachments };
        content[at] = (
          <div
            key={`media-${at}`}
            data-testid="letibot-tool-media"
            className="not-prose mt-2 max-w-full min-w-0"
          >
            <AttachmentGroup attachments={attachments} />
          </div>
        );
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
          <LetibotNotice
            key={`notice-${index}`}
            {...noticePayload(segment.notice)}
            placement="inline"
          />,
        );
        /* A turn that went on past its stream, with nothing after the notice: the rest is the
           session's, and can be read back. */
        if (
          !submitting &&
          letibot &&
          segment.notice.kind === LETIBOT_TURN_CONTINUES &&
          index === segments.length - 1
        ) {
          content.push(<LetibotReplyRecovery key={`recover-${index}`} />);
        }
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
        segment.type === 'files' ||
        segment.type === 'media',
    );
  if (!submitting && !hasBody) {
    content.unshift(<LetibotNoReply key="no-reply" />);
  }

  /* The message is a shrink-to-fit item of a flex column (items-start): unbounded, its min-content
     is a card line's unbroken text, which widens the whole column past the viewport. Bounded to the
     column, the line cuts to an ellipsis and stays on screen. */
  return (
    <div
      data-testid="letibot-message"
      className="max-w-full min-w-0"
      data-latest={isLatestMessage ? 'true' : undefined}
    >
      {content}
    </div>
  );
}
