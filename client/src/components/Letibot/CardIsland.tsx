import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAtomValue } from 'jotai';
import type { LetibotOpenConversation } from 'librechat-data-provider';
import { letibotOpenCardsAtom } from './state';
import { setLetibotCardsHidden } from './storage';

/** The conversation the route shows, or null on any other page. */
export function conversationIdFromPath(pathname: string): string | null {
  const match = /\/c\/([^/?#]+)/.exec(pathname);
  return match ? match[1] : null;
}

/** A dismissal lasts until the card set changes: a new card makes a new signature. */
const signatureOf = (conversation: LetibotOpenConversation): string =>
  `${conversation.conversationId}:${conversation.req_ids.join(',')}`;

/**
 * A small pill when cards wait in a conversation other than the one on screen. Clicking opens
 * that conversation with its dock shown; dismissing holds until a new card arrives there.
 */
export default function LetibotCardIsland() {
  const { conversations } = useAtomValue(letibotOpenCardsAtom);
  const location = useLocation();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useState<string[]>([]);

  const current = conversationIdFromPath(location.pathname);
  const waiting = conversations.filter((conversation) => conversation.conversationId !== current);
  const target = waiting.find((conversation) => !dismissed.includes(signatureOf(conversation)));
  if (!target) {
    return null;
  }

  const plural = target.count === 1 ? 'card' : 'cards';
  const open = () => {
    setLetibotCardsHidden(target.conversationId, false);
    navigate(`/c/${target.conversationId}`);
  };

  return (
    <div
      data-testid="letibot-card-island"
      className="pointer-events-none fixed inset-x-0 top-4 z-50 flex justify-center px-4"
    >
      <div className="border-border-medium bg-surface-secondary text-text-primary pointer-events-auto flex items-center gap-1.5 rounded-full border py-1.5 ps-3 pe-1.5 text-sm shadow-md">
        <button
          type="button"
          data-testid="letibot-card-island-open"
          onClick={open}
          className="flex items-center gap-2"
        >
          <span
            className="bg-status-warning inline-block h-2 w-2 rounded-full"
            aria-hidden="true"
          />
          {`${target.count} ${plural} in ${target.title}`}
        </button>
        <button
          type="button"
          data-testid="letibot-card-island-dismiss"
          aria-label="Dismiss"
          onClick={() => setDismissed((previous) => [...previous, signatureOf(target)])}
          className="text-text-secondary hover:text-text-primary px-1"
        >
          ×
        </button>
      </div>
    </div>
  );
}
