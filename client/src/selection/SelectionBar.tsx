import { memo, useMemo, useState } from 'react';
import { Hand, Plus, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  QueryKeys,
  chipText,
  contentKey,
  countKinds,
  parseElementPath,
} from 'librechat-data-provider';
import type { ElementRef, SelectionEntry, TMessage } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { groupEntries } from './describe';
import type { EntryGroup } from './describe';
import { getDoc, getSelectable } from './registry';
import { useSelection } from './store';
import useDocsVersion from './useDocsVersion';
import cn from '~/utils/cn';

/** A split or replaced element's parts, named from the loaded doc when its type is registered. */
function entryOf(ref: ElementRef, messages: TMessage[] | undefined): SelectionEntry {
  const doc = getDoc(ref.type, ref.container, messages, parseElementPath(ref.path)?.local);
  const type = getSelectable(ref.type);
  const described = doc && type ? type.describe(doc, ref, 'ids') : null;
  return {
    ref,
    kind: described?.kind ?? 'node',
    ...(described?.noun ? { noun: described.noun } : {}),
    label: described?.label ?? ref.path,
  };
}

const chipButton =
  'hover:bg-surface-hover rounded px-1 py-1 text-xs text-text-secondary transition-colors';

/** The parts of a split, opened from the chip: each one can be kept in place of the old element. */
function SplitParts({
  entries,
  onPick,
}: {
  entries: SelectionEntry[];
  onPick: (part: SelectionEntry) => void;
}) {
  return (
    <span
      className="border-border-light bg-surface-primary absolute start-0 top-full z-10 mt-1 flex max-w-72 min-w-40 flex-col rounded-md border p-1 shadow-lg"
      data-testid="selection-fate-parts"
    >
      {entries.map((entry) => (
        <button
          key={entry.ref.path}
          type="button"
          className="hover:bg-surface-hover min-h-10 truncate rounded px-2 text-start text-xs"
          data-testid="selection-part"
          title={entry.label}
          onClick={() => onPick(entry)}
        >
          {entry.label}
        </button>
      ))}
    </span>
  );
}

/**
 * The bar above the composer: one chip per selected piece of content, `+` to add it to the next
 * message and `×` to clear it. A piece whose elements went stale is struck out; a CAD edit's
 * split, replaced and moved fates show on the chip, with one tap to keep a part.
 */
