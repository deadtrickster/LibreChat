import { memo } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, Undo2, X } from 'lucide-react';
import { disabledInkClasses } from '@librechat/client';
import { useLocalize } from '~/hooks';
import cn from '~/utils/cn';

const button =
  'inline-flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-subtle sm:min-h-8 sm:min-w-0';

interface VersionStripProps {
  /** The version on screen. */
  shown: number;
  /** The newest version. */
  current: number;
  onStep: (version: number) => void;
  onRestore?: () => void;
  /** Labels of what the newest version changed outside the selection. */
  also?: string[];
  onUndo?: () => void;
  onDismiss?: () => void;
  busy?: boolean;
}

/**
 * The versions of one piece of content (`‹ v2 ›`), Restore for an older one, and the
 * `also changed: X` note with Undo when the newest edit reached past the selection.
 */
function VersionStrip({
  shown,
  current,
  onStep,
  onRestore,
  also,
  onUndo,
  onDismiss,
  busy = false,
}: VersionStripProps) {
  const localize = useLocalize();
  const showAlso = shown === current && also != null && also.length > 0;
  return (
    <div
      className="border-border-light bg-surface-secondary flex flex-wrap items-center gap-x-1 border-b px-2 py-0.5 text-xs"
      data-testid="version-strip"
      data-version={shown}
      data-current={current}
    >
      <span className="inline-flex items-center">
        <button
          type="button"
          className={cn(button, disabledInkClasses)}
          onClick={() => onStep(shown - 1)}
          disabled={shown <= 1 || busy}
          aria-label={localize('com_ui_proposal_older')}
          data-testid="version-older"
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
        </button>
        <span
          className="text-text-secondary min-w-8 text-center tabular-nums"
          aria-live="polite"
          data-testid="version-label"
        >
          {localize('com_ui_proposal_version', { 0: shown })}
        </span>
        <button
          type="button"
          className={cn(button, disabledInkClasses)}
          onClick={() => onStep(shown + 1)}
          disabled={shown >= current || busy}
          aria-label={localize('com_ui_proposal_newer')}
          data-testid="version-newer"
        >
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </button>
      </span>
      {shown < current && onRestore && (
        <button
          type="button"
          className={cn(button, disabledInkClasses)}
          onClick={onRestore}
          disabled={busy}
          data-testid="version-restore"
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          {localize('com_ui_proposal_restore')}
        </button>
      )}
      {showAlso && (
        <span
          className="text-text-warning ms-auto inline-flex max-w-full min-w-0 items-center gap-1"
          role="status"
          data-testid="also-changed"
        >
          <span className="min-w-0 truncate">
            {localize('com_ui_also_changed', { 0: also.join(', ') })}
          </span>
          {onUndo && (
            <button
              type="button"
              className={cn(button, disabledInkClasses, 'text-text-primary')}
              onClick={onUndo}
              disabled={busy}
              data-testid="also-changed-undo"
            >
              <Undo2 className="size-3.5" aria-hidden="true" />
              {localize('com_ui_also_changed_undo')}
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              className={button}
              onClick={onDismiss}
              aria-label={localize('com_ui_also_changed_dismiss')}
              data-testid="also-changed-dismiss"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </span>
      )}
    </div>
  );
}

export default memo(VersionStrip);
