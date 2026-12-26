/**
 * Selection as context: the shared vocabulary every selectable content type speaks, the stored
 * selection, and the block a selection is sent to the model as. Written once against the
 * contract; nothing here knows a content type.
 */
import { z } from 'zod';
import { isCadPath } from './cad';

/** What an element is, in the shared vocabulary (the accessibility tree's role). */
export const SELECTION_KINDS = ['node', 'edge', 'label', 'region', 'span', 'cell'] as const;
export type SelectionKind = (typeof SELECTION_KINDS)[number];

/** W3C Web Annotation selectors, by their spec names and shapes. */
export type FragmentSelector = { type: 'FragmentSelector'; conformsTo?: string; value: string };
export type SvgSelector = { type: 'SvgSelector'; value: string };
export type TextQuoteSelector = {
  type: 'TextQuoteSelector';
  exact: string;
  prefix?: string;
  suffix?: string;
};
export type TextPositionSelector = { type: 'TextPositionSelector'; start: number; end: number };
export type RangeSelector = {
  type: 'RangeSelector';
  startSelector: TextPositionSelector;
  endSelector: TextPositionSelector;
};
export type Selector =
  | FragmentSelector
  | SvgSelector
  | TextQuoteSelector
  | TextPositionSelector
  | RangeSelector;

/** Where a piece of content lives: an artifact, a block in a message, or a cad-mcp model. */
export type SelectionContainer =
  | { artifact: string }
  | { message: string; part: number; block?: number }
  | { cad: string };

/** The address of one element: stable within a version, re-anchored across versions. */
export interface ElementRef {
  type: string;
  container: SelectionContainer;
  version: number;
  path: string;
  selector?: Selector;
  /** A second W3C selector for the same span: where the quote stood, as source offsets. */
  position?: TextPositionSelector;
}

export interface ElementProps {
  text?: string;
  colour?: string;
  font?: string;
  position?: number[];
  size?: number[];
  /** A CAD edge's two faces, by element path. */
  faces?: string[];
}

/** An element as the person and the model see it: role (`kind`), name (`label`), value. */
export interface SelectionElement {
  ref: ElementRef;
  kind: SelectionKind;
  /** The words the chip says instead of the kind: a CAD `face` is `1 face - bracket`. */
  noun?: string;
  label: string;
  props: ElementProps;
  rels?: { contains?: string[]; connects?: [string, string] };
}

/** What became of one selected element after an edit (`selection_after`). */
export interface SelectionFate {
  fate: 'preserved' | 'moved' | 'split' | 'replaced' | 'stale';
  /** The new elements a split or a replaced edge maps to. */
  parts?: ElementRef[];
  /** `gone`, `merged`, `split in 2`, `replaced by 4 face(s)`. */
  note?: string;
}

/** One stored entry: the address, the label it was chosen under, and whether it went stale. */
export interface SelectionEntry {
  ref: ElementRef;
  kind: SelectionKind;
  /** The words the chip says instead of the kind (a CAD `face`, `edge`, `body`, `vertex`). */
  noun?: string;
  label: string;
  /** The content moved on and the element is gone: shown struck out, never sent as current. */
  stale?: boolean;
  /** An edit changed what the element covers; it is still current (an image region). */
  edited?: boolean;
  /** How the newest edit moved this element: split, replaced, moved, gone. */
  fate?: SelectionFate;
}

/** A person's selection in one conversation. `rev` grows on every write. */
export interface TSelection {
  v: 1;
  rev: number;
  entries: SelectionEntry[];
  /** The model's picture edits arrive as proposals to answer. */
  askEdits?: boolean;
  /** The letibot session cannot read it on its own: it goes with the message as words only. */
  textOnly?: boolean;
}

export const EMPTY_SELECTION: TSelection = { v: 1, rev: 0, entries: [] };

/** Bounds the server holds a stored selection to. */
export const SELECTION_LIMITS = {
  entries: 200,
  path: 300,
  label: 200,
  selectorValue: 4000,
  bytes: 64 * 1024,
} as const;

const textPosition = z.object({
  type: z.literal('TextPositionSelector'),
  start: z.number().int().min(0),
  end: z.number().int().min(0),
});

