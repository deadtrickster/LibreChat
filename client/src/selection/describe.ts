/**
 * Builds what a selection is shown and sent as, from each type's `describe`. Stale entries are
 * left out: the model is never handed an element that is gone.
 */
import { buildSelectionBlock, contentKey, parseElementPath } from 'librechat-data-provider';
import type {
  DescribedGroup,
  SelectionEntry,
  SelectionKind,
  TMessage,
} from 'librechat-data-provider';
import type { DescribeDetail } from './contract';
import { getDoc, getSelectable } from './registry';

export interface EntryGroup {
  key: string;
  name: string;
  entries: SelectionEntry[];
  kinds: SelectionKind[];
  /** Each live entry's own word (`face`, `body`), when its type has one. */
  nouns: (string | undefined)[];
  stale: boolean;
  /** The type's own words for the live entries, when it has them (`lines 12-18`). */
  label?: string;
}

const bodyKeyOf = (path: string): string => {
  const parts = path.split('/');
  return parts[0] === 'body' && parts[1] ? parts[1] : '';
};

/** Entries grouped by the content they belong to, in first-selected order. */
export function groupEntries(entries: SelectionEntry[], messages?: TMessage[]): EntryGroup[] {
  const groups = new Map<string, EntryGroup>();
  for (const entry of entries) {
    const key = contentKey(entry.ref);
    let group = groups.get(key);
    if (!group) {
      const local = parseElementPath(entry.ref.path)?.local;
      const doc = getDoc(entry.ref.type, entry.ref.container, messages, local);
      const type = getSelectable(entry.ref.type);
      const name = doc && type ? type.heading(doc).name : entry.ref.type;
      group = { key, name, entries: [], kinds: [], nouns: [], stale: false };
      groups.set(key, group);
    }
    group.entries.push(entry);
    if (entry.stale) {
      group.stale = true;
    } else {
      group.kinds.push(entry.kind);
      group.nouns.push(entry.noun);
    }
  }
  for (const group of groups.values()) {
    /* A CAD chip names the body the selected elements sit in, not the model. */
    if (group.entries[0]?.ref.type === 'cad' && group.entries.length > 0) {
      const bodies = new Set(group.entries.map((entry) => bodyKeyOf(entry.ref.path)));
      const [only] = [...bodies];
      if (bodies.size === 1 && only) {
        group.name = only;
      }
    }
  }
  for (const group of groups.values()) {
    const type = getSelectable(group.entries[0].ref.type);
    const live = group.entries.filter((entry) => !entry.stale);
    const label = live.length > 0 ? type?.chip?.(live) : null;
    if (label) {
      group.label = label;
    }
  }
  return [...groups.values()];
}

/** Each piece of content's described elements, for the pushed block. */
export function describeEntries(
  entries: SelectionEntry[],
  messages?: TMessage[],
  detail: DescribeDetail = 'source',
): DescribedGroup[] {
  const groups = new Map<string, DescribedGroup>();
  for (const entry of entries) {
    if (entry.stale) {
      continue;
    }
    const { ref } = entry;
    const key = contentKey(ref);
    const type = getSelectable(ref.type);
    const doc = getDoc(ref.type, ref.container, messages, parseElementPath(ref.path)?.local);
    let group = groups.get(key);
    if (!group) {
      const heading = doc && type ? type.heading(doc) : { name: ref.type, title: ref.type };
      group = { ...heading, version: ref.version, elements: [] };
      groups.set(key, group);
    }
    group.elements.push(
      doc && type
        ? { noun: entry.noun, ...type.describe(doc, ref, detail) }
        : { ref, kind: entry.kind, noun: entry.noun, label: entry.label },
    );
  }
  return [...groups.values()];
}

/** The block for the live entries, or '' when none is live. */
export function selectionBlock(entries: SelectionEntry[], messages?: TMessage[]): string {
  return buildSelectionBlock(describeEntries(entries, messages, 'source'));
}
