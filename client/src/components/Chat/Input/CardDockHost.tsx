/**
 * The pinned card dock for whichever chat is on screen: a letibot session's open cards from its
 * head, or a native run's pending ask/approval card. Both render the one `CardDock`, and both
 * answer through the one answer function.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { pendingApprovalActionFamily } from '@librechat/chat/react';
import { Constants, LETIBOT_ENDPOINT, QueryKeys, dataService } from 'librechat-data-provider';
import { fetchStreamStatus } from '~/data-provider/SSE/queries';
import {
  letibotDockModelAtom,
  letibotIslandDismissedAtom,
  letibotOpenCardsAtom,
  letibotPromptSentAtom,
} from '~/components/Letibot/state';
import type { LetibotPromptSent } from '~/components/Letibot/state';
import { islandTargetOf } from '~/components/Letibot/CardIsland';
import { useLetibotCards } from '~/components/Letibot/useLetibotCards';
import CardDock from '~/components/Chat/Messages/Content/Card/CardDock';
import { useNativeCards } from '~/components/Chat/Messages/Content/Card/useNativeCards';
import { useAnswerDecision } from '~/components/Chat/Messages/Content/Card/useAnswerDecision';

/** How long after its turn ends a card still answers the prompt that started it. */
const REPLY_GRACE_MS = 30_000;
/** A send from a chat not yet saved counts for the conversation it becomes, this soon. */
const NEW_CHAT_SEND_MS = 120_000;

/** Whether a card arriving now answers the person's last send in this conversation. */
export function answersPrompt(
  sent: LetibotPromptSent | null,
  conversationId: string | null | undefined,
  generationActive: boolean,
  turnEndedAt: number | null,
  now: number,
): boolean {
  if (sent == null || !conversationId) {
    return false;
  }
  const unsaved = sent.conversationId == null || sent.conversationId === Constants.NEW_CONVO;
  if (unsaved ? now - sent.at > NEW_CHAT_SEND_MS : sent.conversationId !== conversationId) {
    return false;
  }
  return generationActive || now - Math.max(sent.at, turnEndedAt ?? 0) < REPLY_GRACE_MS;
}

export type CardDockHostProps = {
  conversationId?: string | null;
  endpoint?: string | null;
  model?: string | null;
  /** The conversation's agent: an approval it remembered can be forgotten again. */
  agentId?: string | null;
  /** The conversation's turn is in flight; a card raised during it is listed once it ends. */
  generationActive?: boolean;
  /** The answer unblocked a letibot turn that is still running: stream the rest of it. */
  onFollow?: () => void;
};

export default function CardDockHost({
  conversationId,
  endpoint,
  model,
  agentId,
  generationActive = false,
  onFollow,
}: CardDockHostProps) {
  const queryClient = useQueryClient();
  const setPending = useSetAtom(pendingApprovalActionFamily(conversationId ?? Constants.NEW_CONVO));
  const isLetibot = endpoint === LETIBOT_ENDPOINT;
  const letibotActive = isLetibot && !!conversationId && !!model;
  const openCards = useAtomValue(letibotOpenCardsAtom);
  const islandDismissed = useAtomValue(letibotIslandDismissedAtom);
  const setDockModel = useSetAtom(letibotDockModelAtom);
  const [sent, setSent] = useAtom(letibotPromptSentAtom);
  const [turnEndedAt, setTurnEndedAt] = useState<number | null>(null);
  const wasGenerating = useRef(generationActive);
  useEffect(() => {
    if (wasGenerating.current && !generationActive) {
      setTurnEndedAt(Date.now());
    }
    wasGenerating.current = generationActive;
  }, [generationActive]);
  const openedOnArrival = useCallback(() => setSent(null), [setSent]);
  /* The island stays off a dock that already lists the cards it would name. */
  useEffect(() => {
    setDockModel(letibotActive ? (model ?? null) : null);
    return () => setDockModel(null);
  }, [letibotActive, model, setDockModel]);
  /* The island sits under the header, over a tall dock's top on a phone: its height comes out of
   * the dock's on the same render that draws or removes it. */
  const islandShown =
    islandTargetOf(
      openCards.conversations,
      conversationId,
      islandDismissed,
      letibotActive ? model : null,
    ) != null;
  const remote = useLetibotCards({
    endpoint,
    model,
    active: letibotActive,
    generationActive,
  });
  const native = useNativeCards(conversationId, !!conversationId && !isLetibot);
  const answer = useAnswerDecision({ endpoint, model, conversationId, generationActive });
  /* An expired native card is re-read from the run's status: the pause it names, or none. */
  const reloadNative = useCallback(async () => {
    if (!conversationId) {
      return;
    }
    const status = await fetchStreamStatus(conversationId);
    setPending(status.pendingAction ?? status.resumeState?.pendingAction ?? null);
    await queryClient.invalidateQueries([QueryKeys.messages, conversationId]);
  }, [conversationId, queryClient, setPending]);
  const undoRemembered = useCallback(
    async (tools: string[]) => {
      if (!agentId) {
        return;
      }
      for (const toolName of tools) {
        await dataService.resetToolApprovalGrants({ agentId, toolName });
      }
    },
    [agentId],
  );
  if (!conversationId) {
    return null;
  }
  const cards = isLetibot ? remote.cards : native;
  return (
    <CardDock
      conversationId={conversationId}
      active={isLetibot ? letibotActive : true}
      cards={cards}
      loading={isLetibot ? remote.loading : false}
      freshAt={isLetibot ? remote.freshAt : undefined}
      onRefresh={isLetibot ? remote.refresh : undefined}
      onReload={isLetibot ? remote.refresh : reloadNative}
      onUndoRemembered={!isLetibot && agentId ? undoRemembered : undefined}
      onAnswer={answer}
      onFollow={onFollow}
      islandShown={islandShown}
      opensOnArrival={answersPrompt(
        sent,
        conversationId,
        generationActive,
        turnEndedAt,
        Date.now(),
      )}
      onOpenedOnArrival={openedOnArrival}
    />
  );
}
