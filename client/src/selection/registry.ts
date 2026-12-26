/**
 * Which type answers for which content, and the latest loaded version of each piece of content.
 * Surfaces register the doc they render; a type may also load a doc it is not rendering
 * (a diagram scrolled away) from the messages it came in.
 */
import { containerKey } from 'librechat-data-provider';
import { docKey } from './contract';
import type { SelectionContainer, TMessage } from 'librechat-data-provider';
import type { Selectable, SelectableDoc } from './contract';

export interface DocLoader<D extends SelectableDoc = SelectableDoc> {
  /** The doc for a container from the conversation's messages, when the surface is not mounted. */
  fromMessages?(container: SelectionContainer, messages: TMessage[], local?: string): D | null;
}

type Registered = Selectable & DocLoader;

const types = new Map<string, Registered>();
const docs = new Map<string, SelectableDoc>();
const listeners = new Set<() => void>();

export function registerSelectable<D extends SelectableDoc>(type: Selectable<D> & DocLoader<D>) {
  types.set(type.type, type as unknown as Registered);
}

export function getSelectable(type: string): Registered | undefined {
  return types.get(type);
}

/** Records the version a surface is showing. Returns the version it replaced, if any. */
export function putDoc(doc: SelectableDoc): SelectableDoc | null {
  const key = docKey(doc);
  const previous = docs.get(key) ?? null;
  docs.set(key, doc);
  if (previous !== doc) {
    listeners.forEach((listener) => listener());
  }
  return previous;
}

export function getDoc(
  type: string,
  container: SelectionContainer,
  messages?: TMessage[],
  local?: string,
): SelectableDoc | null {
  const key = containerKey(type, container);
  const loaded = docs.get(local ? `${key}/${local}` : key);
  if (loaded) {
    return loaded;
  }
  if (!messages) {
    return null;
  }
  return getSelectable(type)?.fromMessages?.(container, messages, local) ?? null;
}

export function onDocs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Test seam: forget every loaded doc. */
export function resetDocs() {
  docs.clear();
}