const selectorSchema = z.union([
  z.object({
    type: z.literal('FragmentSelector'),
    conformsTo: z.string().max(200).optional(),
    value: z.string().max(SELECTION_LIMITS.selectorValue),
  }),
  z.object({
    type: z.literal('SvgSelector'),
    value: z.string().max(SELECTION_LIMITS.selectorValue),
  }),
  z.object({
    type: z.literal('TextQuoteSelector'),
    exact: z.string().max(SELECTION_LIMITS.selectorValue),
    prefix: z.string().max(200).optional(),
    suffix: z.string().max(200).optional(),
  }),
  textPosition,
  z.object({
    type: z.literal('RangeSelector'),
    startSelector: textPosition,
    endSelector: textPosition,
  }),
]);

const containerSchema = z.union([
  z.object({ artifact: z.string().min(1).max(200) }).strict(),
  z
    .object({
      message: z.string().min(1).max(200),
      part: z.number().int().min(0),
      block: z.number().int().min(0).optional(),
    })
    .strict(),
  z.object({ cad: z.string().min(1).max(200) }).strict(),
]);

export const elementRefSchema = z
  .object({
    type: z.string().min(1).max(40),
    container: containerSchema,
    version: z.number().int().min(0),
    path: z.string().min(1).max(SELECTION_LIMITS.path),
    selector: selectorSchema.optional(),
    position: textPosition.optional(),
  })
  .superRefine((ref, ctx) => {
    const cad = 'cad' in ref.container;
    const ok = cad ? isCadPath(ref.path) : parseElementPath(ref.path) != null;
    if (!ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['path'],
        message: cad
          ? 'path is not body/<key>[/face|edge|vertex|point/<i>]'
          : 'path is not [<local>/]<kind>/<id>',
      });
    }
  });

export const selectionFateSchema = z.object({
  fate: z.enum(['preserved', 'moved', 'split', 'replaced', 'stale']),
  parts: z.array(elementRefSchema).optional(),
  note: z.string().max(200).optional(),
});

export const selectionEntrySchema = z.object({
  ref: elementRefSchema,
  kind: z.enum(SELECTION_KINDS),
  noun: z.string().max(20).optional(),
  label: z.string().max(SELECTION_LIMITS.label),
  stale: z.boolean().optional(),
  edited: z.boolean().optional(),
  fate: selectionFateSchema.optional(),
});

export const selectionWriteSchema = z.object({
  entries: z.array(selectionEntrySchema).max(SELECTION_LIMITS.entries),
});

/** The words a path's kind segment may be. A segment before it is a container-local prefix. */
export const PATH_KIND_WORDS = ['node', 'edge', 'label', 'region', 'span', 'cell', 'line'] as const;
export type PathKindWord = (typeof PATH_KIND_WORDS)[number];

export interface ParsedElementPath {
  /** Which of several pieces of content in one container: a proposal id (`p1/span/all`). */
  local?: string;
  word: PathKindWord;
  id: string;
}

/**
 * Element paths are `[<local>/]<word>/<id>`: `node/B`, `edge/L_A_B_0`, `line/4`, `cell/7`,
 * `p1/span/L1-L3`. The id may hold further slashes. Null for a path of any other form.
 */
export function parseElementPath(path: string): ParsedElementPath | null {
  const parts = path.split('/');
  const isWord = (word?: string): word is PathKindWord =>
    (PATH_KIND_WORDS as readonly string[]).includes(word ?? '');
  if (parts.length >= 2 && isWord(parts[0])) {
    return { word: parts[0], id: parts.slice(1).join('/') };
  }
  if (parts.length >= 3 && parts[0] !== '' && isWord(parts[1])) {
    return { local: parts[0], word: parts[1], id: parts.slice(2).join('/') };
  }
  return null;
}

export function elementPath(word: PathKindWord, id: string, local?: string): string {
  return local ? `${local}/${word}/${id}` : `${word}/${id}`;
}

/** The key of one piece of content: its container, plus the local prefix when it has one. */
export function contentKey(ref: Pick<ElementRef, 'type' | 'container' | 'path'>): string {
  const local = parseElementPath(ref.path)?.local;
  const key = containerKey(ref.type, ref.container);
  return local ? `${key}/${local}` : key;
}

