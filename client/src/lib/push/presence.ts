import type { TPushPresence } from 'librechat-data-provider';

/**
 * What this tab reports to the server so a notification for the chat on screen stays quiet: only
 * a visible, focused tab on that exact conversation counts as "looking at it".
 */
export function presenceFor(
  conversationId: string | null | undefined,
  { visible, focused }: { visible: boolean; focused: boolean },
): TPushPresence {
  if (conversationId && conversationId !== 'new' && visible && focused) {
    return { conversationId, focused: true };
  }
  return { conversationId: null, focused: false };
}
