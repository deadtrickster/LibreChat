/**
 * Selection as context: the shared vocabulary every selectable content type speaks, the stored
 * selection, and the block a selection is sent to the model as. Written once against the
 * contract; nothing here knows a content type.
 */
import { z } from 'zod';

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

/** Where a piece of content lives: an artifact, or a block inside one part of a message. */
export type SelectionContainer =
  | { artifact: string }
  | { message: string; part: number; block?: number };

/** The address of one element: stable within a version, re-anchored across versions. */
export interface ElementRef {
  type: string;
  container: SelectionContainer;
  version: number;
  path: string;
  selector?: Selector;
}

export interface ElementProps {
  text?: string;
  colour?: string;
  font?: string;
  position?: [number, number];
  size?: [number, number];
}

/** An element as the person and the model see it: role (`kind`), name (`label`), value. */
export interface SelectionElement {
  ref: ElementRef;
  kind: SelectionKind;
  label: string;
  props: ElementProps;
  rels?: { contains?: string[]; connects?: [string, string] };
}

/** One stored entry: the address, the label it was chosen under, and whether it went stale. */
export interface SelectionEntry {
  ref: ElementRef;
  kind: SelectionKind;
  label: string;
  /** The content moved on and the element is gone: shown struck out, never sent as current. */
  stale?: boolean;
  /** An edit changed what the element covers; it is still current (an image region). */
  edited?: boolean;
}

/** A person's selection in one conversation. `rev` grows on every write. */
export interface TSelection {
  v: 1;
  rev: number;
  entries: SelectionEntry[];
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
]);

export const elementRefSchema = z.object({
  type: z.string().min(1).max(40),
  container: containerSchema,
  version: z.number().int().min(0),
  path: z
    .string()
    .min(1)
    .max(SELECTION_LIMITS.path)
    .refine((path) => parseElementPath(path) != null, 'path is not [<local>/]<kind>/<id>'),
  selector: selectorSchema.optional(),
});

export const selectionEntrySchema = z.object({
  ref: elementRefSchema,
  kind: z.enum(SELECTION_KINDS),
  label: z.string().max(SELECTION_LIMITS.label),
  stale: z.boolean().optional(),
  edited: z.boolean().optional(),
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

const plural = (count: number, one: string): string => {
  if (count === 1) {
    return `1 ${one}`;
  }
  return `${count} ${one}s`;
};

/** `2 nodes, 1 edge` from a list of kinds, in first-seen order. */
export function countKinds(kinds: SelectionKind[]): string {
  const counts = new Map<string, number>();
  for (const kind of kinds) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, count]) => plural(count, kind)).join(', ');
}

/** A chip's words: `2 nodes - login flow`. */
export function chipText(kinds: SelectionKind[], name: string): string {
  return `${countKinds(kinds)} - ${name}`;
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
    if (!push(`selected: ${countKinds(kinds)} in ${group.title} v${group.version}`)) {
      omitted += group.elements.length;
      continue;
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
