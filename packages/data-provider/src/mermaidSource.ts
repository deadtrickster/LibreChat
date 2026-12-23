/**
 * Mermaid source as a selectable type, without a drawing: what the server needs to describe a
 * selected element, check that it still exists, apply an edit and say what an edit changed. The
 * chat client maps its rendered SVG onto the same element paths.
 */
import { outsideSelection, undeclaredOps } from './selection';
import type { ContentVersion, ElementRef, SelectionEditOp, SelectionKind } from './selection';

export const MERMAID_OPS = ['relabel', 'restyle', 'replace', 'add', 'remove', 'connect'] as const;

/** The source's lines and the index of the first one after any `---` front matter. */
export function bodyLines(source: string): { lines: string[]; start: number } {
  const lines = source.split('\n');
  let start = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    start = end > 0 ? end + 1 : 0;
  }
  return { lines, start };
}

const HEADERS: [RegExp, string][] = [
  [/^(graph|flowchart)\b/, 'flowchart'],
  [/^sequenceDiagram\b/, 'sequence'],
  [/^classDiagram(-v2)?\b/, 'class'],
  [/^stateDiagram(-v2)?\b/, 'state'],
  [/^erDiagram\b/, 'er'],
  [/^gantt\b/, 'gantt'],
];

/** The index of the header line (`flowchart TD`, `sequenceDiagram`), or -1. */
function headerIndex(lines: string[], start: number): number {
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line && !line.startsWith('%%')) {
      return i;
    }
  }
  return -1;
}

