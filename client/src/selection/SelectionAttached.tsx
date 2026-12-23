import { memo } from 'react';
import { Crosshair, X } from 'lucide-react';
import { countKinds } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { useSelection } from './store';

/** The chip inside the composer: the selection is attached and goes with the next message. */
function SelectionAttached({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const selection = useSelection(conversationId);
  if (!selection.attached) {
    return null;
  }
  const text = localize('com_ui_selection_attached', {
    0: countKinds(selection.live.map((entry) => entry.kind)),
  });
  return (
    <div className="flex px-3 pt-2" data-testid="selection-attached">
      <div className="border-link bg-status-info-subtle text-text-primary flex max-w-full min-w-0 items-center gap-1 rounded-lg border ps-2 text-xs">
        <Crosshair className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate py-1" title={text}>
          {text}
        </span>
        <button
          type="button"
          className="hover:bg-surface-hover flex size-10 shrink-0 items-center justify-center rounded-lg"
          aria-label={localize('com_ui_selection_detach')}
          data-testid="selection-attached-remove"
          onClick={() => selection.setAttached(false)}
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

export default memo(SelectionAttached);
