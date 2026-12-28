import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import { useGetConvoIdQuery } from '~/data-provider';
import { useChatContext } from '~/Providers';
import { cn } from '~/utils';

/** The title a conversation is stored with until one is given. */
const UNTITLED = 'New Chat';

/**
 * A letibot chat is named after its session until someone renames it, and the header's picker
 * already says that handle: a title that is only the handle, or the handle without its box, is not
 * said twice.
 */
export function titleRepeatsSession(
  title: string,
  endpoint?: string | null,
  model?: string | null,
): boolean {
  if (endpoint !== LETIBOT_ENDPOINT || typeof model !== 'string') {
    return false;
  }
  const handle = model.trim();
  if (handle === '') {
    return false;
  }
  const said = title.trim();
  return said === handle || said === handle.split('@')[0];
}

/**
 * The open chat's title in the header. The point query re-renders on rename, while the
 * chat context carries the title for a conversation the cache has not loaded yet.
 */
export default function ConversationTitle({
  conversationId,
  twoLines = false,
  yields = false,
  className,
}: {
  conversationId: string;
  /** A phone's bar has room for two short lines, not one long one. */
  twoLines?: boolean;
  /** Replaces the default share of the row: a letibot session gives the spare width to its chips. */
  className?: string;
  /** Gives way first, down to nothing: a narrow letibot header keeps the session's figures. */
  yields?: boolean;
}) {
  const { conversation } = useChatContext();
  const { data: cached } = useGetConvoIdQuery(conversationId, { enabled: false });
  const open = conversation?.conversationId === conversationId ? conversation : undefined;
  const point = cached?.conversationId === conversationId ? cached : undefined;
  const title = (point?.title || open?.title || '').trim();

  /* The stored default is no title yet: drawing it would make the header change when a refetch
     brings the record back. */
  if (!title || title === UNTITLED) {
    return null;
  }

  // The name is said once: the session picker beside this slot carries it.
  const endpoint = point?.endpoint ?? open?.endpoint;
  const model = point?.model ?? open?.model;
  if (titleRepeatsSession(title, endpoint, model)) {
    return null;
  }

  return (
    /* The one item that gives way: the picks around it keep their floors, so the leftover width is
       the title's and it cuts with an ellipsis where that runs out. */
    <span
      data-testid="header-conversation-title"
      title={title}
      className={cn(
        'letibot-ident text-text-primary min-w-0 pe-2 text-sm font-medium',
        className ?? 'flex-1',
        yields && 'min-w-0 flex-[0_1000_auto] truncate',
        !yields && twoLines && 'line-clamp-2 min-w-[4.5rem] leading-tight break-words',
        !yields && !twoLines && 'min-w-[7.5rem] truncate',
      )}
    >
      {title}
    </span>
  );
}
