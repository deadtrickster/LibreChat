import { useEffect } from 'react';
import { containerKey, refKey } from 'librechat-data-provider';
import type { SelectionEntry } from 'librechat-data-provider';
import type { Selectable, SelectableDoc } from './contract';
import { putDoc } from './registry';
import type { SelectionApi } from './store';

/**
 * Registers the version a surface shows and carries the selection onto it: elements that still
 * exist stay selected, the rest are marked stale and never sent as current.
 */
export default function useReanchor<D extends SelectableDoc>(
  type: Selectable<D>,
  doc: D | null,
  selection: SelectionApi,
) {
  useEffect(() => {
    if (!doc) {
      return;
    }
    const previous = putDoc(doc) as D | null;
    const group = containerKey(doc.type, doc.container);
    const entries = selection.current();
    let changed = false;
    const next = entries.map((entry): SelectionEntry => {
      if (entry.stale || containerKey(entry.ref.type, entry.ref.container) !== group) {
        return entry;
      }
      const moved = type.reanchor(entry.ref, previous, doc);
      if (moved === 'stale') {
        changed = true;
        return { ...entry, stale: true };
      }
      if (refKey(moved) !== refKey(entry.ref) || moved.version !== entry.ref.version) {
        changed = true;
        return { ...entry, ref: moved };
      }
      return entry;
    });
    if (changed) {
      selection.write(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, selection.entries]);
}
