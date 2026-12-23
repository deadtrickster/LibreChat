/**
 * Card parts in the transcript: a native `ask_user_question` pause's synthetic part and the shared
 * `ContentTypes.CARD` part. Both render the one-line placement of the card; clicking an open line
 * asks the dock of the same conversation to show that card.
 */
import { useMemo } from 'react';
import { useSetAtom } from 'jotai';
import { cardFromAskUserQuestion, isCardContentPart } from 'librechat-data-provider';
import { useMessageContext } from '@librechat/chat/react';
import type { Agents, CardContentPart } from 'librechat-data-provider';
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
