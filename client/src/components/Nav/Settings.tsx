import { lazy, Suspense, useCallback, useEffect } from 'react';
import { atom, useAtom } from 'jotai';
import { readSettingsTab, writeSettingsTab } from './Settings/url';

export const settingsOpenAtom = atom(false);
const settingsTargetAtom = atom<SettingsTarget | null>(null);
export const openSettingsAtom = atom(null, (_get, set, target: SettingsTarget) => {
  set(settingsTargetAtom, target);
  set(settingsOpenAtom, true);
});

/** Keep settings lazy without tying its lifetime to a responsive account-menu trigger. */
const SettingsDialog = lazy(() => import('./Settings/Dialog'));

export default function Settings() {
  const [open, setOpen] = useAtom(settingsOpenAtom);
  const [target, setTarget] = useAtom(settingsTargetAtom);
  const [mounted, setMounted] = useState(open);
  /** The user reached for another control while Settings faded out. */
  const [movedOn, setMovedOn] = useState(false);
  const openRef = useRef(open);
  const prevOpenRef = useRef(open);
  const closingTriggerRef = useRef<HTMLButtonElement | null>(null);
  const focusFrameRef = useRef<number | null>(null);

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
