import { useCallback } from 'react';
import { SquarePen } from 'lucide-react';
import type { MouseEvent } from 'react';
import useNewChat from '~/hooks/Conversations/useNewChat';
import { useLocalize } from '~/hooks';

/** New chat as the chats list's first row, named in words: the rail's pencil alone is missed. */
export default function NewChatRow({
  toggleNav,
}: {
  toggleNav: (afterSlide?: () => void) => void;
}) {
  const localize = useLocalize();
  const { startNewChat } = useNewChat();
  const onClick = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      toggleNav(() => startNewChat());
    },
    [toggleNav, startNewChat],
  );
  return (
    <div className="px-2 pt-1 pb-1">
      <a
        href="/c/new"
        data-testid="sidebar-new-chat-row"
        onClick={onClick}
        className="hover:bg-surface-nav-hover focus-visible:ring-text-primary relative flex h-12 w-full items-center gap-2 rounded-lg px-2 text-start text-sm outline-hidden focus-visible:ring-2 focus-visible:ring-inset md:h-9"
      >
        <SquarePen className="text-text-secondary h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="text-text-primary min-w-0 flex-1 truncate">
          {localize('com_ui_new_chat')}
        </span>
      </a>
    </div>
  );
}
