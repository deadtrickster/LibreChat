import { LETIBOT_ENDPOINT } from 'librechat-data-provider';
import { useGetConvoIdQuery } from '~/data-provider';
import { useChatContext } from '~/Providers';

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
export default function ConversationTitle({ conversationId }: { conversationId: string }) {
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
      className="text-text-primary min-w-0 flex-1 truncate pe-2 text-sm font-medium"
    >
      {title}
    </span>
  );
}