function SelectionBar({ conversationId }: { conversationId?: string | null }) {
  const localize = useLocalize();
  const selection = useSelection(conversationId);
  const queryClient = useQueryClient();
  const docs = useDocsVersion();
  const messages = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, conversationId]);
  const [openSplit, setOpenSplit] = useState<string | null>(null);
  const groups = useMemo(
    () => groupEntries(selection.entries, messages),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection.entries, conversationId, docs],
  );
  if (groups.length === 0) {
    return null;
  }

  const pictures = groups.some((group) =>
    group.entries.some((entry) => entry.ref.type === 'image'),
  );

  /** The entries a split or replaced element turned into, as the new version names them. */
  const partsOf = (group: EntryGroup): SelectionEntry[] => {
    const seen = new Set<string>();
    const parts: SelectionEntry[] = [];
    for (const entry of group.entries) {
      if (entry.fate?.fate !== 'split' && entry.fate?.fate !== 'replaced') {
        continue;
      }
      for (const ref of entry.fate.parts ?? []) {
        if (seen.has(ref.path)) {
          continue;
        }
        seen.add(ref.path);
        parts.push(entryOf(ref, messages));
      }
    }
    return parts;
  };

  /** Keep one part of a split, or several: the old entry leaves, the part stays (toggle). */
  const pickPart = (group: EntryGroup, part: SelectionEntry) => {
    const current = selection.current();
    const others = current.filter((entry) => contentKey(entry.ref) !== group.key);
    const inside = current.filter((entry) => contentKey(entry.ref) === group.key);
    const kept = inside.filter((entry) => !entry.fate && entry.ref.path !== part.ref.path);
    const has = inside.some((entry) => !entry.fate && entry.ref.path === part.ref.path);
    selection.write([...others, ...kept, ...(has ? [] : [part])]);
  };

  const pickReplaced = (group: EntryGroup, parts: SelectionEntry[]) => {
    const current = selection.current();
    const others = current.filter((entry) => contentKey(entry.ref) !== group.key);
    selection.write([...others, ...parts]);
  };

  return (
    <div
      className="flex flex-wrap items-center gap-1.5 px-2 pb-1.5"
      data-testid="selection-bar"
      role="group"
      aria-label={localize('com_ui_selection')}
    >
      {groups.map((group) => {
        const live = group.kinds.length > 0;
        const stale = group.entries.find((entry) => entry.stale);
        const split = group.entries.find((entry) => entry.fate?.fate === 'split');
        const replaced = group.entries.find((entry) => entry.fate?.fate === 'replaced');
        const moved = group.entries.find((entry) => entry.fate?.fate === 'moved');
        const parts = split || replaced ? partsOf(group) : [];
        const gone = stale?.fate?.fate === 'stale' ? stale.fate.note : null;
        /* One region reads by its share of the picture: `region 8% - street`. */
        const region =
          live && group.entries.length === 1 && group.entries[0].kind === 'region'
            ? group.entries[0]
            : null;
        const edited = live && group.entries.some((entry) => entry.edited && !entry.stale);
        let text: string;
        if (region) {
          text = `${region.label} - ${group.name}`;
        } else if (live) {
          text = group.label
            ? `${group.label} - ${group.name}`
            : chipText(group.kinds, group.name, group.nouns);
        } else {
          text = gone
            ? `${stale?.noun ?? 'selection'} - ${gone}`
            : chipText(
                group.entries.map((entry) => entry.kind),
                group.name,
                group.entries.map((entry) => entry.noun),
              );
        }
        const attached = selection.attached && live;
        return (
          <div
            key={group.key}
            data-testid="selection-chip"
            data-stale={group.stale ? 'true' : undefined}
            className={cn(
              'border-border-medium bg-surface-secondary text-text-primary relative flex max-w-full min-w-0 items-center gap-0.5 rounded-full border ps-3 text-xs',
              attached && 'border-link',
            )}
          >
            {split ? (
              <button
                type="button"
                className={cn('min-w-0 truncate py-1', chipButton)}
                data-testid="selection-fate"
                data-fate="split"
                aria-expanded={openSplit === group.key}
                title={split.fate?.note ?? text}
                onClick={() => setOpenSplit((open) => (open === group.key ? null : group.key))}
              >
                {`${split.noun ?? 'face'} - `}
                {localize('com_ui_selection_fate_split', { 0: String(parts.length) })}
              </button>
            ) : (
              <span
                className={cn('min-w-0 truncate py-1', !live && 'text-text-secondary line-through')}
                title={text}
              >
                {text}
              </span>
            )}
            {edited && (
              <span
                className="text-text-secondary shrink-0 ps-1"
                data-testid="selection-chip-edited"
              >
                {localize('com_ui_selection_edited')}
              </span>
            )}
            {live && selection.textOnly && (
              <span
                className="text-text-secondary shrink-0 py-1 ps-1 whitespace-nowrap"
                data-testid="selection-chip-text-only"
              >
                {localize('com_ui_selection_text_only')}
              </span>
            )}
            {replaced && parts.length > 0 && (
              <button
                type="button"
                className={cn('shrink-0', chipButton)}
                data-testid="selection-fate"
                data-fate="replaced"
                title={replaced.fate?.note}
                onClick={() => pickReplaced(group, parts)}
              >
                {localize('com_ui_selection_fate_replaced', {
                  0: countKinds(
                    parts.map((part) => part.kind),
                    parts.map((part) => part.noun),
                  ),
                })}
              </button>
            )}
            {moved && (
              <span
                className="text-text-secondary shrink-0 text-xs"
                data-testid="selection-fate"
                data-fate="moved"
                title={moved.fate?.note}
              >
                {localize('com_ui_selection_fate_moved')}
              </span>
            )}
            {split && openSplit === group.key && (
              <SplitParts entries={parts} onPick={(part) => pickPart(group, part)} />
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