/** The diagram type from its header line: `flowchart`, `sequence`, ... or the header word. */
export function diagramTypeOf(source: string): string {
  const { lines, start } = bodyLines(source);
  const at = headerIndex(lines, start);
  if (at < 0) {
    return 'unknown';
  }
  const line = lines[at].trim();
  for (const [re, name] of HEADERS) {
    if (re.test(line)) {
      return name;
    }
  }
  return line.split(/\s+/)[0];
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

/** The name chips use and the heading the block gives a diagram. */
export function mermaidHeading(source: string): { name: string; title: string } {
  const type = diagramTypeOf(source);
  const name = diagramTitleOf(source) ?? type;
  return { name, title: `mermaid "${name}" (${type})` };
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

/** The `block`-th mermaid fence in a message's text. */
export function mermaidFence(text: string, block: number): string | null {
  const fences = [...text.matchAll(/```mermaid[^\n]*\n([\s\S]*?)```/g)];
  return fences[block]?.[1]?.replace(/\n$/, '') ?? null;
}

/** The text of one content part of a stored message, or the message's text. */
export function messagePartText(
  message: { text?: string | null; content?: unknown } | null | undefined,
  part: number,
): string {
  const content = message?.content as { text?: unknown }[] | undefined;
  const text = Array.isArray(content) ? content[part]?.text : undefined;
  if (typeof text === 'string') {
    return text;
  }
  if (text && typeof (text as { value?: unknown }).value === 'string') {
    return (text as { value: string }).value;
  }
  return message?.text ?? '';
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const idWordRe = (id: string) => new RegExp(`(^|[^\\w-])${escapeRe(id)}($|[^\\w-])`);

/** Source lines naming every one of `ids`, 1-based, at most `max`. */
export function linesNaming(source: string, ids: string[], max = 3): [number, string][] {
  const res = ids.map(idWordRe);
  const out: [number, string][] = [];
  source.split('\n').forEach((line, i) => {
    if (out.length < max && res.every((re) => re.test(line))) {
      out.push([i + 1, line.trim()]);
    }
  });
  return out;
}

/* ---------- flowcharts ---------- */

const SHAPES: [string, string][] = [
  ['(((', ')))'],
  ['((', '))'],
  ['([', '])'],
  ['[[', ']]'],
  ['[(', ')]'],
  ['{{', '}}'],
  ['[/', '/]'],
  ['[\\', '\\]'],
  ['[/', '\\]'],
  ['[\\', '/]'],
  ['[', ']'],
  ['(', ')'],
  ['{', '}'],
  ['>', ']'],
];

interface NodeToken {
  id: string;
  /** The token as written, shape and label included. */
  raw: string;
  label?: string;
  /** Offsets of the label inside the line, when it has one. */
  labelAt?: [number, number];
  /** Offsets of the whole token inside the line. */
  at: [number, number];
}

interface LinkToken {
  raw: string;
  label?: string;
  labelAt?: [number, number];
  at: [number, number];
}

interface Statement {
  line: number;
  groups: NodeToken[][];
  links: LinkToken[];
}

export interface FlowEdge {
  path: string;
  from: string;
  to: string;
  k: number;
  /** Position among every link of the chart: what `linkStyle` counts. */
  index: number;
  line: number;
  link: LinkToken;
  fromTok: NodeToken;
  toTok: NodeToken;
}

export interface FlowNode {
  id: string;
  label?: string;
  cluster?: boolean;
  line: number;
  token?: NodeToken;
}

export interface Flowchart {
  lines: string[];
  nodes: Map<string, FlowNode>;
  edges: FlowEdge[];
  statements: Statement[];
  styles: Map<string, { line: number; props: [string, string][] }>;
  linkStyles: Map<number, { line: number; props: [string, string][] }>;
  classes: Map<string, string[]>;
}

const NON_STATEMENT = /^\s*(%%|classDef\b|class\b|style\b|linkStyle\b|click\b|direction\b|end\b)/;
const ID_RE = /^[A-Za-z0-9_][\w-]*/;

function readNode(text: string, pos: number): NodeToken | null {
  const rest = text.slice(pos);
  const idMatch = ID_RE.exec(rest);
  if (!idMatch) {
    return null;
  }
  const id = idMatch[0];
  const end = pos + id.length;
  const after = text.slice(end);
  for (const [open, close] of SHAPES) {
    if (!after.startsWith(open)) {
      continue;
    }
    const from = end + open.length;
    const quoted = text[from] === '"';
    const closeAt = quoted ? text.indexOf(`"${close}`, from + 1) + 1 : text.indexOf(close, from);
    if (closeAt <= 0 || closeAt < from) {
      continue;
    }
    const raw = text.slice(pos, closeAt + close.length);
    return {
      id,
      raw,
      label: unquote(text.slice(from, closeAt)),
      labelAt: [from, closeAt],
      at: [pos, closeAt + close.length],
    };
  }
  return { id, raw: id, at: [pos, end] };
}

const LINK_TEXT_RE = /^(<?)(--|==|-\.)\s+(?![->=.|])(.+?)\s*(-{2,}|={2,}|\.-+)(>|o|x)?/;
const LINK_RE = /^(<|o|x)?(-{2,}|={2,}|-\.+-|~~~)(>|o|x)?/;

function readLink(text: string, pos: number): LinkToken | null {
  const rest = text.slice(pos);
  const worded = LINK_TEXT_RE.exec(rest);
  if (worded && !/^(-{2,}|={2,})>/.test(rest)) {
    const labelStart = pos + rest.indexOf(worded[3], worded[1].length + worded[2].length);
    return {
      raw: worded[0],
      label: worded[3].trim(),
      labelAt: [labelStart, labelStart + worded[3].length],
      at: [pos, pos + worded[0].length],
    };
  }
  const plain = LINK_RE.exec(rest);
  if (!plain) {
    return null;
  }
  const end = pos + plain[0].length;
  const piped = /^\s*\|([^|]*)\|/.exec(text.slice(end));
  if (piped) {
    const labelStart = end + piped[0].indexOf('|') + 1;
    const link: LinkToken = {
      raw: text.slice(pos, end + piped[0].length),
      label: piped[1].trim(),
      labelAt: [labelStart, labelStart + piped[1].length],
      at: [pos, end + piped[0].length],
    };
    return link;
  }
  return { raw: plain[0], at: [pos, end] };
}

/** One statement `A[x] --> B & C -->|y| D`, or null when the text is not one. */
function readStatement(text: string, line: number, offset: number): Statement | null {
  const skip = (p: number) => {
    while (p < text.length && /\s/.test(text[p])) {
      p++;
    }
    return p;
  };
  const readGroup = (p: number): [NodeToken[], number] | null => {
    const group: NodeToken[] = [];
    let at = skip(p);
    for (;;) {
      const node = readNode(text, at);
      if (!node) {
        return null;
      }
      group.push(node);
      at = skip(node.at[1]);
      if (text[at] !== '&') {
        return [group, at];
      }
      at = skip(at + 1);
    }
  };
  const first = readGroup(offset);
  if (!first) {
    return null;
  }
  const groups = [first[0]];
  const links: LinkToken[] = [];
  let at = first[1];
  while (at < text.length) {
    const link = readLink(text, at);
    if (!link) {
      return null;
    }
    const next = readGroup(link.at[1]);
    if (!next) {
      return null;
    }
    links.push(link);
    groups.push(next[0]);
    at = next[1];
  }
  return { line, groups, links };
}

const styleProps = (text: string): [string, string][] =>
  text
    .split(',')
    .map((pair) => pair.split(':').map((part) => part.trim()))
    .filter((pair) => pair.length === 2 && pair[0] && pair[1]) as [string, string][];

/** A flowchart read statement by statement. Lines it cannot read are left alone. */
export function parseFlowchart(source: string): Flowchart {
  const { lines, start } = bodyLines(source);
  const header = headerIndex(lines, start);
  const chart: Flowchart = {
    lines,
    nodes: new Map(),
    edges: [],
    statements: [],
    styles: new Map(),
    linkStyles: new Map(),
    classes: new Map(),
  };
  const pairs = new Map<string, number>();
  const addNode = (token: NodeToken, line: number) => {
    const known = chart.nodes.get(token.id);
    if (!known) {
      chart.nodes.set(token.id, { id: token.id, label: token.label, line, token });
    } else if (known.label == null && token.label != null) {
      chart.nodes.set(token.id, { ...known, label: token.label, line, token });
    }
  };
  for (let i = header + 1; i < lines.length; i++) {
    const raw = lines[i];
    const text = raw.replace(/;\s*$/, '');
    const trimmed = text.trim();
    if (!trimmed) {
      continue;
    }
    const style = /^\s*style\s+([\w-]+)\s+(.+)$/.exec(text);
    if (style) {
      chart.styles.set(style[1], { line: i, props: styleProps(style[2]) });
      continue;
    }
    const linkStyle = /^\s*linkStyle\s+([\d,\s]+?)\s+(.+)$/.exec(text);
    if (linkStyle) {
      for (const index of linkStyle[1].split(',').map((n) => Number(n.trim()))) {
        chart.linkStyles.set(index, { line: i, props: styleProps(linkStyle[2]) });
      }
      continue;
    }
    const classLine = /^\s*class\s+([\w,\s-]+?)\s+([\w-]+)\s*$/.exec(text);
    if (classLine) {
      for (const id of classLine[1].split(',').map((n) => n.trim())) {
        chart.classes.set(id, [...(chart.classes.get(id) ?? []), classLine[2]]);
      }
      continue;
    }
    const sub = /^\s*subgraph\s+([\w-]+)\s*(?:\[(.*?)\])?\s*$/.exec(text);
    if (sub) {
      chart.nodes.set(sub[1], {
        id: sub[1],
        label: sub[2] != null ? unquote(sub[2]) : undefined,
        cluster: true,
        line: i,
      });
      continue;
    }
    if (NON_STATEMENT.test(text) || /^\s*subgraph\b/.test(text)) {
      continue;
    }
    const statement = readStatement(text, i, text.length - text.trimStart().length);
    if (!statement) {
      continue;
    }
    chart.statements.push(statement);
    statement.groups.forEach((group) => group.forEach((token) => addNode(token, i)));
    statement.links.forEach((link, n) => {
      for (const fromTok of statement.groups[n]) {
        for (const toTok of statement.groups[n + 1]) {
          const pair = `${fromTok.id}\u0000${toTok.id}`;
          const k = pairs.get(pair) ?? 0;
          pairs.set(pair, k + 1);
          chart.edges.push({
            path: `edge/L_${fromTok.id}_${toTok.id}_${k}`,
            from: fromTok.id,
            to: toTok.id,
            k,
            index: chart.edges.length,
            line: i,
            link,
            fromTok,
            toTok,
          });
        }
      }
    });
  }
  return chart;
}

/** The edge an `edge/<data-id>` path names: `L_A_B_0`, `id_A_B_0`, `L-A-B-0`. */
export function findFlowEdge(chart: Flowchart, path: string): FlowEdge | null {
  const body = path.replace(/^edge\//, '');
  const exact = chart.edges.find((edge) => edge.path === `edge/${body}`);
  if (exact) {
    return exact;
  }
  const norm = (text: string) => text.replace(/^(L|id)[_-]/, '').replace(/-/g, '_');
  const wanted = norm(body);
  return chart.edges.find((edge) => norm(edge.path.slice('edge/'.length)) === wanted) ?? null;
}

/* ---------- sequence diagrams ---------- */

const SEQ_ARROW =
  /^\s*([\w-]+)\s*(-{1,2}>>|-{1,2}>|-{1,2}x|-{1,2}\)|<<-{1,2}>>)\s*([+-]?)\s*([\w-]+)\s*:\s*(.*)$/;
const SEQ_BLOCK =
  /^\s*(loop|alt|else|opt|par|and|critical|option|break|rect|end|activate|deactivate)\b/;

export interface SequenceStatement {
  /** The id mermaid gives it: `i<n>`. */
  id: string;
  line: number;
  kind: 'edge' | 'label' | 'block';
  text: string;
  from?: string;
  to?: string;
}

/** The statements a sequence diagram numbers `i0`, `i1`, ... in its drawing. */
export function sequenceStatements(source: string): SequenceStatement[] {
  const { lines, start } = bodyLines(source);
  const header = headerIndex(lines, start);
  const out: SequenceStatement[] = [];
  let n = 0;
  for (let i = header + 1; i < lines.length; i++) {
    const text = lines[i];
    const arrow = SEQ_ARROW.exec(text);
    if (arrow) {
      out.push({
        id: `i${n}`,
        line: i,
        kind: 'edge',
        text: arrow[5].trim(),
        from: arrow[1],
        to: arrow[4],
      });
      n += arrow[3] ? 2 : 1;
      continue;
    }
    const note = /^\s*note\s+(?:left of|right of|over)\s+[^:]+:\s*(.*)$/i.exec(text);
    if (note) {
      out.push({ id: `i${n}`, line: i, kind: 'label', text: note[1].trim() });
      n += 1;
      continue;
    }
    if (SEQ_BLOCK.test(text)) {
      out.push({ id: `i${n}`, line: i, kind: 'block', text: text.trim() });
      n += 1;
    }
  }
  return out;
}

/* ---------- elements, described and compared ---------- */

export interface MermaidSourceElement {
  path: string;
  kind: SelectionKind;
  label: string;
  /** What decides whether an edit changed it. */
  signature: string;
  /** 0-based source lines that define it. */
  lines: number[];
  connects?: [string, string];
}

/** Every element the source defines, by path, for the diagram types the server reads. */
export function mermaidSourceElements(source: string): Map<string, MermaidSourceElement> {
  const type = diagramTypeOf(source);
  const out = new Map<string, MermaidSourceElement>();
  if (type === 'flowchart') {
    const chart = parseFlowchart(source);
    const styleOf = (props?: [string, string][]) =>
      (props ?? []).map(([key, value]) => `${key}:${value}`).join(',');
    for (const node of chart.nodes.values()) {
      out.set(`node/${node.id}`, {
        path: `node/${node.id}`,
        kind: 'node',
        label: node.label ?? node.id,
        signature: [
          node.label ?? '',
          node.token?.raw ?? '',
          styleOf(chart.styles.get(node.id)?.props),
          (chart.classes.get(node.id) ?? []).join(','),
        ].join('|'),
        lines: [node.line, ...(chart.styles.has(node.id) ? [chart.styles.get(node.id)!.line] : [])],
      });
    }
    for (const edge of chart.edges) {
      out.set(edge.path, {
        path: edge.path,
        kind: 'edge',
        label: edge.link.label ?? `${edge.from} -> ${edge.to}`,
        signature: [edge.link.raw, styleOf(chart.linkStyles.get(edge.index)?.props)].join('|'),
        lines: [edge.line],
        connects: [edge.from, edge.to],
      });
    }
    return out;
  }
  if (type === 'sequence') {
    for (const statement of sequenceStatements(source)) {
      if (statement.kind === 'block') {
        continue;
      }
      const path = `${statement.kind}/${statement.id}`;
      out.set(path, {
        path,
        kind: statement.kind,
        label: statement.text,
        signature: source.split('\n')[statement.line].trim(),
        lines: [statement.line],
        ...(statement.from && statement.to
          ? { connects: [statement.from, statement.to] as [string, string] }
          : {}),
      });
    }
    return out;
  }
  const { lines, start } = bodyLines(source);
  const header = headerIndex(lines, start);
  lines.forEach((raw, i) => {
    const text = raw.trim();
    if (i <= header || !text || text.startsWith('%%')) {
      return;
    }
    out.set(`line/${i + 1}`, {
      path: `line/${i + 1}`,
      kind: 'span',
      label: text,
      signature: text,
      lines: [i],
    });
  });
  return out;
}

/** The 0-based source line a line-like path stands for, if it has one. */
function lineOfPath(source: string, path: string, label?: string): number | null {
  const line = /^line\/(\d+)$/.exec(path);
  if (line) {
    const n = Number(line[1]) - 1;
    return n >= 0 && n < source.split('\n').length ? n : null;
  }
  if (diagramTypeOf(source) === 'sequence') {
    const id = /^(?:edge|label)\/(i\d+)$/.exec(path)?.[1];
    const statements = sequenceStatements(source);
    const byId = statements.find((one) => one.id === id);
    if (byId && (label == null || byId.text === label)) {
      return byId.line;
    }
    const byLabel = label != null ? statements.filter((one) => one.text === label) : [];
    return byLabel.length === 1 ? byLabel[0].line : (byId?.line ?? null);
  }
  return null;
}

/** An element of this source as the selection block shows it, or null when it is gone. */
export function describeMermaidElement(
  source: string,
  ref: ElementRef,
  storedLabel?: string,
): { kind: SelectionKind; label: string; detail?: string; excerpt: [number, string][] } | null {
  const elements = mermaidSourceElements(source);
  const lines = source.split('\n');
  const type = diagramTypeOf(source);
  if (type === 'flowchart' && ref.path.startsWith('edge/')) {
    const edge = findFlowEdge(parseFlowchart(source), ref.path);
    if (!edge) {
      return null;
    }
    return {
      kind: 'edge',
      label: edge.link.label ?? storedLabel ?? '',
      detail: `(${edge.from} -> ${edge.to})`,
      excerpt: [[edge.line + 1, lines[edge.line].trim()]],
    };
  }
  const known = elements.get(ref.path);
  const quote = ref.selector?.type === 'TextQuoteSelector' ? ref.selector : null;
  if (known?.kind === 'span' && quote && quote.exact !== lines[known.lines[0]]) {
    return null;
  }
  if (known && type !== 'sequence') {
    const id = ref.path.split('/').slice(1).join('/');
    return {
      kind: known.kind,
      label: known.label,
      ...(known.connects ? { detail: `(${known.connects[0]} -> ${known.connects[1]})` } : {}),
      excerpt:
        known.kind === 'span' ? [[known.lines[0] + 1, known.label]] : linesNaming(source, [id]),
    };
  }
  const line = lineOfPath(source, ref.path, storedLabel);
  if (line != null) {
    if (
      ref.path.startsWith('line/') &&
      ref.selector?.type === 'TextQuoteSelector' &&
      ref.selector.exact !== lines[line]
    ) {
      return null;
    }
    const element = elements.get(ref.path);
    return {
      kind: element?.kind ?? 'span',
      label: element?.label ?? lines[line].trim(),
      ...(element?.connects
        ? { detail: `(${element.connects[0]} -> ${element.connects[1]})` }
        : {}),
      excerpt: [[line + 1, lines[line].trim()]],
    };
  }
  /* Ids a drawing names that the source alone cannot place (state, class, er, gantt). */
  const id = ref.path.split('/').slice(1).join('/');
  if (/^(node|edge|label)\//.test(ref.path) && idWordRe(id).test(source)) {
    const labels = sourceLabels(source, type);
    return {
      kind: ref.path.split('/')[0] as SelectionKind,
      label: labels.get(id) ?? storedLabel ?? id,
      excerpt: linesNaming(source, [id]),
    };
  }
  return null;
}

/** The same element in a newer source, or `stale`. */
export function reanchorMermaidRef(
  ref: ElementRef,
  newSource: string,
  newVersion: number,
  storedLabel?: string,
): ElementRef | 'stale' {
  const type = diagramTypeOf(newSource);
  const lines = newSource.split('\n');
  if (ref.path.startsWith('line/')) {
    const quote = ref.selector?.type === 'TextQuoteSelector' ? ref.selector : null;
    if (!quote) {
      return 'stale';
    }
    const hits = lines.flatMap((line, i) => (line === quote.exact ? [i] : []));
    if (hits.length !== 1) {
      return 'stale';
    }
    const i = hits[0];
    return {
      ...ref,
      version: newVersion,
      path: `line/${i + 1}`,
      selector: {
        type: 'TextQuoteSelector',
        exact: lines[i],
        prefix: (lines[i - 1] ?? '').slice(-32),
        suffix: (lines[i + 1] ?? '').slice(0, 32),
      },
    };
  }
  if (type === 'sequence' && /^(edge|label)\/i\d+$/.test(ref.path)) {
    const kind = ref.path.split('/')[0];
    const hits = sequenceStatements(newSource).filter(
      (one) => one.kind === kind && storedLabel != null && one.text === storedLabel,
    );
    return hits.length === 1
      ? { ...ref, version: newVersion, path: `${kind}/${hits[0].id}` }
      : 'stale';
  }
  if (type === 'flowchart' && ref.path.startsWith('edge/')) {
    const edge = findFlowEdge(parseFlowchart(newSource), ref.path);
    return edge ? { ...ref, version: newVersion } : 'stale';
  }
  const id = ref.path.split('/').slice(1).join('/');
  if (type === 'flowchart') {
    return parseFlowchart(newSource).nodes.has(id) ? { ...ref, version: newVersion } : 'stale';
  }
  return idWordRe(id).test(newSource) ? { ...ref, version: newVersion } : 'stale';
}

/* ---------- edits ---------- */

export class MermaidEditError extends Error {}

const fail = (message: string): never => {
  throw new MermaidEditError(message);
};

const indentOf = (lines: string[], header: number): string => {
  const sample = lines.slice(header + 1).find((line) => line.trim());
  return sample ? (/^\s*/.exec(sample)?.[0] ?? '  ') : '  ';
};

const flowLabel = (text: string) => {
  const clean = text.replace(/\n/g, ' ').replace(/"/g, '#quot;').trim();
  return /[^\w .,!?'-]/.test(clean) ? `"${clean}"` : clean;
};

const pathId = (path: string) => path.split('/').slice(1).join('/');

function nodeIdOf(chart: Flowchart, ref: string | undefined): string {
  const id = ref?.startsWith('node/') ? pathId(ref) : ref;
  if (!id || !chart.nodes.has(id)) {
    fail(`no node ${ref ?? '(none)'} in the diagram`);
  }
  return id as string;
}

function mergeStyle(existing: [string, string][], style: Record<string, string>) {
  const merged = new Map(existing);
  for (const [key, value] of Object.entries(style)) {
    merged.set(key, value);
  }
  return [...merged].map(([key, value]) => `${key}:${value}`).join(',');
}

/** Rewrites statements without the dropped edges, keeping every other edge and node shape. */
function dropEdges(
  chart: Flowchart,
  lines: string[],
  dropped: Set<FlowEdge>,
  droppedNode?: string,
) {
  const byLine = new Map<number, FlowEdge[]>();
  for (const edge of chart.edges) {
    byLine.set(edge.line, [...(byLine.get(edge.line) ?? []), edge]);
  }
  const touched = new Set<number>();
  for (const edge of dropped) {
    touched.add(edge.line);
  }
  if (droppedNode) {
    for (const statement of chart.statements) {
      if (statement.groups.some((group) => group.some((token) => token.id === droppedNode))) {
        touched.add(statement.line);
      }
    }
  }
  const defined = new Set<string>();
  const elsewhere = new Set<string>();
  for (const statement of chart.statements) {
    if (!touched.has(statement.line)) {
      statement.groups.forEach((group) => group.forEach((token) => elsewhere.add(token.id)));
    }
  }
  const out = new Map<number, string[]>();
  for (const statement of chart.statements) {
    if (!touched.has(statement.line)) {
      continue;
    }
    const indent = /^\s*/.exec(lines[statement.line])?.[0] ?? '';
    const kept: string[] = [];
    const seen = new Set<string>();
    for (const edge of byLine.get(statement.line) ?? []) {
      if (dropped.has(edge) || edge.from === droppedNode || edge.to === droppedNode) {
        continue;
      }
      const from = defined.has(edge.from) ? edge.from : edge.fromTok.raw;
      const to = defined.has(edge.to) ? edge.to : edge.toTok.raw;
      [edge.fromTok, edge.toTok].forEach(
        (token) => token.raw !== token.id && defined.add(token.id),
      );
      seen.add(edge.from);
      seen.add(edge.to);
      kept.push(`${indent}${from} ${edge.link.raw} ${to}`);
    }
    /* A node whose shape was written only here keeps it on a line of its own. */
    for (const group of statement.groups) {
      for (const token of group) {
        const shaped = token.raw !== token.id && !defined.has(token.id);
        if (
          token.id !== droppedNode &&
          !seen.has(token.id) &&
          (shaped || !elsewhere.has(token.id))
        ) {
          defined.add(token.id);
          kept.push(`${indent}${token.raw}`);
        }
      }
    }
    out.set(statement.line, kept);
  }
  return out;
}

function applyFlowchart(source: string, edits: SelectionEditOp[]): string {
  let current = source;
  for (const edit of edits) {
    const chart = parseFlowchart(current);
    const lines = current.split('\n');
    const { start } = bodyLines(current);
    const header = headerIndex(lines, start);
    const indent = indentOf(lines, header);
    switch (edit.op) {
      case 'restyle': {
        const style = edit.style ?? fail('restyle needs style, for example {"fill": "#f00"}');
        if (Object.keys(style).length === 0) {
          fail('restyle needs at least one style key');
        }
        if (edit.path?.startsWith('edge/')) {
          const edge =
            findFlowEdge(chart, edit.path) ?? fail(`no edge ${edit.path} in the diagram`);
          const known = chart.linkStyles.get(edge.index);
          const line = `${indent}linkStyle ${edge.index} ${mergeStyle(known?.props ?? [], style as Record<string, string>)}`;
          if (known && /^\s*linkStyle\s+\d+\s/.test(lines[known.line])) {
            lines[known.line] = line;
          } else {
            lines.push(line);
          }
        } else {
          const id = nodeIdOf(chart, edit.path);
          const known = chart.styles.get(id);
          const line = `${indent}style ${id} ${mergeStyle(known?.props ?? [], style as Record<string, string>)}`;
          if (known) {
            lines[known.line] = line;
          } else {
            lines.push(line);
          }
        }
        break;
      }
      case 'relabel': {
        const text = edit.text ?? edit.label ?? fail('relabel needs text');
        if (edit.path?.startsWith('edge/')) {
          const edge =
            findFlowEdge(chart, edit.path) ?? fail(`no edge ${edit.path} in the diagram`);
          const line = lines[edge.line];
          const { link } = edge;
          const label = text.replace(/[|\n]/g, ' ').trim();
          lines[edge.line] = link.labelAt
            ? line.slice(0, link.labelAt[0]) + label + line.slice(link.labelAt[1])
            : line.slice(0, link.at[1]) + `|${label}|` + line.slice(link.at[1]);
          break;
        }
        const id = nodeIdOf(chart, edit.path);
        const node = chart.nodes.get(id) as FlowNode;
        if (node.cluster) {
          lines[node.line] = lines[node.line].replace(
            /^(\s*subgraph\s+[\w-]+)\s*(\[.*\])?\s*$/,
            `$1 [${flowLabel(text)}]`,
          );
          break;
        }
        const token = node.token as NodeToken;
        const line = lines[node.line];
        lines[node.line] = token.labelAt
          ? line.slice(0, token.labelAt[0]) + flowLabel(text) + line.slice(token.labelAt[1])
          : line.slice(0, token.at[0]) + `${id}[${flowLabel(text)}]` + line.slice(token.at[1]);
        break;
      }
      case 'add': {
        const text = edit.text ?? fail('add needs text: mermaid lines to add');
        const added = text
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
        if (added.length === 0 || added.some((line) => line.startsWith('```'))) {
          fail('add needs mermaid lines, without a fence');
        }
        lines.push(...added.map((line) => `${indent}${line}`));
        break;
      }
      case 'connect': {
        const from = nodeIdOf(chart, edit.from);
        const to = nodeIdOf(chart, edit.to);
        const label = edit.label ?? edit.text;
        lines.push(
          `${indent}${from} -->${label ? `|${label.replace(/[|\n]/g, ' ').trim()}|` : ''} ${to}`,
        );
        break;
      }
      case 'remove': {
        let rewrites: Map<number, string[]>;
        const dropLines = new Set<number>();
        if (edit.path?.startsWith('edge/')) {
          const edge =
            findFlowEdge(chart, edit.path) ?? fail(`no edge ${edit.path} in the diagram`);
          rewrites = dropEdges(chart, lines, new Set([edge]));
          const style = chart.linkStyles.get(edge.index);
          if (style) {
            dropLines.add(style.line);
          }
        } else {
          const id = nodeIdOf(chart, edit.path);
          rewrites = dropEdges(chart, lines, new Set(), id);
          const style = chart.styles.get(id);
          if (style) {
            dropLines.add(style.line);
          }
          lines.forEach((line, i) => {
            if (new RegExp(`^\\s*click\\s+${escapeRe(id)}\\b`).test(line)) {
              dropLines.add(i);
            }
          });
          const node = chart.nodes.get(id) as FlowNode;
          if (node.cluster) {
            dropLines.add(node.line);
            const end = lines.findIndex((line, i) => i > node.line && /^\s*end\s*$/.test(line));
            if (end > 0) {
              dropLines.add(end);
            }
          }
        }
        const next: string[] = [];
        lines.forEach((line, i) => {
          if (dropLines.has(i)) {
            return;
          }
          const rewritten = rewrites.get(i);
          if (rewritten) {
            next.push(...rewritten);
          } else {
            next.push(line);
          }
        });
        current = next.join('\n');
        continue;
      }
      case 'replace': {
        current = replaceLines(current, [edit]);
        continue;
      }
      default:
        fail(`mermaid does not support ${edit.op}`);
    }
    current = lines.join('\n');
  }
  return current;
}

/** Line edits, applied bottom-up so earlier line numbers stay put. */
function replaceLines(source: string, edits: SelectionEditOp[]): string {
  const lines = source.split('\n');
  const { start } = bodyLines(source);
  const header = headerIndex(lines, start);
  const indent = indentOf(lines, header);
  const placed = edits.map((edit) => {
    const path = edit.path ?? '';
    const range = /^line\/(\d+)-(\d+)$/.exec(path);
    let from: number | null;
    let to: number | null;
    if (range) {
      from = Number(range[1]) - 1;
      to = Number(range[2]) - 1;
    } else {
      from = lineOfPath(source, path, edit.label);
      to = from;
    }
    if (from == null || to == null || from <= header || to < from || to >= lines.length) {
      fail(`no line for ${path || '(no path)'} in the diagram`);
    }
    return { edit, from: from as number, to: to as number };
  });
  placed.sort((a, b) => b.from - a.from);
  for (const { edit, from, to } of placed) {
    const own = /^\s*/.exec(lines[from])?.[0] ?? indent;
    const text = edit.text ?? '';
    if (edit.op === 'replace' && text.trim() === '') {
      fail('replace needs text; use remove to delete');
    }
    if (text.includes('```')) {
      fail('the text cannot hold a fence');
    }
    const body = text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `${own}${line}`);
    if (edit.op === 'replace') {
      lines.splice(from, to - from + 1, ...body);
    } else if (edit.op === 'remove') {
      lines.splice(from, to - from + 1);
    } else if (edit.op === 'add') {
      lines.splice(to + 1, 0, ...body);
    }
  }
  return lines.join('\n');
}

const linePlaced = (edit: SelectionEditOp) =>
  edit.op === 'replace' || edit.op === 'remove' || (edit.op === 'add' && !!edit.path);

function applyLines(source: string, edits: SelectionEditOp[]): string {
  const type = diagramTypeOf(source);
  let current = source;
  /* Relabels keep the line count; line edits then resolve against one numbering, bottom-up. */
  const ordered = [
    ...edits.filter((edit) => edit.op === 'relabel'),
    ...edits.filter(linePlaced),
    ...edits.filter((edit) => edit.op !== 'relabel' && !linePlaced(edit)),
  ];
  const batch = ordered.filter(linePlaced);
  let batched = false;
  for (const edit of ordered) {
    if (linePlaced(edit)) {
      if (!batched) {
        current = replaceLines(current, batch);
        batched = true;
      }
      continue;
    }
    switch (edit.op) {
      case 'add': {
        const text = edit.text ?? fail('add needs text: mermaid lines to add');
        const lines = current.split('\n');
        const { start } = bodyLines(current);
        const indent = indentOf(lines, headerIndex(lines, start));
        if (text.includes('```')) {
          fail('the text cannot hold a fence');
        }
        lines.push(
          ...text
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => `${indent}${line}`),
        );
        current = lines.join('\n');
        break;
      }
      case 'relabel': {
        const text = edit.text ?? edit.label ?? fail('relabel needs text');
        const line = lineOfPath(current, edit.path ?? '');
        const lines = current.split('\n');
        if (line == null || !lines[line].includes(':')) {
          fail(
            `relabel needs a message or a note in a sequence diagram; use replace on ${type} lines`,
          );
        }
        const at = lines[line as number].indexOf(':');
        lines[line as number] =
          `${lines[line as number].slice(0, at + 1)} ${text.replace(/\n/g, ' ').trim()}`;
        current = lines.join('\n');
        break;
      }
      case 'connect': {
        if (type !== 'sequence') {
          fail(`connect works on flowcharts and sequence diagrams; use add on ${type} lines`);
        }
        const from = (edit.from ?? fail('connect needs from')).replace(/^node\//, '');
        const to = (edit.to ?? fail('connect needs to')).replace(/^node\//, '');
        const lines = current.split('\n');
        const { start } = bodyLines(current);
        const indent = indentOf(lines, headerIndex(lines, start));
        lines.push(
          `${indent}${from}->>${to}: ${(edit.label ?? edit.text ?? '').replace(/\n/g, ' ')}`,
        );
        current = lines.join('\n');
        break;
      }
      case 'restyle':
        fail(`restyle works on flowchart nodes and edges; use replace on ${type} lines`);
        break;
      default:
        fail(`mermaid does not support ${edit.op}`);
    }
  }
  return current;
}

/** Paths that differ between two sources: added, removed or redefined elements. */
export function mermaidChanged(before: string, after: string): string[] {
  const type = diagramTypeOf(after);
  if (type === 'flowchart' || type === 'sequence') {
    const old = mermaidSourceElements(before);
    const next = mermaidSourceElements(after);
    const changed: string[] = [];
    if (type === 'sequence') {
      /* Statement ids shift when a line is added, so compare by what each one says. */
      const oldSigs = new Map([...old.values()].map((one) => [one.signature, one.path]));
      const newSigs = new Set([...next.values()].map((one) => one.signature));
      for (const one of next.values()) {
        if (!oldSigs.has(one.signature)) {
          changed.push(one.path);
        }
      }
      for (const [signature, path] of oldSigs) {
        if (!newSigs.has(signature)) {
          changed.push(path);
        }
      }
      return [...new Set(changed)];
    }
    for (const [path, element] of next) {
      if (old.get(path)?.signature !== element.signature) {
        changed.push(path);
      }
    }
    for (const path of old.keys()) {
      if (!next.has(path)) {
        changed.push(path);
      }
    }
    return changed;
  }
  return lineDiff(before, after);
}

/** `line/<n>` paths (in the old numbering) of lines an edit replaced or dropped, then added ones. */
function lineDiff(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const dp: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  /* A line added right after a dropped one replaces it; otherwise it follows the line before. */
  let dropped: number | null = null;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
      dropped = null;
    } else if (i < a.length && (j >= b.length || dp[i + 1][j] >= dp[i][j + 1])) {
      out.push(`line/${i + 1}`);
      dropped = i + 1;
      i++;
    } else {
      out.push(`line/${dropped ?? Math.max(1, i)}`);
      j++;
    }
  }
  return [...new Set(out)];
}

export interface MermaidEditResult {
  source: string;
  changed: string[];
  also: { path: string; label: string }[];
}

/**
 * Applies the edits to one version's source. `selected` is what the person had selected in it:
 * changes outside it come back as `also`, shown with Undo, never refused.
 */
export function applyMermaidEdits(
  source: string,
  edits: SelectionEditOp[],
  selected: string[],
): MermaidEditResult {
  const refused = undeclaredOps('mermaid', MERMAID_OPS, edits);
  if (refused) {
    throw new MermaidEditError(refused);
  }
  const type = diagramTypeOf(source);
  const next = type === 'flowchart' ? applyFlowchart(source, edits) : applyLines(source, edits);
  if (next === source) {
    throw new MermaidEditError('the edit changed nothing');
  }
  const changed = mermaidChanged(source, next);
  const before = mermaidSourceElements(source);
  const after = mermaidSourceElements(next);
  const inside = new Set(selected);
  const labelOf = (path: string, old: boolean) =>
    ((old ? before.get(path) : after.get(path)) ?? before.get(path) ?? after.get(path))?.label ??
    path;
  if (type === 'sequence') {
    /* Statement ids shift, so a new statement is inside when an edit of a selected one wrote it. */
    const written = new Set(
      edits
        .filter((edit) => edit.path && inside.has(edit.path))
        .flatMap((edit) => (edit.text ?? '').split('\n').map((line) => line.trim())),
    );
    const oldSigs = new Set([...before.values()].map((one) => one.signature));
    const also: { path: string; label: string }[] = [];
    for (const one of after.values()) {
      if (!oldSigs.has(one.signature) && !written.has(one.signature)) {
        also.push({ path: one.path, label: one.label });
      }
    }
    const newSigs = new Set([...after.values()].map((one) => one.signature));
    for (const one of before.values()) {
      if (!newSigs.has(one.signature) && !inside.has(one.path)) {
        also.push({ path: one.path, label: one.label });
      }
    }
    return { source: next, changed, also };
  }
  if (type === 'flowchart') {
    /* Elements a connect or an add creates are the op's own, not a side effect. */
    for (const edit of edits) {
      if (edit.op === 'connect' || edit.op === 'add') {
        for (const path of after.keys()) {
          if (!before.has(path)) {
            inside.add(path);
          }
        }
      }
    }
  }
  const also = outsideSelection(changed, inside).map((path) => ({
    path,
    label: labelOf(path, type !== 'flowchart'),
  }));
  return { source: next, changed, also };
}

/** Where a message's metadata keeps the versions of one diagram after v1. */
export const mermaidSlot = (part: number, block = 0) => `${part}:${block}`;

/** The stored versions (v2 onwards) of one diagram, from its message's metadata. */
export function mermaidVersionsOf(metadata: unknown, part: number, block = 0): ContentVersion[] {
  const all = (metadata as { mermaidVersions?: Record<string, { versions?: unknown }> } | null)
    ?.mermaidVersions;
  const versions = all?.[mermaidSlot(part, block)]?.versions;
  return Array.isArray(versions) ? (versions as ContentVersion[]) : [];
}
