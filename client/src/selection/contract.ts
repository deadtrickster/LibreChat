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
  SelectionEntry,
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

/** A rubber band or lasso drawn over content, in the content's own coordinates. */
export type SelectionShape =
  | { kind: 'rect'; x: number; y: number; width: number; height: number }
  | { kind: 'polygon'; points: [number, number][] };

/** One edit of one element. `args` are the op's own; a type documents the ones it reads. */
export interface SelectionEdit {
  op: SelectionOp;
  path: string;
  args?: Record<string, unknown>;
}

/** An edit the type refuses: an undeclared op, a missing element, bad arguments. */
export type SelectionEditErrorCode = 'op' | 'missing' | 'args' | 'stale' | 'invalid';

export class SelectionEditError extends Error {
  code: SelectionEditErrorCode;

  constructor(message: string, code: SelectionEditErrorCode = 'invalid') {
    super(message);
    this.name = 'SelectionEditError';
    this.code = code;
  }
}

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
  /** The elements a rubber band or lasso encloses. */
  inShape?(doc: D, shape: SelectionShape): ElementRef[];
  /** The next version with `edits` made, and the paths they changed. Throws SelectionEditError. */
  apply?(doc: D, edits: SelectionEdit[]): { doc: D; changed: string[] };
  /** The chip's words for one piece of content's live entries, when the count of kinds says
   *  less than the type can (`lines 12-18`). */
  chip?(entries: SelectionEntry[]): string | null;
}
