import { Bot } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import useAssistantChat from './useAssistantChat';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/** The pinned Assistant chat: always first in the sidebar, never in the chats list. */
export default function AssistantRow({
  toggleNav,
}: {
  toggleNav: (afterSlide?: () => void) => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { me } = useAssistantChat();
  if (!me?.profile) {
    return null;
  }
  const { conversationId, name } = me.profile;
  const active = pathname === `/c/${conversationId}`;
  const label = name === 'Assistant' ? localize('com_assistant_title') : name;
  return (
    <div className="px-2 pb-1">
      <button
        type="button"
        data-testid="assistant-row"
        aria-current={active ? 'page' : undefined}
        onClick={() => toggleNav(() => navigate(`/c/${conversationId}`))}
        className={cn(
          'focus-visible:ring-text-primary relative flex h-12 w-full items-center gap-2 rounded-lg px-2 text-start text-sm outline-hidden focus-visible:ring-2 focus-visible:ring-inset md:h-9',
          active
            ? 'bg-surface-nav-selected before:bg-text-primary before:absolute before:inset-s-0 before:top-1 before:bottom-1 before:w-0.5 before:rounded-full'
            : 'hover:bg-surface-nav-hover',
        )}
      >
        <Bot className="text-text-secondary h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="text-text-primary min-w-0 flex-1 truncate">{label}</span>
      </button>
    </div>
  );
}
