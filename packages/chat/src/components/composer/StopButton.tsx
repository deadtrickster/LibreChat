import { memo, useState } from 'react';
import { IconButton, Spinner, useLocalize, TooltipAnchor } from '@librechat/client';
import type { NamedExoticComponent } from 'react';

type StopButtonProps = {
  /** Aborts the run. A host that must stop a remote session first returns a promise: the button
   *  keeps its slot, spinning, until it settles, and a second click asks nothing again. */
  stop: (e: React.MouseEvent<HTMLButtonElement>) => void | Promise<void>;
  setShowStopButton: (value: boolean) => void;
  /** False while the abort would be a no-op (the generation epoch is not
   *  installed yet). Hiding the button then would strand the user with a run
   *  they cannot stop, so stay visible and disabled instead. */
  canStop?: boolean;
  /** Kept mounted but out of the layout (and so out of the accessibility tree)
   *  while the during-run send button owns the slot. The stop shortcut looks
   *  for this control inside the focused form, so dropping it while the user
   *  types a steer is what made the shortcut reach into another pane or do
   *  nothing at all, which is exactly when a hard stop is wanted. */
  hidden?: boolean;
};

const isPending = (result: void | Promise<void>): result is Promise<void> =>
  typeof (result as Promise<void> | undefined)?.then === 'function';

const StopButton: NamedExoticComponent<StopButtonProps> = memo(function StopButton({
  stop,
  setShowStopButton,
  canStop = true,
  hidden = false,
}: StopButtonProps) {
  const localize = useLocalize();
  const [stopping, setStopping] = useState(false);
  const label = localize(stopping ? 'com_ui_stopping' : 'com_nav_stop_generating');

  const onClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    if (!canStop || stopping) {
      return;
    }
    const result = stop(e);
    if (!isPending(result)) {
      setShowStopButton(false);
      return;
    }
    setStopping(true);
    const settled = () => {
      setStopping(false);
      setShowStopButton(false);
    };
    result.then(settled, settled);
  };

  return (
    <TooltipAnchor
      description={label}
      render={
        <IconButton
          type="button"
          label={label}
          variant="submit"
          size="theme"
          shape="composer"
          data-testid="stop-generation-button"
          data-stopping={stopping ? 'true' : undefined}
          hidden={hidden}
          disabled={!canStop}
          aria-busy={stopping || undefined}
          aria-label={label}
          onClick={onClick}
        >
          {stopping ? (
            <Spinner className="size-6" />
          ) : (
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="size-6"
            >
              <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"></rect>
            </svg>
          )}
        </IconButton>
      }
    ></TooltipAnchor>
  );
});

export default StopButton;
