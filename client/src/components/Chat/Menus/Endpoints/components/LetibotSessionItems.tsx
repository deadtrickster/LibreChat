import { useSetAtom } from 'jotai';
import { VisuallyHidden } from '@ariakit/react';
import { CheckCircle2, Server } from 'lucide-react';
import { activePanelAtom } from '~/Providers/ActivePanelContext';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { CustomMenuItem as MenuItem } from '../CustomMenu';
import { useLocalize } from '~/hooks';

/** The rail panel that lists every session this head can reach. */
export const SESSIONS_PANEL = 'letibot-sessions';

/**
 * A letibot chat's session in the picker. Sessions are not models this list can offer, so the
 * picker names the one this chat talks to, ticked, and points to the panel that lists the others.
 */
export default function LetibotSessionItems({ session }: { session: string }) {
  const localize = useLocalize();
  const setPanel = useSetAtom(activePanelAtom);
  const { setSidebarOpen } = useSidebarToggle();
  return (
    <div role="group" aria-label={localize('com_ui_letibot_session')} className="pb-1">
      <div className="text-text-secondary px-3 py-1 text-xs font-medium">
        {localize('com_ui_letibot_session')}
      </div>
      <MenuItem
        aria-selected={true}
        data-testid="model-selector-letibot-current"
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Server className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 text-start break-words">{session}</span>
        </span>
        <CheckCircle2 className="text-text-primary size-4 shrink-0" aria-hidden="true" />
        <VisuallyHidden>{localize('com_a11y_selected')}</VisuallyHidden>
      </MenuItem>
      <MenuItem
        data-testid="model-selector-letibot-sessions"
        onClick={() => {
          setPanel(SESSIONS_PANEL);
          setSidebarOpen(true);
        }}
        className="text-text-secondary flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm"
      >
        <span className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 text-start">{localize('com_ui_letibot_sessions_open')}</span>
      </MenuItem>
      <div role="separator" className="border-border-light mx-2 my-1 border-t" />
    </div>
  );
}
