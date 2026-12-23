/**
 * Card parts in the transcript: a native `ask_user_question` pause's synthetic part, a native
 * paused tool call, and the shared `ContentTypes.CARD` part. All render the one-line placement of
 * the card; clicking an open line asks the dock of the same conversation to show that card.
 */
import { useMemo } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import {
  Constants,
  approvalBody,
  cardFromAskUserQuestion,
  cardFromPendingAction,
  isCardContentPart,
} from 'librechat-data-provider';
import { pendingApprovalActionFamily, useMessageContext } from '@librechat/chat/react';
import type { Agents, CardContentPart, CardPayload } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { DECISION_LABEL } from './model';
import { CardView } from './CardView';
import { cardRequestAtom } from './state';

/** A native `ask_user_question` pause's line in the transcript. */
export function NativeAskCardLine({
  actionId,
  question,
  questions,
  answered = false,
}: {
  actionId: string;
  question: Agents.AskUserQuestionRequest;
  questions?: Agents.AskUserQuestionBatchItem[];
  answered?: boolean;
}) {
  const { conversationId } = useMessageContext();
  const requestCard = useSetAtom(cardRequestAtom);
  const card = useMemo(
    () => cardFromAskUserQuestion({ actionId, question, questions }),
    [actionId, question, questions],
  );
  const shown = answered
    ? { ...card, decision: { ...card.decision, status: 'answered' as const } }
    : card;
  const onOpen =
    !answered && conversationId != null
      ? () => {
          requestCard({
            conversationId,
            at: Date.now(),
            reqId: actionId,
            kind: shown.kind,
            title: shown.title,
            body: shown.body,
          });
        }
      : undefined;
  return <CardView placement="inline" card={shown} onOpen={onOpen} />;
}

/** A shared card part (the fence mapper's card, or any other producer of `ContentTypes.CARD`). */
export function CardPartLine({ part }: { part: CardContentPart }) {
  const { conversationId } = useMessageContext();
  const requestCard = useSetAtom(cardRequestAtom);
  if (!isCardContentPart(part)) {
    return null;
  }
  const card = part.card;
  const onOpen =
    card.decision.status === 'open' && conversationId != null
      ? () => {
          requestCard({
            conversationId,
            at: Date.now(),
            reqId: card.decision.id,
            kind: card.kind,
            title: card.title,
            body: card.body,
          });
        }
      : undefined;
  return <CardView placement="inline" card={card} onOpen={onOpen} />;
}

/**
 * A native paused tool call's line in the transcript: the same line a remote permission card
 * draws. While its run waits on it the line opens the pinned card, which holds every decision;
 * once decided it reads as history.
 */
export function ApprovalCardLine({
  approval,
  toolCallId,
  args,
}: {
  approval: NonNullable<Agents.ToolCall['approval']>;
  toolCallId: string;
  args: string | Record<string, unknown> | undefined;
}) {
  const localize = useLocalize();
  const { conversationId } = useMessageContext();
  const requestCard = useSetAtom(cardRequestAtom);
  const pending = useAtomValue(pendingApprovalActionFamily(conversationId ?? Constants.NEW_CONVO));
  const waiting = pending?.actionId === approval.actionId;
  const pendingCard = useMemo(
    () => (waiting ? cardFromPendingAction(pending) : null),
    [pending, waiting],
  );
  const decided = approval.decision;
  const card = useMemo<CardPayload>(() => {
    const call = pendingCard?.calls?.find((entry) => entry.id === toolCallId);
    const answered = decided != null;
    return {
      kind: call?.value != null ? 'value' : 'permission',
      variant: 'tool_approval',
      title: call?.title ?? (approval.description ?? '').trim(),
      body: call?.body ?? approvalBody(args ?? {}),
      because: '',
      target: call?.target ?? '',
      options: [],
      optionsNote: '',
      reply: false,
      freeText: false,
      masked: call?.value?.masked ?? false,
      decision: {
        id: approval.actionId,
        status: answered ? 'answered' : 'open',
        answer: answered ? localize(DECISION_LABEL[decided] ?? 'com_ui_approve') : '',
        ...(answered && approval.reason ? { note: approval.reason } : {}),
      },
    };
  }, [approval, args, decided, localize, pendingCard, toolCallId]);
  if (!Array.isArray(approval.allowed_decisions)) {
    return null;
  }
  const onOpen =
    waiting && decided == null && conversationId != null
      ? () => {
          requestCard({
            conversationId,
            at: Date.now(),
            reqId: approval.actionId,
            kind: pendingCard?.kind ?? card.kind,
            title: pendingCard?.title ?? card.title,
            body: pendingCard?.body ?? card.body,
          });
        }
      : undefined;
  return <CardView placement="inline" card={card} onOpen={onOpen} />;
}
