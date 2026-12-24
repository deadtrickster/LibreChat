/**
 * The Selectable contract every content type implements. The chip bar, "Add selection to
 * prompt", the pushed block and re-anchoring are written once against it; a type only says what
 * its elements are, which one a click hit, how one is described and whether one survives an edit.
 */
import { contentKey } from 'librechat-data-provider';
import type {
  DescribedElement,
  ElementRef,
  SelectionContainer,
  SelectionElement,
} from 'librechat-data-provider';

/** The edits a type accepts. Declared here; applying them is the edit tool's work. */
export type SelectionOp =
  | 'relabel'
  | 'restyle'
  | 'move'
  | 'resize'
  | 'replace'
  | 'add'
  | 'remove'
  | 'connect'
  | 'hole'
  | 'fillet'
  | 'chamfer'
  | 'extrude';

/** One version of one piece of content, as a type loads it. */
export interface SelectableDoc {
  type: string;
  container: SelectionContainer;
  version: number;
  /** Which piece of content in its container, when one holds several (a proposal id). */
  local?: string;
}

/** The key a doc and the refs into it share: `contentKey` of any of its refs. */
export const docKey = (doc: SelectableDoc): string =>
  contentKey({
    type: doc.type,
    container: doc.container,
    path: doc.local ? `${doc.local}/x` : 'x',
  });

/** A click or tap: the element under it and where it landed. */
export interface HitPoint {
  target: Element | null;
  x?: number;
  y?: number;
}

export type DescribeDetail = 'ids' | 'source';

export interface Selectable<D extends SelectableDoc = SelectableDoc> {
  type: string;
  ops: SelectionOp[];
  /** Every element a person can point at in this version: list pickers and accessibility. */
  elements(doc: D): SelectionElement[];
  /** The element a click or tap landed on, or null for empty space. */
  hitTest(doc: D, point: HitPoint): ElementRef | null;
  /** The element as the chip and the model see it, with the source behind it on `source`. */
  describe(doc: D, ref: ElementRef, detail: DescribeDetail): DescribedElement;
  /** The name chips use and the heading the block gives this content. */
  heading(doc: D): { name: string; title: string };
  /** The same element in a newer version, or `stale` when it is gone or ambiguous. */
  reanchor(ref: ElementRef, oldDoc: D | null, newDoc: D): ElementRef | 'stale';
}
