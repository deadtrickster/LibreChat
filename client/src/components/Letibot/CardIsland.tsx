import { useLocation, useNavigate } from 'react-router-dom';
import { useAtom, useAtomValue } from 'jotai';
import type { LetibotOpenConversation } from 'librechat-data-provider';
import { letibotIslandDismissedAtom, letibotOpenCardsAtom } from './state';
import { setLetibotCardsHidden } from './storage';

/** The conversation the route shows, or null on any other page. */
export function conversationIdFromPath(pathname: string): string | null {
  const match = /\/c\/([^/?#]+)/.exec(pathname);
  return match ? match[1] : null;
}

/** A dismissal lasts until the card set changes: a new card makes a new signature. */
const signatureOf = (conversation: LetibotOpenConversation): string =>
  `${conversation.conversationId}:${conversation.req_ids.join(',')}`;

/** The conversation the island points at while `current` is on screen, or undefined: no island. */
export function islandTargetOf(
  conversations: LetibotOpenConversation[],
  current: string | null | undefined,
  dismissed: string[],
): LetibotOpenConversation | undefined {
  return conversations.find(
    (conversation) =>
      conversation.conversationId !== current && !dismissed.includes(signatureOf(conversation)),
  );
}

/**
 * A small pill when cards wait in a conversation other than the one on screen. Clicking opens
 * that conversation with its dock shown; dismissing holds until a new card arrives there.
 */
export default function LetibotCardIsland() {
  const { conversations } = useAtomValue(letibotOpenCardsAtom);
  const location = useLocation();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useAtom(letibotIslandDismissedAtom);

  const target = islandTargetOf(
    conversations,
    conversationIdFromPath(location.pathname),
    dismissed,
  );
  if (!target) {
    return null;
  }

  const plural = target.count === 1 ? 'card' : 'cards';
  const open = () => {
    setLetibotCardsHidden(target.conversationId, false);
    navigate(`/c/${target.conversationId}`);
  };

  return (
    /* Beneath the chat header at every width and under it in the stack: the header (h-[3.25rem],
       z-20) opens its menus below its box and they stay on top; the transcript and the composer
       column (z-10) stay under the island. From md the pill is centred, as wide as its text. */
    <div
      data-testid="card-island"
      data-conversation-id={target.conversationId}
      className="pointer-events-none fixed inset-x-0 top-[3.5rem] z-[15] flex px-3 md:justify-center md:px-4"
    >
      <div className="border-border-medium bg-surface-secondary text-text-primary pointer-events-auto flex w-full min-w-0 items-center gap-1.5 rounded-full border py-1.5 ps-3 pe-1.5 text-sm shadow-md md:w-auto">
        <button
          type="button"
          data-testid="card-island-open"
          onClick={open}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-start md:min-h-0 md:flex-initial"
        >
          <span
            className="bg-status-warning inline-block h-2 w-2 shrink-0 rounded-full"
            aria-hidden="true"
          />
          <span className="min-w-0 truncate">{`${target.count} ${plural} in ${target.title}`}</span>
        </button>
        <button
          type="button"
          data-testid="card-island-dismiss"
          aria-label="Dismiss"
          onClick={() => setDismissed((previous) => [...previous, signatureOf(target)])}
          className="text-text-secondary hover:text-text-primary inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center md:min-h-0 md:min-w-0 md:px-1"
        >
          ×
        </button>
      </div>
    </div>
  );
}
