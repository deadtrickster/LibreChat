/**
 * Text and markdown as a Selectable. An element is a span of the source, `span/L<a>-L<b>`,
 * carried by a TextQuoteSelector (with the 32 characters either side) and a TextPositionSelector.
 * The browser's own selection is mapped onto the source by its letters and digits alone, so
 * markup the rendering drops (`**`, list markers, link targets) does not break the match.
 */
import type {
  DescribedElement,
  ElementRef,
  SelectionContainer,
  SelectionElement,
  SelectionEntry,
  TextQuoteSelector,
  TMessage,
} from 'librechat-data-provider';
import { SelectionEditError } from '../contract';
import type {
  DescribeDetail,
  HitPoint,
  Selectable,
  SelectableDoc,
  SelectionEdit,
} from '../contract';
import type { DocLoader } from '../registry';
import { messagePartText } from './drawio';

export interface TextDoc extends SelectableDoc {
  type: 'text';
  source: string;
  name: string;
  /** The rendered text, when it is on screen. */
  root: Element | null;
}

const CONTEXT = 32;
const MAX_LABEL = 60;
/** How much of a selection's start and end is matched on its own when the whole does not match,
 *  at most and at least. */
const ANCHOR = 24;
const MIN_ANCHOR = 8;

export function makeTextDoc(
  container: SelectionContainer,
  source: string,
  name: string,
  options: { version?: number; root?: Element | null } = {},
): TextDoc {
  return {
    type: 'text',
    container,
    version: options.version ?? 1,
    source,
    name: name.trim() || 'text',
    root: options.root ?? null,
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Source index: the letters and digits a rendering shows, with their source offsets          */
/* ------------------------------------------------------------------------------------------ */

const WORD = /[\p{L}\p{N}]/u;
const isWord = (ch: string) => WORD.test(ch);

export interface SourceIndex {
  chars: string;
  offsets: number[];
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LEAD =
  /^(?: {0,3}(?:#{1,6}(?=\s)|>\s?)\s*)*(?:\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const REF_DEF = /^\s{0,3}\[[^\]]+\]:\s*\S+/;
const HIDDEN = [
  /!\[[^\]]*\]\([^)]*\)/g, // an image: its alt text is not in the text
  /\]\([^)]*\)/g, // a link's target
  /<\/?[A-Za-z][^>]*>/g, // an HTML tag
  /&(#\d+|#x[0-9a-fA-F]+|[A-Za-z]+);/g, // an entity
];

/** Maps every letter and digit a rendering of `source` shows back to its source offset. */
export function indexSource(source: string): SourceIndex {
  let chars = '';
  const offsets: number[] = [];
  let inFence: string | null = null;
  let at = 0;
  for (const line of source.split('\n')) {
    const start = at;
    at += line.length + 1;
    const fence = FENCE.exec(line);
    if (fence) {
      if (inFence == null) {
        inFence = fence[1][0];
        continue;
      }
      if (fence[1][0] === inFence && line.trim().replace(/[`~]/g, '') === '') {
        inFence = null;
        continue;
      }
    }
    const hidden = new Uint8Array(line.length);
    let from = 0;
    if (inFence == null) {
      if (TABLE_RULE.test(line) || REF_DEF.test(line)) {
        continue;
      }
      from = LEAD.exec(line)?.[0].length ?? 0;
      for (const re of HIDDEN) {
        for (const match of line.matchAll(re)) {
          /* A link keeps its `]`; only the `(url)` after it is hidden. */
          const skip = match[0].startsWith('](') ? 1 : 0;
          hidden.fill(1, (match.index ?? 0) + skip, (match.index ?? 0) + match[0].length);
        }
      }
    }
    for (let i = from; i < line.length; i++) {
      const ch = line[i];
      if (!hidden[i] && isWord(ch)) {
        const lower = ch.toLowerCase();
        chars += lower.length === 1 ? lower : ch;
        offsets.push(start + i);
      }
    }
  }
  return { chars, offsets };
}

/** A rendering's text reduced the way `indexSource` reduces the source. */
export function normalize(text: string): string {
  let out = '';
  for (const ch of text) {
    if (isWord(ch)) {
      const lower = ch.toLowerCase();
      out += lower.length === 1 ? lower : ch;
    }
  }
  return out;
}

function occurrences(haystack: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) {
    return out;
  }
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
    out.push(at);
  }
  return out;
}

/** How many characters `a` ends with that `b` also ends with. */
function sharedTail(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) {
    n++;
  }
  return n;
}

/** The candidate whose preceding text best matches `prefix`; the first on a tie. */
function bestByPrefix(index: SourceIndex, starts: number[], prefix: string): number | null {
  if (starts.length === 0) {
    return null;
  }
  let best = starts[0];
  let score = -1;
  for (const start of starts) {
    const tail = sharedTail(index.chars.slice(0, start), prefix);
    if (tail > score) {
      score = tail;
      best = start;
    }
  }
  return best;
}

/** Markup and punctuation stuck to a span's ends belong to it: `**bold**`, `[link](url)`, `.`. */
function widen(source: string, start: number, end: number): [number, number] {
  let s = start;
  while (s > 0 && !/\s/.test(source[s - 1]) && !isWord(source[s - 1])) {
    s--;
  }
  let e = end;
  for (;;) {
    const link = /^\]\([^)\s]*(?:\s+"[^"]*")?\)/.exec(source.slice(e));
    if (link) {
      e += link[0].length;
    } else if (e < source.length && !/\s/.test(source[e]) && !isWord(source[e])) {
      e++;
    } else {
      break;
    }
  }
  return [s, e];
}

/**
 * The source range a rendered selection covers: its text, and the rendered text before it to
 * tell repeated words apart. When chrome between its ends (a code block's header) stops the
 * whole matching, its first and last letters are matched on their own.
 */
export function locateRendered(
  source: string,
  selected: string,
  before = '',
): { start: number; end: number } | null {
  const index = indexSource(source);
  const wanted = normalize(selected);
  if (!wanted) {
    return null;
  }
  const prefix = normalize(before).slice(-48);
  let from = bestByPrefix(index, occurrences(index.chars, wanted), prefix);
  let to = from == null ? null : from + wanted.length - 1;
  /* The longest start and end that are in the source, each at least MIN_ANCHOR long. */
  for (let k = Math.min(ANCHOR, wanted.length); from == null && k >= MIN_ANCHOR; k--) {
    from = bestByPrefix(index, occurrences(index.chars, wanted.slice(0, k)), prefix);
    if (from != null) {
      const head = from + k;
      to = null;
      for (let j = Math.min(ANCHOR, wanted.length - k); to == null && j >= MIN_ANCHOR; j--) {
        const at = index.chars.indexOf(wanted.slice(-j), head);
        to = at >= 0 ? at + j - 1 : null;
      }
    }
  }
  if (from == null || to == null) {
    return null;
  }
  const [start, end] = widen(source, index.offsets[from], index.offsets[to] + 1);
  return { start, end };
}

/* ------------------------------------------------------------------------------------------ */
/* Spans and refs                                                                              */
/* ------------------------------------------------------------------------------------------ */

const lineAt = (source: string, offset: number): number => {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === '\n') {
      line++;
    }
  }
  return line;
};

export const spanPath = (a: number, b: number) => `span/L${a}-L${b}`;

export function parseSpanPath(path: string): [number, number] | null {
  const match = /(?:^|\/)span\/L(\d+)-L(\d+)$/.exec(path);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/** The ref for `source[start, end)`. */
export function spanRef(doc: TextDoc, start: number, end: number): ElementRef {
  const a = lineAt(doc.source, start);
  const b = lineAt(doc.source, Math.max(start, end - 1));
  return {
    type: 'text',
    container: doc.container,
    version: doc.version,
    path: spanPath(a, b),
    selector: {
      type: 'TextQuoteSelector',
      exact: doc.source.slice(start, end),
      prefix: doc.source.slice(Math.max(0, start - CONTEXT), start),
      suffix: doc.source.slice(end, end + CONTEXT),
    },
    position: { type: 'TextPositionSelector', start, end },
  };
}

/** What a span is called: its words with the markup off, clipped. */
export function spanLabel(exact: string): string {
  const plain = exact
    .split('\n')
    .map((line) => line.replace(LEAD, ''))
    .join(' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const text = plain || exact.replace(/\s+/g, ' ').trim();
  if (text.length <= MAX_LABEL) {
    return text;
  }
  const cut = text.slice(0, MAX_LABEL - 1);
  const space = cut.lastIndexOf(' ');
  return `${space > MAX_LABEL * 0.7 ? cut.slice(0, space) : cut}…`;
}

const linesText = (a: number, b: number) => (a === b ? `line ${a}` : `lines ${a}-${b}`);

/** Where a quote stands in `source` now: the one place its text and its neighbours agree on. */
function findQuote(source: string, quote: TextQuoteSelector): number | null {
  const hits = occurrences(source, quote.exact);
  if (hits.length === 1) {
    return hits[0];
  }
  const prefix = quote.prefix ?? '';
  const suffix = quote.suffix ?? '';
  const exact = hits.filter(
    (at) =>
      source.slice(Math.max(0, at - prefix.length), at) === prefix &&
      source.slice(at + quote.exact.length, at + quote.exact.length + suffix.length) === suffix,
  );
  return exact.length === 1 ? exact[0] : null;
}

/** The source range a ref names in `doc`, or null when it is not there any more. */
export function resolveSpan(doc: TextDoc, ref: ElementRef): { start: number; end: number } | null {
  const quote = ref.selector?.type === 'TextQuoteSelector' ? ref.selector : null;
  if (!quote || !quote.exact) {
    return null;
  }
  const at = findQuote(doc.source, quote);
  return at == null ? null : { start: at, end: at + quote.exact.length };
}

/** Blocks of the source: paragraphs, headings, list items and fenced blocks, as line ranges. */
function blocks(source: string): [number, number][] {
  const lines = source.split('\n');
  const out: [number, number][] = [];
  let open: number | null = null;
  let fence: string | null = null;
  const close = (last: number) => {
    if (open != null) {
      out.push([open, last]);
      open = null;
    }
  };
  lines.forEach((line, i) => {
    const n = i + 1;
    const marker = FENCE.exec(line);
    if (fence != null) {
      if (marker && marker[1][0] === fence && line.trim().replace(/[`~]/g, '') === '') {
        fence = null;
        close(n);
      }
      return;
    }
    if (marker) {
      close(n - 1);
      fence = marker[1][0];
      open = n;
      return;
    }
    if (line.trim() === '') {
      close(n - 1);
      return;
    }
    const startsBlock = /^\s{0,3}(#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|>)/.test(line);
    if (startsBlock) {
      close(n - 1);
    }
    if (open == null) {
      open = n;
    }
    if (/^\s{0,3}#{1,6}\s/.test(line)) {
      close(n);
    }
  });
  close(lines.length);
  return out;
}

function lineOffsets(source: string): number[] {
  const out = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') {
      out.push(i + 1);
    }
  }
  return out;
}

