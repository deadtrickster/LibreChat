/**
 * The pinned card dock for whichever chat is on screen: a letibot session's open cards from its
 * head, or a native run's pending ask/approval card. Both render the one `CardDock`, and both
 * answer through the one answer function.
 */
import { useAtomValue } from 'jotai';
import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import { letibotOpenCardsAtom } from '~/components/Letibot/state';
import { useLetibotCards } from '~/components/Letibot/useLetibotCards';
import CardDock from '~/components/Chat/Messages/Content/Card/CardDock';
import { useNativeCards } from '~/components/Chat/Messages/Content/Card/useNativeCards';
import { useAnswerDecision } from '~/components/Chat/Messages/Content/Card/useAnswerDecision';

export type CardDockHostProps = {
  conversationId?: string | null;
  endpoint?: string | null;
  model?: string | null;
  /** The conversation's turn is in flight; a card raised during it is listed once it ends. */
  generationActive?: boolean;
  /** The answer unblocked a letibot turn that is still running: stream the rest of it. */
  onFollow?: () => void;
};

export default function CardDockHost({
  conversationId,
  endpoint,
  model,
  generationActive = false,
  onFollow,
}: CardDockHostProps) {
  const isLetibot = endpoint === LETIBOT_ENDPOINT;
  const letibotActive = isLetibot && !!conversationId && !!model;
  const openCards = useAtomValue(letibotOpenCardsAtom);
  /* Cards waiting in another conversation raise the island under the header, over a tall dock's
   * top on a phone: its height is taken out of the dock's while it shows. */
  const islandShown = openCards.conversations.some(
    (entry) => entry.conversationId !== conversationId,
  );
  const remote = useLetibotCards({
    endpoint,
    model,
    active: letibotActive,
    generationActive,
  });
  const native = useNativeCards(conversationId, !!conversationId && !isLetibot);
  const answer = useAnswerDecision({ endpoint, model, conversationId, generationActive });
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
      onAnswer={answer}
      onFollow={onFollow}
      islandShown={islandShown}
    />
  );
}
