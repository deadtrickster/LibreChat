import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { dataService } from 'librechat-data-provider';
import { useGetStartupConfig } from '~/data-provider';
import { presenceFor } from '~/lib/push';

/** The server forgets a report this old, so a tab that dies cannot silence a chat for long. */
const HEARTBEAT_MS = 45_000;

/**
 * Tells the server which conversation this tab is looking at: a visible, focused tab on that
 * conversation silences its push notifications, and a blurred tab or another chat does not.
 * A deployment without web push never hears from it.
 */
export default function usePushPresence(): void {
  const { conversationId } = useParams();
  const { data: startupConfig } = useGetStartupConfig();
  const id = conversationId && conversationId !== 'new' ? conversationId : null;
  const enabled = startupConfig?.webPush?.enabled === true;

  useEffect(() => {
    if (!id || !enabled) {
      return undefined;
    }
    const report = () => {
      const presence = presenceFor(id, {
        visible: document.visibilityState === 'visible',
        focused: document.hasFocus(),
      });
      dataService.sendPushPresence(presence).catch(() => undefined);
    };
    report();
    const heartbeat = window.setInterval(report, HEARTBEAT_MS);
    document.addEventListener('visibilitychange', report);
    window.addEventListener('focus', report);
    window.addEventListener('blur', report);
    return () => {
      window.clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', report);
      window.removeEventListener('focus', report);
      window.removeEventListener('blur', report);
      dataService.sendPushPresence({ conversationId: null, focused: false }).catch(() => undefined);
    };
  }, [id, enabled]);
}