/** The key two refs share when they name the same content (any version). */
export function containerKey(type: string, container: SelectionContainer): string {
  if ('artifact' in container) {
    return `${type}:a:${container.artifact}`;
  }
  if ('cad' in container) {
    return `${type}:c:${container.cad}`;
  }
  return `${type}:m:${container.message}:${container.part}:${container.block ?? 0}`;
}

/** The key of one element of one piece of content. */
export function refKey(ref: ElementRef): string {
  return `${containerKey(ref.type, ref.container)}#${ref.path}`;
}

/**
 * What a type tells the core about one selected element when the block is built: its line in
 * the block and any source excerpt. A type's `describe` produces it.
 */
export interface DescribedElement {
  ref: ElementRef;
  kind: SelectionKind;
  noun?: string;
  label: string;
  /** The rest of the element's line after its path and label: endpoints, value. */
  detail?: string;
  /** Source lines that define it, `[lineNumber, text]`. */
  excerpt?: [number, string][];
  /** A small picture of it, for a type the model is shown as pixels (an image region). */
  crop?: { w: number; h: number; rgba: Uint8ClampedArray };
}

/** One piece of content's share of the block: its heading and its described elements. */
export interface DescribedGroup {
  /** `mermaid "login flow" (flowchart)` */
  title: string;
  /** The short name chips use: `login flow`. */
  name: string;
  version: number;
  elements: DescribedElement[];
  /** The handle the edit tool takes for this content; printed when set. */
  target?: string;
}

export const SELECTION_FENCE = 'selection';

export const SELECTION_BLOCK_LIMITS = {
  /** About 600 tokens. */
  chars: 2400,
  elementsPerGroup: 40,
  label: 80,
  excerptLines: 12,
  lineChars: 160,
} as const;

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`;

/** Labels and source lines are the person's content: a run of backticks cannot end the fence. */
const fenceSafe = (text: string): string => text.replace(/`{3,}/g, (run) => "'".repeat(run.length));

const PLURALS: Record<string, string> = {
  body: 'bodies',
  vertex: 'vertices',
};

const plural = (count: number, one: string): string => {
  if (count === 1) {
    return `1 ${one}`;
  }
  return `${count} ${PLURALS[one] ?? `${one}s`}`;
};

/** `2 nodes, 1 edge` from a list of kinds (noun words when every element names one). */
export function countKinds(kinds: SelectionKind[], nouns?: (string | undefined)[]): string {
  const words = kinds.map((kind, i) => nouns?.[i] || kind);
  const counts = new Map<string, number>();
  for (const word of words) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts].map(([word, count]) => plural(count, word)).join(', ');
}

/** A chip's words: `2 nodes - login flow`, `4 edges - bracket`. */
export function chipText(
  kinds: SelectionKind[],
  name: string,
  nouns?: (string | undefined)[],
): string {
  const named = nouns && nouns.length === kinds.length && nouns.every(Boolean) ? nouns : undefined;
  return `${countKinds(kinds, named)} - ${name}`;
}

/**
 * The block sent with a prompt the person added their selection to. Compact and bounded: past
 * the element or character cap the rest is counted, never cut mid-line.
 */
