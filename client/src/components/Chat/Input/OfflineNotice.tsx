import { WifiOff } from 'lucide-react';
import { useLocalize, useOnline } from '~/hooks';

/** Says the device is offline before a send fails, and that the draft waits in the composer. */
export default function OfflineNotice({ held = false }: { held?: boolean }) {
  const localize = useLocalize();
  const online = useOnline();
  if (online) {
    return null;
  }
  return (
    <div
      role="status"
      data-testid="offline-notice"
      className="border-status-warning-border bg-status-warning-subtle text-text-primary mx-auto mb-2 flex w-full items-start gap-2 rounded-xl border px-3 py-2 text-sm"
    >
      <WifiOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>{localize(held ? 'com_ui_offline_held' : 'com_ui_offline_notice')}</span>
    </div>
  );
}
