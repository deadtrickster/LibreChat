import { useId } from 'react';
import { Switch, TooltipAnchor } from '@librechat/client';
import { useLocalize } from '~/hooks';

/** The app-wide auto-send preference, supplied by the host that renders the prompts panel. */
export interface AutoSend {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
}

/** Whether picking a prompt sends it straight away. */
export default function AutoSendPrompt({ pressed, onPressedChange }: AutoSend) {
  const localize = useLocalize();
  const id = useId();
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => handleCheckedChange(!autoSendPrompts)}
      aria-label={localize('com_nav_auto_send_prompts')}
      aria-pressed={autoSendPrompts}
      className={cn(
        'touch:h-10 relative h-9 w-full font-medium',
        autoSendPrompts && 'bg-surface-hover hover:bg-surface-hover',
      )}
    >
      {/* The button owns the state through `aria-pressed`; this is the mark, not a
          second control inside it. */}
      <CheckboxGlyph checked={autoSendPrompts} />
      {localize('com_nav_auto_send_prompts')}
    </Button>
  );
}