function blockElements(doc: TextDoc): SelectionElement[] {
  const starts = lineOffsets(doc.source);
  const lines = doc.source.split('\n');
  return blocks(doc.source).flatMap(([a, b]) => {
    const start = starts[a - 1];
    const end = starts[b - 1] + lines[b - 1].length;
    const exact = doc.source.slice(start, end);
    if (!exact.trim()) {
      return [];
    }
    const ref = spanRef(doc, start, end);
    const label = spanLabel(exact);
    return [{ ref, kind: 'span' as const, label, props: { text: exact } }];
  });
}

const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, pre, blockquote, td, th, tr';

/** The rendered text before `node` inside `root`, for telling repeated words apart. */
function textBefore(root: Element, node: Node, offset: number): string {
  const range = root.ownerDocument.createRange();
  range.setStart(root, 0);
  try {
    range.setEnd(node, offset);
  } catch {
    return '';
  }
  return range.toString().slice(-400);
}

/** The ref a browser selection inside the doc's rendering stands for, or null. */
export function refFromRange(doc: TextDoc, range: Range): ElementRef | null {
  const root = doc.root;
  if (!root || !root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const located = locateRendered(
    doc.source,
    range.toString(),
    textBefore(root, range.startContainer, range.startOffset),
  );
  return located ? spanRef(doc, located.start, located.end) : null;
}

/** A text edit: `replace` a span with `args.text`. */
export function applyTextEdits(
  doc: TextDoc,
  edits: SelectionEdit[],
): { doc: TextDoc; changed: string[] } {
  let source = doc.source;
  const changed: string[] = [];
  /* Later spans first, so an earlier replacement does not move the ones after it. */
  const resolved = edits.map((edit) => {
    if (edit.op !== 'replace') {
      throw new SelectionEditError(`text does not take op ${String(edit.op)}`, 'op');
    }
    if (typeof edit.args?.text !== 'string') {
      throw new SelectionEditError('replace needs args.text', 'args');
    }
    const ref: ElementRef = {
      type: 'text',
      container: doc.container,
      version: doc.version,
      path: edit.path,
    };
    const selector = (edit.args.selector as ElementRef['selector']) ?? undefined;
    const span = selector ? resolveSpan(doc, { ...ref, selector }) : lineSpan(doc, edit.path);
    if (!span) {
      throw new SelectionEditError(`${edit.path} changed - reselect`, 'stale');
    }
    return { ...span, text: edit.args.text };
  });
  resolved.sort((x, y) => y.start - x.start);
  for (let i = 1; i < resolved.length; i++) {
    if (resolved[i].end > resolved[i - 1].start) {
      throw new SelectionEditError('two edits overlap', 'args');
    }
  }
  for (const { start, end, text } of resolved) {
    source = source.slice(0, start) + text + source.slice(end);
  }
  const next: TextDoc = { ...doc, source, version: doc.version + 1 };
  let shift = 0;
  for (const { start, end, text } of [...resolved].reverse()) {
    changed.push(spanRef(next, start + shift, start + shift + text.length).path);
    shift += text.length - (end - start);
  }
  return { doc: next, changed };
}

/** Whole lines a..b, for an edit that names a path without a quote. */
function lineSpan(doc: TextDoc, path: string): { start: number; end: number } | null {
  const lines = parseSpanPath(path);
  const starts = lineOffsets(doc.source);
  if (!lines || lines[0] < 1 || lines[1] > starts.length || lines[0] > lines[1]) {
    return null;
  }
  const textLines = doc.source.split('\n');
  return {
    start: starts[lines[0] - 1],
    end: starts[lines[1] - 1] + textLines[lines[1] - 1].length,
  };
}

/** A message part's first heading, else `message`: what its chips are called. */
export function textNameOf(source: string, fallback = 'message'): string {
  let fence: string | null = null;
  for (const line of source.split('\n')) {
    const marker = FENCE.exec(line) ?? /^\s{0,3}(:{3,})/.exec(line);
    if (marker) {
      if (fence == null) {
        fence = marker[1][0];
      } else if (fence === marker[1][0]) {
        fence = null;
      }
      continue;
    }
    const heading = fence == null ? /^\s{0,3}#{1,6}\s+(.+)$/.exec(line) : null;
    if (heading) {
      return spanLabel(heading[1]).slice(0, 40);
    }
  }
  return fallback;
}

const DIRECTIVE =
  /:::artifact\{([^}]*)\}[ \t]*\n(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\2[ \t]*\n\s*:::/g;

/**
 * A markdown artifact that is not on screen, from the message that holds it. Its id is the
 * panel's `identifier_type_title_messageId`, lower-cased with spaces as underscores.
 */
function artifactFromMessages(id: string, messages: TMessage[]): TextDoc | null {
  const message = messages.find((one) => id.endsWith(`_${one.messageId.toLowerCase()}`));
  if (!message) {
    return null;
  }
  const content = Array.isArray(message.content) ? message.content : [];
  const text = [message.text ?? '', ...content.map((_part, i) => messagePartText(message, i))].join(
    '\n',
  );
  const found = [...text.matchAll(DIRECTIVE)].map((match) => {
    const attrs = Object.fromEntries(
      [...match[1].matchAll(/(\w+)="([^"]*)"/g)].map((attr) => [attr[1], attr[2]]),
    );
    const key = `${attrs.identifier}_${attrs.type}_${attrs.title}_${message.messageId}`
      .replace(/\s+/g, '_')
      .toLowerCase();
    return { key, title: attrs.title ?? 'artifact', body: match[3] };
  });
  const hit = found.find((one) => one.key === id) ?? (found.length === 1 ? found[0] : undefined);
  return hit ? makeTextDoc({ artifact: id }, hit.body, hit.title) : null;
}

export const textSelectable: Selectable<TextDoc> & DocLoader<TextDoc> = {
  type: 'text',
  ops: ['replace'],

  elements: blockElements,

  hitTest(doc, point: HitPoint) {
    const block = point.target?.closest?.(BLOCK_SELECTOR);
    if (!block || !doc.root?.contains(block)) {
      return null;
    }
    const wanted = normalize(block.textContent ?? '');
    if (!wanted) {
      return null;
    }
    const all = blockElements(doc);
    const plain = all.map((element) => indexSource(element.props.text ?? '').chars);
    let at = plain.indexOf(wanted);
    if (at < 0) {
      at = plain.findIndex((one) => one.includes(wanted) || (one !== '' && wanted.includes(one)));
    }
    const found = at >= 0 ? all[at] : undefined;
    return found?.ref ?? null;
  },

  describe(doc, ref, detail: DescribeDetail): DescribedElement {
    const quote = ref.selector?.type === 'TextQuoteSelector' ? ref.selector.exact : '';
    const lines = parseSpanPath(ref.path);
    const label = spanLabel(quote) || ref.path;
    const out: DescribedElement = {
      ref,
      kind: 'span',
      label,
      ...(lines ? { detail: `(${linesText(lines[0], lines[1])})` } : {}),
    };
    if (detail === 'source') {
      /* The whole lines the span stands on: the quote is the label, the lines its context. */
      const span = resolveSpan(doc, ref) ?? lineSpan(doc, ref.path);
      if (span) {
        const first = lineAt(doc.source, span.start);
        const last = lineAt(doc.source, Math.max(span.start, span.end - 1));
        const all = doc.source.split('\n');
        out.excerpt = all
          .slice(first - 1, last)
          .map((line, i) => [first + i, line] as [number, string]);
      } else {
        out.excerpt = quote
          .split('\n')
          .map((line, i) => [(lines?.[0] ?? 1) + i, line] as [number, string]);
      }
    }
    return out;
  },

  heading(doc) {
    return { name: doc.name, title: `text "${doc.name}"` };
  },

  reanchor(ref, oldDoc, newDoc) {
    if (oldDoc && oldDoc.source === newDoc.source) {
      return { ...ref, version: newDoc.version };
    }
    const span = resolveSpan(newDoc, ref);
    return span ? spanRef(newDoc, span.start, span.end) : 'stale';
  },

  apply: applyTextEdits,

  chip(entries: SelectionEntry[]) {
    if (entries.length !== 1) {
      return null;
    }
    const lines = parseSpanPath(entries[0].ref.path);
    return lines ? linesText(lines[0], lines[1]) : null;
  },

  fromMessages(container, messages) {
    if (!('message' in container)) {
      return 'artifact' in container ? artifactFromMessages(container.artifact, messages) : null;
    }
    const message = messages.find((one) => one.messageId === container.message);
    if (!message) {
      return null;
    }
    const source = messagePartText(message, container.part);
    return makeTextDoc(container, source, textNameOf(source));
  },
};