export function buildSelectionBlock(
  groups: DescribedGroup[],
  limits: Partial<Record<keyof typeof SELECTION_BLOCK_LIMITS, number>> = {},
): string {
  const max = { ...SELECTION_BLOCK_LIMITS, ...limits };
  const live = groups.filter((group) => group.elements.length > 0);
  if (live.length === 0) {
    return '';
  }
  const lines: string[] = [];
  let size = 0;
  let omitted = 0;
  const push = (line: string): boolean => {
    const safe = fenceSafe(clip(line, max.lineChars));
    if (size + safe.length + 1 > max.chars) {
      return false;
    }
    lines.push(safe);
    size += safe.length + 1;
    return true;
  };
  for (const group of live) {
    const kinds = group.elements.map((element) => element.kind);
    const nouns = group.elements.map((element) => element.noun);
    const named = nouns.every(Boolean) ? nouns : undefined;
    if (!push(`selected: ${countKinds(kinds, named)} in ${group.title} v${group.version}`)) {
      omitted += group.elements.length;
      continue;
    }
    if (group.target) {
      push(`target: ${group.target}`);
    }
    const shown = group.elements.slice(0, max.elementsPerGroup);
    omitted += group.elements.length - shown.length;
    const excerpt = new Map<number, string>();
    for (const element of shown) {
      const label = element.label ? ` "${clip(element.label, max.label)}"` : '';
      const detail = element.detail ? ` ${element.detail}` : '';
      if (!push(`- ${element.ref.path}${label}${detail}`)) {
        omitted += 1;
        continue;
      }
      for (const [line, text] of element.excerpt ?? []) {
        if (excerpt.size < max.excerptLines) {
          excerpt.set(line, text);
        }
      }
    }
    if (excerpt.size > 0 && push('source:')) {
      for (const [line, text] of [...excerpt].sort((a, b) => a[0] - b[0])) {
        if (!push(`${line}: ${text}`)) {
          break;
        }
      }
    }
  }
  if (omitted > 0) {
    lines.push(`(${omitted} more not shown)`);
  }
  return `\`\`\`${SELECTION_FENCE}\n${lines.join('\n')}\n\`\`\``;
}

/** The person's text with the block after it, as the prompt is sent and recorded. */
export function appendSelectionBlock(text: string, block: string): string {
  if (!block) {
    return text;
  }
  const body = text.replace(/\s+$/, '');
  return body ? `${body}\n\n${block}` : block;
}

export interface ParsedSelectionBlock {
  /** The block's heading lines (`selected: ...`), for the chip under a sent message. */
  headings: string[];
  body: string;
}

const BLOCK_RE = new RegExp(
  '(?:^|\\n\\n)```' + SELECTION_FENCE + '\\n([\\s\\S]*?)\\n```(?=\\s*$|\\n)',
  'g',
);

/** Splits a sent message into the person's words and the selection blocks that rode with it. */
export function splitSelectionBlocks(text: string): {
  text: string;
  blocks: ParsedSelectionBlock[];
} {
  if (!text.includes('```' + SELECTION_FENCE)) {
    return { text, blocks: [] };
  }
  const blocks: ParsedSelectionBlock[] = [];
  const rest = text.replace(BLOCK_RE, (_match, body: string) => {
    blocks.push({
      body,
      headings: body
        .split('\n')
        .filter((line) => line.startsWith('selected: '))
        .map((line) => line.slice('selected: '.length)),
    });
    return '';
  });
  return { text: rest.replace(/\s+$/, ''), blocks };
}

/* Pull and edit: the hint, the two tools and the shared ops vocabulary. */

export const GET_SELECTION_TOOL = 'get_selection';
export const SELECTION_EDIT_TOOL = 'selection_edit';

/** The edits a type may declare. A type refuses any op it does not declare, by name. */
export const SELECTION_OPS = [
  'relabel',
  'restyle',
  'move',
  'resize',
  'replace',
  'add',
  'remove',
  'connect',
] as const;
export type SharedSelectionOp = (typeof SELECTION_OPS)[number];

