import { lazy, Suspense, useCallback, useEffect } from 'react';
import { atom, useAtom } from 'jotai';
import { readSettingsTab, writeSettingsTab } from './Settings/url';

export const settingsOpenAtom = atom(false);

/** Keep settings lazy without tying its lifetime to a responsive account-menu trigger. */
const SettingsDialog = lazy(() => import('./Settings/Dialog'));

export default function Settings() {
  const [open, setOpen] = useAtom(settingsOpenAtom);

  useEffect(() => {
    if (readSettingsTab() != null) {
      setOpen(true);
    }
  }, [setOpen]);

  useEffect(() => () => setOpen(false), [setOpen]);

  const onOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      if (!next) {
        writeSettingsTab(null);
      }
    },
    [setOpen],
  );

  return open ? (
    <Suspense fallback={null}>
      <SettingsDialog open={open} onOpenChange={onOpenChange} />
    </Suspense>
  ) : null;
}
