import { Volume2, VolumeX } from 'lucide-react';
import { usePersonaAutoReadSetting } from '~/hooks/Audio/usePersonaAutoRead';
import { useLocalize } from '~/hooks';

/** Turns persona read-aloud on or off for one conversation, over the user setting. */
export default function PersonaReadAloudToggle({ conversationId }: { conversationId: string }) {
  const localize = useLocalize();
  const { enabled, setForConversation } = usePersonaAutoReadSetting(conversationId);
  const Icon = enabled ? Volume2 : VolumeX;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      data-testid="persona-read-aloud-toggle"
      className="text-text-primary hover:bg-surface-hover flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-sm"
      onClick={() => setForConversation(!enabled)}
    >
      <Icon className="size-4" aria-hidden="true" />
      {localize('com_ui_persona_read_aloud_here')}
    </button>
  );
}
