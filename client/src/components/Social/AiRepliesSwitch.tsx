import { Bot } from 'lucide-react';
import useAiReplies from '~/hooks/Collab/useAiReplies';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

/**
 * The shared chat's "AI replies" switch: shows whether the AI answers every message or only
 * when mentioned, and changes it for everyone in the chat.
 */
export default function AiRepliesSwitch() {
  const localize = useLocalize();
  const aiReplies = useAiReplies();
  if (!aiReplies.visible) {
    return null;
  }
  const mentions = aiReplies.replies === 'mentions';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={mentions}
      data-testid="ai-replies-switch"
      disabled={aiReplies.pending}
      onClick={aiReplies.toggle}
      className={cn(
        'border-border-light hover:bg-surface-hover flex w-full items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-sm',
      )}
    >
      <Bot className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
      <span className="text-text-primary font-medium">{localize('com_ui_ai_replies')}</span>
      <span className="text-text-secondary ms-auto text-xs">
        {localize(mentions ? 'com_ui_ai_replies_mentions' : 'com_ui_ai_replies_always')}
      </span>
    </button>
  );
}
