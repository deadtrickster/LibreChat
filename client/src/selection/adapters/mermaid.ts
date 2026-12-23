/**
 * Mermaid as a Selectable. Ids come from the rendered SVG and are mapped back to the source ids
 * mermaid was given; labels and excerpts come from the source text. Diagram types whose SVG
 * carries no source ids are selected by source line instead.
 */
import type {
  DescribedElement,
  ElementRef,
  SelectionContainer,
  SelectionElement,
  SelectionKind,
  TMessage,
} from 'librechat-data-provider';
import type { DescribeDetail, HitPoint, Selectable, SelectableDoc } from '../contract';
import type { DocLoader } from '../registry';

export interface MermaidDoc extends SelectableDoc {
  type: 'mermaid';
  source: string;
  diagramType: string;
  /** The rendered drawing, when there is one: ids and hit-testing come from it. */
  svg: Element | null;
}

/** The attribute a mapped SVG element carries its element path in. */
export const SEL_PATH_ATTR = 'data-sel-path';

/** Types whose drawing names elements by their source ids. The rest select by line. */
export const STRUCTURED_TYPES = new Set(['flowchart', 'class', 'state', 'er', 'sequence', 'gantt']);

const HEADERS: [RegExp, string][] = [
  [/^(graph|flowchart)\b/, 'flowchart'],
  [/^sequenceDiagram\b/, 'sequence'],
  [/^classDiagram(-v2)?\b/, 'class'],
  [/^stateDiagram(-v2)?\b/, 'state'],
  [/^erDiagram\b/, 'er'],
  [/^gantt\b/, 'gantt'],
];

/** The source's lines and the index of the first one after any `---` front matter. */
function bodyLines(source: string): { lines: string[]; start: number } {
  const lines = source.split('\n');
  let start = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    start = end > 0 ? end + 1 : 0;
  }
  return { lines, start };
}

/** The diagram type from its header line: `flowchart`, `sequence`, ... or the header word. */
export function diagramTypeOf(source: string): string {
  const { lines, start } = bodyLines(source);
  for (const raw of lines.slice(start)) {
    const line = raw.trim();
    if (!line || line.startsWith('%%')) {
      continue;
    }
    for (const [re, name] of HEADERS) {
      if (re.test(line)) {
        return name;
      }
    }
    return line.split(/\s+/)[0];
  }
  return 'unknown';
}