/** Style keys a restyle may set, with values free of separators. */
export const SELECTION_STYLE_KEYS = [
  'fill',
  'color',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'font-weight',
  'font-size',
  'font-style',
] as const;
const styleValue = z
  .string()
  .max(60)
  .regex(/^[#\w.%() -]+$/, 'a style value is a colour, a size or a word');

/** One edit: an op on an element path, with the op's own arguments. */
export const selectionEditOpSchema = z
  .object({
    op: z.string().min(1).max(20),
    path: z.string().max(SELECTION_LIMITS.path).optional(),
    text: z.string().max(8000).optional(),
    style: z.partialRecord(z.enum(SELECTION_STYLE_KEYS), styleValue).optional(),
    from: z.string().max(SELECTION_LIMITS.path).optional(),
    to: z.string().max(SELECTION_LIMITS.path).optional(),
    label: z.string().max(SELECTION_LIMITS.label).optional(),
    /** CAD: the source change cad_edit applies (patch, replace or params). */
    change: z.record(z.string(), z.unknown()).optional(),
    /** CAD: the op's arguments (`{r: 2}`, `{param, value}`, `{d: 6}`). */
    args: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type SelectionEditOp = z.infer<typeof selectionEditOpSchema>;

export const selectionEditSchema = z.object({
  target: z.string().max(400).optional(),
  base_version: z.number().int().min(1),
  edits: z.array(selectionEditOpSchema).min(1).max(40),
  /** Offer the edit as a proposal the person answers, instead of applying it (pictures). */
  propose: z.boolean().optional(),
});
export type SelectionEditRequest = z.infer<typeof selectionEditSchema>;

/** Refuses ops a type does not declare, naming the op and what the type does accept. */
export function undeclaredOps(type: string, declared: readonly string[], edits: { op: string }[]) {
  const bad = [...new Set(edits.map((edit) => edit.op).filter((op) => !declared.includes(op)))];
  if (bad.length === 0) {
    return null;
  }
  return `${type} does not support ${bad.join(', ')}; it supports ${declared.join(', ')}`;
}

/** One stored version of a piece of content after v1 (v1 is what the message itself holds). */
export interface ContentVersion {
  text: string;
  by: 'model' | 'person';
  at: string;
  /** The version this one was made from. */
  from: number;
  /** Element paths that differ from `from`. */
  changed: string[];
  /** The changed elements that were not selected, with their labels: `also changed`. */
  also?: { path: string; label: string }[];
  /** Set when the version is a copy of an older one (Restore or Undo). */
  restoredFrom?: number;
}

/** The text of version `n` (1-based) given v1 and the stored versions after it. */
export function contentVersionText(v1: string, stored: ContentVersion[], n: number): string | null {
  if (n === 1) {
    return v1;
  }
  return stored[n - 2]?.text ?? null;
}

/** Element paths whose change lies outside the selection. */
export function outsideSelection(changed: string[], selected: Iterable<string>): string[] {
  const inside = new Set(selected);
  return changed.filter((path) => !inside.has(path));
}

/**
 * The line a held, unattached selection adds to the person's message: enough for the model to
 * know it exists and how to read it, about 25 tokens.
 */
export function buildSelectionHint(
  groups: { title: string; kinds: SelectionKind[]; nouns?: (string | undefined)[] }[],
): string {
  const live = groups.filter((group) => group.kinds.length > 0);
  if (live.length === 0) {
    return '';
  }
  const total = live.reduce((sum, group) => sum + group.kinds.length, 0);
  const what = live
    .map((group) => {
      const named = group.nouns?.every(Boolean) ? group.nouns : undefined;
      return `${countKinds(group.kinds, named)} in ${fenceSafe(clip(group.title, 80))}`;
    })
    .join('; ');
  const pronoun = total === 1 ? 'it' : 'them';
  return `[selection: the person has ${what} selected; call ${GET_SELECTION_TOOL} to read ${pronoun} if the request refers to it]`;
}

const HINT_RE = /\n*\[selection: the person has [^\n]*? selected; call get_selection [^\n]*\]\s*$/;

/** Splits the hint line off a sent message: the words, and the hint's summary when present. */
export function splitSelectionHint(text: string): { text: string; hint: string | null } {
  const match = HINT_RE.exec(text);
  if (!match) {
    return { text, hint: null };
  }
  const summary = /the person has (.*?) selected;/.exec(match[0])?.[1] ?? null;
  return { text: text.slice(0, match.index), hint: summary };
}

/** Appends the hint after the person's words, as the message is sent and recorded. */
export function appendSelectionHint(text: string, hint: string): string {
  if (!hint) {
    return text;
  }
  const body = text.replace(/\s+$/, '');
  return body ? `${body}\n\n${hint}` : hint;
}

/**
 * The person's own line when they restore an older version or undo an edit, so the model does
 * not keep building on the version it last saw.
 */
export function restoreLine(opts: {
  title: string;
  restoredFrom: number;
  to: number;
  undo?: { of: number; also: string[] };
}): string {
  const { title, restoredFrom, to, undo } = opts;
  if (undo) {
    const also = undo.also.length > 0 ? ` (it also changed ${undo.also.join(', ')})` : '';
    return `undid your edit of ${title} v${undo.of}${also}: restored v${restoredFrom} as v${to}`;
  }
  return `restored ${title} to v${restoredFrom} as v${to}`;
}
