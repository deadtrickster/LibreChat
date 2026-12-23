import { useGetConvoIdQuery } from '~/data-provider';
import { useChatContext } from '~/Providers';

/**
 * The open chat's title in the header. The point query re-renders on rename, while the
 * chat context carries the title for a conversation the cache has not loaded yet.
 */
export default function ConversationTitle({ conversationId }: { conversationId: string }) {
  const { conversation } = useChatContext();
  const { data: cached } = useGetConvoIdQuery(conversationId, { enabled: false });
  const contextTitle =
    conversation?.conversationId === conversationId ? conversation.title : undefined;
  const cachedTitle = cached?.conversationId === conversationId ? cached.title : undefined;
  const title = (cachedTitle || contextTitle || '').trim();

  if (!title) {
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
