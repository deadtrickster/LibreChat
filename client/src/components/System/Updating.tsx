import { Spinner } from '@librechat/client';
import useOnline from '~/hooks/useOnline';
import { useLocalize } from '~/hooks';

/** Shown in place of an error page while the app reloads onto a newer deploy. Offline, the
 *  reload waits for the connection, so the line says that instead. */
export default function Updating() {
  const localize = useLocalize();
  const online = useOnline();

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-surface-primary text-text-secondary flex min-h-screen items-center justify-center gap-3 text-sm"
    >
      <Spinner />
      <span>
        {localize(online ? 'com_ui_updating_latest_version' : 'com_ui_offline_reload_waits')}
      </span>
    </div>
  );
}