/** The diagram's own title, from front matter or a `title` line. */
export function diagramTitleOf(source: string): string | null {
  const front = /^---\s*\n([\s\S]*?)\n---/.exec(source);
  const fromFront = front && /^\s*title:\s*(.+)$/m.exec(front[1]);
  if (fromFront) {
    return fromFront[1].trim().replace(/^["']|["']$/g, '');
  }
  const line = /^\s*title\s+(.+)$/m.exec(source);
  return line ? line[1].trim() : null;
}

const unquote = (text: string) =>
  text
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/<br\s*\/?>/gi, ' ')
    .trim();

const FLOW_SHAPE =
  /([A-Za-z0-9_][\w-]*)\s*(?:\[\[|\[\(|\(\(\(|\(\(|\(\[|\{\{|\[\/|\[\\|\[|\(|\{|>)(.*?)(?:\]\]|\)\]|\)\)\)|\)\)|\]\)|\}\}|\/\]|\\\]|\]|\)|\})/g;

/** Labels the source gives its ids, per diagram type. Ids without one are labelled by id. */
export function sourceLabels(source: string, diagramType: string): Map<string, string> {
  const labels = new Map<string, string>();
  const set = (id: string, label: string) => {
    const clean = unquote(label);
    if (id && clean && !labels.has(id)) {
      labels.set(id, clean);
    }
  };
  const { lines, start } = bodyLines(source);
  const body = lines.slice(start);
  for (const line of body) {
    switch (diagramType) {
      case 'flowchart': {
        const sub = /^\s*subgraph\s+([\w-]+)\s*\[(.*?)\]/.exec(line);
        if (sub) {
          set(sub[1], sub[2]);
        } else if (!/^\s*(subgraph|classDef|class|style|linkStyle|click)\b/.test(line)) {
          for (const match of line.replace(/\|[^|]*\|/g, ' ').matchAll(FLOW_SHAPE)) {
            set(match[1], match[2]);
          }
        }
        break;
      }
      case 'state': {
        const alias = /^\s*state\s+"(.+?)"\s+as\s+([\w-]+)/.exec(line);
        const described = /^\s*([\w-]+)\s*:\s*(.+)$/.exec(line);
        if (alias) {
          set(alias[2], alias[1]);
        } else if (described && !line.includes('-->')) {
          set(described[1], described[2]);
        }
        break;
      }
      case 'er': {
        const alias = /^\s*([\w-]+)\s*\[\s*"(.+?)"\s*\]/.exec(line);
        if (alias) {
          set(alias[1], alias[2]);
        }
        break;
      }
      case 'class': {
        const alias = /^\s*class\s+([\w-]+)\s*\[\s*"(.+?)"\s*\]/.exec(line);
        if (alias) {
          set(alias[1], alias[2]);
        }
        break;
      }
      case 'sequence': {
        const alias = /^\s*(?:participant|actor)\s+([\w-]+)\s+as\s+(.+)$/.exec(line);
        if (alias) {
          set(alias[1], alias[2]);
        }
        break;
      }
      case 'gantt': {
        const task =
          /^\s*([^:%\n][^:\n]*?)\s*:\s*(?:(?:crit|done|active|milestone)\s*,\s*)*([A-Za-z_][\w-]*)\s*,/.exec(
            line,
          );
        if (
          task &&
          !/^\s*(title|dateFormat|axisFormat|section|excludes|todayMarker)\b/.test(line)
        ) {
          set(task[2], task[1]);
        }
        break;
      }
      default:
        return labels;
    }
  }
  return labels;
}

interface MappedElement {
  path: string;
  kind: SelectionKind;
  /** The source id the element carries, for labels and excerpts. */
  id: string;
  svgLabel: string;
  connects?: [string, string];
  node: Element;
}

const NODE_ID = /^(flowchart|classId|state|entity)-(.+)-(\d+)$/;

const textOf = (el: Element | null | undefined) =>
  (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

const cssEscape = (value: string) => value.replace(/["\\]/g, '\\$&');

/** `L_A_B_0`, `id_A_B_1`, `id_entity-A-0_entity-B-1_0` into its two source ids. */
function edgeEnds(dataId: string, nodes: Map<string, string>): [string, string] | undefined {
  const body = dataId.replace(/^(L|id)_/, '').replace(/_\d+$/, '');
  const parts = body.split('_');
  for (let i = 1; i < parts.length; i++) {
    const a = nodes.get(parts.slice(0, i).join('_'));
    const b = nodes.get(parts.slice(i).join('_'));
    if (a && b) {
      return [a, b];
    }
  }
  return undefined;
}

/**
 * The elements the drawing names, with their element paths. The SVG root's id prefixes every
 * node id, and mermaid adds a running counter after the source id, which is dropped.
 */
export function mapMermaidSvg(svg: Element): MappedElement[] {
  const prefix = `${svg.getAttribute('id') ?? ''}-`;
  const strip = (id: string) => (id.startsWith(prefix) ? id.slice(prefix.length) : id);
  const out: MappedElement[] = [];
  const seen = new Set<string>();
  /** The name an edge id uses for a node -> its source id. */
  const nodeIds = new Map<string, string>();
  const add = (element: MappedElement) => {
    if (!seen.has(element.path)) {
      seen.add(element.path);
      out.push(element);
    }
  };

  for (const node of Array.from(svg.querySelectorAll('g.node[id]'))) {
    const match = NODE_ID.exec(strip(node.getAttribute('id') ?? ''));
    if (!match || (match[1] === 'state' && /^root_(start|end)$/.test(match[2]))) {
      continue;
    }
    const id = match[2];
    nodeIds.set(match[1] === 'entity' ? `entity-${id}-${match[3]}` : id, id);
    add({ path: `node/${id}`, kind: 'node', id, svgLabel: textOf(node), node });
  }
  for (const cluster of Array.from(svg.querySelectorAll('g.cluster[id]'))) {
    const id = strip(cluster.getAttribute('id') ?? '');
    if (id) {
      const label = textOf(cluster.querySelector('.cluster-label, .label'));
      add({ path: `node/${id}`, kind: 'node', id, svgLabel: label || id, node: cluster });
    }
  }
  for (const edge of Array.from(svg.querySelectorAll('[data-et="edge"][data-id]'))) {
    const id = edge.getAttribute('data-id') ?? '';
    const label = textOf(svg.querySelector(`g.label[data-id="${cssEscape(id)}"]`));
    const connects = edgeEnds(id, nodeIds);
    add({ path: `edge/${id}`, kind: 'edge', id, svgLabel: label, connects, node: edge });
  }
  for (const actor of Array.from(svg.querySelectorAll('[data-et="participant"][data-id]'))) {
    const id = actor.getAttribute('data-id') ?? '';
    add({ path: `node/${id}`, kind: 'node', id, svgLabel: textOf(actor), node: actor });
  }
  for (const message of Array.from(svg.querySelectorAll('[data-et="message"][data-id]'))) {
    const id = message.getAttribute('data-id') ?? '';
    const from = message.getAttribute('data-from');
    const to = message.getAttribute('data-to');
    /* A message's words are the text drawn just before its line. */
    const previous = message.previousElementSibling;
    const text = previous?.matches('text.messageText') ? textOf(previous) : '';
    add({
      path: `edge/${id}`,
      kind: 'edge',
      id,
      svgLabel: text,
      connects: from && to ? [from, to] : undefined,
      node: message,
    });
  }
  for (const note of Array.from(svg.querySelectorAll('[data-et="note"][data-id]'))) {
    const id = note.getAttribute('data-id') ?? '';
    add({ path: `label/${id}`, kind: 'label', id, svgLabel: textOf(note), node: note });
  }
  for (const task of Array.from(svg.querySelectorAll('rect.task[id]'))) {
    const id = strip(task.getAttribute('id') ?? '');
    const label = textOf(svg.querySelector(`[id="${cssEscape(`${prefix}${id}-text`)}"]`));
    add({ path: `node/${id}`, kind: 'node', id, svgLabel: label || id, node: task });
  }
  return out;
}

/** Marks each mapped element with its path, so a click resolves with `closest`. */
export function annotateMermaidSvg(svg: Element): number {
  const mapped = mapMermaidSvg(svg);
  for (const element of mapped) {
    element.node.setAttribute(SEL_PATH_ATTR, element.path);
  }
  return mapped.length;
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (id: string) => new RegExp(`(^|[^\\w-])${escapeRe(id)}($|[^\\w-])`);

/** Source lines naming every one of `ids`, 1-based, at most `max`. */
function linesNaming(source: string, ids: string[], max = 3): [number, string][] {
  const res = ids.map(wordRe);
  const out: [number, string][] = [];
  source.split('\n').forEach((line, i) => {
    if (out.length < max && res.every((re) => re.test(line))) {
      out.push([i + 1, line.trim()]);
    }
  });
  return out;
}

function lineRef(doc: MermaidDoc, line: number, lines: string[]): ElementRef {
  return {
    type: 'mermaid',
    container: doc.container,
    version: doc.version,
    path: `line/${line}`,
    selector: {
      type: 'TextQuoteSelector',
      exact: lines[line - 1] ?? '',
      prefix: (lines[line - 2] ?? '').slice(-32),
      suffix: (lines[line] ?? '').slice(0, 32),
    },
  };
}

/** Selectable source lines: every line after the header that says something. */
function lineElements(doc: MermaidDoc): SelectionElement[] {
  const { lines, start } = bodyLines(doc.source);
  const out: SelectionElement[] = [];
  let header = true;
  lines.forEach((raw, i) => {
    const text = raw.trim();
    if (i < start || !text || text.startsWith('%%')) {
      return;
    }
    if (header) {
      header = false;
      return;
    }
    out.push({ ref: lineRef(doc, i + 1, lines), kind: 'span', label: text, props: { text } });
  });
  return out;
}

const refOf = (doc: MermaidDoc, path: string): ElementRef => ({
  type: 'mermaid',
  container: doc.container,
  version: doc.version,
  path,
});

function structuredElements(doc: MermaidDoc): SelectionElement[] {
  if (!doc.svg) {
    return [];
  }
  const labels = sourceLabels(doc.source, doc.diagramType);
  return mapMermaidSvg(doc.svg).map((element) => {
    const label = labels.get(element.id) || element.svgLabel || element.id;
    return {
      ref: refOf(doc, element.path),
      kind: element.kind,
      label,
      props: { text: label },
      ...(element.connects ? { rels: { connects: element.connects } } : {}),
    };
  });
}

/** The line a quote now sits on, judged by its text and its neighbours. */
function findLine(source: string, selector: ElementRef['selector']): number | null {
  if (selector?.type !== 'TextQuoteSelector') {
    return null;
  }
  const lines = source.split('\n');
  const hits = lines.flatMap((line, i) => (line === selector.exact ? [i + 1] : []));
  const before = (line: number) => (lines[line - 2] ?? '').slice(-32) === (selector.prefix ?? '');
  const after = (line: number) => (lines[line] ?? '').slice(0, 32) === (selector.suffix ?? '');
  const inPlace = hits.filter((line) => before(line) && after(line));
  if (inPlace.length === 1) {
    return inPlace[0];
  }
  /* One copy of the quote with one neighbour unchanged: the line moved. Otherwise it is gone. */
  const moved = hits.filter((line) => before(line) || after(line));
  return hits.length === 1 && moved.length === 1 ? moved[0] : null;
}

/** The `block`-th mermaid fence in a message's text. */
export function mermaidFence(text: string, block: number): string | null {
  const fences = [...text.matchAll(/```mermaid[^\n]*\n([\s\S]*?)```/g)];
  return fences[block]?.[1]?.replace(/\n$/, '') ?? null;
}

function partText(message: TMessage, part: number): string {
  const content = message.content as unknown as { text?: unknown }[] | undefined;
  const text = Array.isArray(content) ? content[part]?.text : undefined;
  if (typeof text === 'string') {
    return text;
  }
  if (text && typeof (text as { value?: unknown }).value === 'string') {
    return (text as { value: string }).value;
  }
  return message.text ?? '';
}

export function makeMermaidDoc(
  container: SelectionContainer,
  source: string,
  svg: Element | null,
  version = 1,
): MermaidDoc {
  return { type: 'mermaid', container, version, source, diagramType: diagramTypeOf(source), svg };
}

export const mermaidSelectable: Selectable<MermaidDoc> & DocLoader<MermaidDoc> = {
  type: 'mermaid',
  ops: ['relabel', 'restyle', 'replace', 'add', 'remove', 'connect'],

  elements(doc) {
    const structured = STRUCTURED_TYPES.has(doc.diagramType) ? structuredElements(doc) : [];
    return structured.length > 0 ? structured : lineElements(doc);
  },

  hitTest(doc, point: HitPoint) {
    const path = point.target?.closest?.(`[${SEL_PATH_ATTR}]`)?.getAttribute(SEL_PATH_ATTR);
    return path ? refOf(doc, path) : null;
  },

  describe(doc, target, detail: DescribeDetail): DescribedElement {
    const [kindWord, ...rest] = target.path.split('/');
    const id = rest.join('/');
    if (kindWord === 'line') {
      const line = Number(id);
      const text = doc.source.split('\n')[line - 1]?.trim() ?? '';
      return {
        ref: target,
        kind: 'span',
        label: text,
        ...(detail === 'source' ? { excerpt: [[line, text] as [number, string]] } : {}),
      };
    }
    const element = mermaidSelectable.elements(doc).find((one) => one.ref.path === target.path);
    const connects = element?.rels?.connects;
    return {
      ref: target,
      kind: element?.kind ?? (kindWord as DescribedElement['kind']),
      label: element?.label ?? sourceLabels(doc.source, doc.diagramType).get(id) ?? id,
      ...(connects ? { detail: `(${connects[0]} -> ${connects[1]})` } : {}),
      ...(detail === 'source' ? { excerpt: linesNaming(doc.source, connects ?? [id]) } : {}),
    };
  },

  heading(doc) {
    const name = diagramTitleOf(doc.source) ?? doc.diagramType;
    return { name, title: `mermaid "${name}" (${doc.diagramType})` };
  },

  reanchor(target, _oldDoc, newDoc) {
    if (target.path.startsWith('line/')) {
      const line = findLine(newDoc.source, target.selector);
      return line == null ? 'stale' : lineRef(newDoc, line, newDoc.source.split('\n'));
    }
    const id = target.path.split('/').slice(1).join('/');
    const present = newDoc.svg
      ? mermaidSelectable.elements(newDoc).some((element) => element.ref.path === target.path)
      : wordRe(id).test(newDoc.source);
    return present ? { ...target, version: newDoc.version } : 'stale';
  },

  fromMessages(container, messages) {
    if (!('message' in container)) {
      return null;
    }
    const message = messages.find((one) => one.messageId === container.message);
    const source = message
      ? mermaidFence(partText(message, container.part), container.block ?? 0)
      : null;
    return source == null ? null : makeMermaidDoc(container, source, null);
  },
};
