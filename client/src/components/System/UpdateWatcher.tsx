import { useEffect, useRef } from 'react';
import { NotificationSeverity, useToastContext } from '@librechat/client';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize } from '~/hooks';
import { isClientBehindServer } from '~/lib/pwa/clientBuild';
import { composerHasDraft } from '~/lib/pwa/composerDraft';
import { startUpdateController } from '~/lib/pwa/updateController';
import type { ContainerLike, UpdateController } from '~/lib/pwa/updateController';

/** How long a page that already reloaded for a mismatched build waits before trying again. */
const MISMATCH_RELOAD_GUARD_MS = 60_000;
const MISMATCH_RELOAD_GUARD_KEY = 'lc.update.reloadAt';
/** How often a deferred reload checks whether the composer has been emptied. */
const DRAFT_POLL_MS = 1000;

/** The reload onto a build the server named has a loop guard: if the page comes back on the same
 *  build (a proxy handing out a cached shell, say) it must not reload itself forever. */
function allowMismatchReload(): boolean {
  try {
    const last = Number(sessionStorage.getItem(MISMATCH_RELOAD_GUARD_KEY)) || 0;
    if (Date.now() - last < MISMATCH_RELOAD_GUARD_MS) {
      return false;
    }
    sessionStorage.setItem(MISMATCH_RELOAD_GUARD_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps the page on the deployed build: follows the service worker's takeover, asks for a newer
 * one on a timer and on focus, and reloads onto it — silently when the composer is empty, or
 * behind an "update ready" toast until the draft is sent. Renders nothing.
 */
export default function UpdateWatcher() {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: startupConfig } = useGetStartupConfig();
  const controllerRef = useRef<UpdateController | null>(null);
  const messageRef = useRef(localize('com_ui_update_ready_reload'));
  const showToastRef = useRef(showToast);
  messageRef.current = localize('com_ui_update_ready_reload');
  showToastRef.current = showToast;

  useEffect(() => {
    const container = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    if (!container) {
      return;
    }
    const controller = startUpdateController({
      container: container as unknown as ContainerLike,
      hasDraft: () => composerHasDraft(),
      onUpdateReady: () =>
        showToastRef.current({
          message: messageRef.current,
          severity: NotificationSeverity.INFO,
          showIcon: false,
          duration: 0,
        }),
      reload: () => window.location.reload(),
    });
    controllerRef.current = controller;
    const poll = setInterval(controller.flushPending, DRAFT_POLL_MS);
    return () => {
      clearInterval(poll);
      controller.stop();
      controllerRef.current = null;
    };
  }, []);

  const buildInfo = startupConfig?.buildInfo;
  const serverCommit = buildInfo?.commit;
  useEffect(() => {
    if (!serverCommit || !isClientBehindServer(buildInfo)) {
      return;
    }
    if (!allowMismatchReload()) {
      return;
    }
    if (controllerRef.current) {
      controllerRef.current.requestUpdate();
    } else if (!composerHasDraft()) {
      window.location.reload();
    }
  }, [buildInfo, serverCommit]);

  return null;
}
