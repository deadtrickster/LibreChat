import { memo, useMemo } from 'react';
import { Hand, Plus, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys, chipText } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { groupEntries } from './describe';
import { useSelection } from './store';
import useDocsVersion from './useDocsVersion';
import cn from '~/utils/cn';

/**
 * The bar above the composer: one chip per selected piece of content, `+` to add it to the next
 * message and `×` to clear it. A piece whose elements went stale is struck out.
 */
function SelectionBar({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const selection = useSelection(conversationId);
  const queryClient = useQueryClient();
  const docs = useDocsVersion();
  const groups = useMemo(
    () =>
      groupEntries(
        selection.entries,
        queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId]),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection.entries, conversationId, docs],
  );
  if (groups.length === 0) {
    return null;
  }
  const pictures = groups.some((group) =>
    group.entries.some((entry) => entry.ref.type === 'image'),
  );
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 px-2 pb-1.5"
      data-testid="selection-bar"
      role="group"
      aria-label={localize('com_ui_selection')}
    >
      {groups.map((group) => {
        const live = group.kinds.length > 0;
        /* One region reads by its share of the picture: `region 8% - street`. */
        const region =
          live && group.entries.length === 1 && group.entries[0].kind === 'region'
            ? group.entries[0]
            : null;
        let text = localize('com_ui_selection_changed', { 0: group.name });
        if (region) {
          text = `${region.label} - ${group.name}`;
        } else if (live) {
          text = group.label ? `${group.label} - ${group.name}` : chipText(group.kinds, group.name);
        }
        const edited = live && group.entries.some((entry) => entry.edited && !entry.stale);
        return (
          <div
            key={group.key}
            data-testid="selection-chip"
            data-stale={group.stale ? 'true' : undefined}
            className={cn(
              'border-border-medium bg-surface-secondary text-text-primary flex max-w-full min-w-0 items-center gap-0.5 rounded-full border ps-3 text-xs',
              selection.attached && live && 'border-link',
            )}
          >
            <span
              className={cn('min-w-0 truncate py-1', !live && 'text-text-secondary line-through')}
              title={text}
            >
              {text}
            </span>
            {edited && (
              <span
                className="text-text-secondary shrink-0 ps-1"
                data-testid="selection-chip-edited"
              >
                {localize('com_ui_selection_edited')}
            {live && selection.textOnly && (
              <span
                className="text-text-secondary shrink-0 py-1 ps-1 whitespace-nowrap"
                data-testid="selection-chip-text-only"
              >
                {localize('com_ui_selection_text_only')}
              </span>
            )}
            {live && (
              <button
                type="button"
                className="hover:bg-surface-hover flex size-10 shrink-0 items-center justify-center rounded-full"
                aria-label={localize('com_ui_selection_add_to_prompt')}
                aria-pressed={selection.attached}
                data-testid="selection-chip-add"
                onClick={() => {
                  selection.setAttached(true);
                  document
                    .querySelector<HTMLTextAreaElement>('[data-testid="text-input"]')
                    ?.focus();
                }}
              >
                <Plus className="size-4" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="hover:bg-surface-hover flex size-10 shrink-0 items-center justify-center rounded-full"
              aria-label={localize('com_ui_selection_clear_named', { 0: group.name })}
              data-testid="selection-chip-clear"
              onClick={() => selection.clearGroup(group.key)}
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {pictures && (
        <button
          type="button"
          aria-pressed={selection.askEdits}
          title={localize('com_ui_selection_ask_edits_hint')}
          data-testid="selection-ask-edits"
          className={cn(
            'border-border-medium text-text-secondary hover:bg-surface-hover flex min-h-10 items-center gap-1 rounded-full border px-3 text-xs',
            selection.askEdits && 'border-link text-text-primary bg-surface-active',
          )}
          onClick={() => selection.setAskEdits(!selection.askEdits)}
        >
          <Hand className="size-3.5" aria-hidden="true" />
          {localize('com_ui_selection_ask_edits')}
        </button>
      )}
    </div>
  );
}

export default memo(SelectionBar);
