/**
 * draw.io as a Selectable. Elements are the mxGraphModel's cells (`cell/<mxCell id>`): vertices
 * are nodes, edges are edges, and a vertex that sits on an edge is that edge's label. The viewer
 * frame tags each drawn cell with its id, so a click resolves by `closest`. Edits are made on the
 * XML, so the result is the same document the editor and the fence hold.
 */
import type {
  DescribedElement,
  SelectionContainer,
  SelectionElement,
  SelectionEntry,
  SelectionKind,
  TMessage,
} from 'librechat-data-provider';
import { SelectionEditError } from '../contract';
import type {
  DescribeDetail,
  HitPoint,
  Selectable,
  SelectableDoc,
  SelectionEdit,
  SelectionOp,
  SelectionShape,
} from '../contract';
import type { DocLoader } from '../registry';

export interface DrawioDoc extends SelectableDoc {
  type: 'drawio';
  /** The document as the fence holds it: an `<mxfile>` or a bare `<mxGraphModel>`. */
  xml: string;
  /** The page's `<mxGraphModel>`; null while a compressed page has not been read. */
  model: Element | null;
  name: string;
}

/** The attribute the viewer frame puts on every drawn cell. */
export const CELL_ID_ATTR = 'data-cell-id';

const DEFAULT_NAMES = /^page-\d+$/i;
const MAX_LABEL = 80;

const parseXml = (xml: string): Document | null => {
  const doc = new DOMParser().parseFromString(xml.trim(), 'application/xml');
  return doc.getElementsByTagName('parsererror').length > 0 ? null : doc;
};

/** The first page's model, when it is stored plain (a compressed page needs the viewer). */
export function modelOf(xml: string): Element | null {
  const doc = parseXml(xml);
  const root = doc?.documentElement;
  if (!root) {
    return null;
  }
  if (root.nodeName === 'mxGraphModel') {
    return root;
  }
  const diagram = root.getElementsByTagName('diagram')[0];
  return diagram?.getElementsByTagName('mxGraphModel')[0] ?? null;
}

/** The first page's name, unless it is drawio's default `Page-1`. */
export function diagramNameOf(xml: string): string | null {
  const match = /<diagram\b[^>]*\bname="([^"]*)"/.exec(xml);
  const name = match?.[1]?.trim();
  return name && !DEFAULT_NAMES.test(name) ? name : null;
}

export function makeDrawioDoc(
  container: SelectionContainer,
  xml: string,
  options: { version?: number; model?: Element | null; name?: string } = {},
): DrawioDoc {
  return {
    type: 'drawio',
    container,
    version: options.version ?? 1,
    xml,
    model: options.model !== undefined ? options.model : modelOf(xml),
    name: options.name || diagramNameOf(xml) || 'diagram',
  };
}

/** One cell: the `<mxCell>`, and the `<object>`/`<UserObject>` wrapper that holds its id. */
interface Cell {
  id: string;
  /** The element carrying the id and the label: the wrapper when there is one. */
  holder: Element;
  cell: Element;
  parent: string | null;
  vertex: boolean;
  edge: boolean;
}

function cellsOf(model: Element): Map<string, Cell> {
  const cells = new Map<string, Cell>();
  for (const cell of Array.from(model.getElementsByTagName('mxCell'))) {
    const wrapper = cell.parentElement;
    const wrapped =
      wrapper != null &&
      !cell.hasAttribute('id') &&
      wrapper.nodeName !== 'root' &&
      wrapper.hasAttribute('id');
    const holder = wrapped ? wrapper : cell;
    const id = holder.getAttribute('id');
    if (!id) {
      continue;
    }
    cells.set(id, {
      id,
      holder,
      cell,
      parent: cell.getAttribute('parent'),
      vertex: cell.getAttribute('vertex') === '1',
      edge: cell.getAttribute('edge') === '1',
    });
  }
  return cells;
}

const decode = (text: string): string => {
  const el = new DOMParser().parseFromString(`<x>${text}</x>`, 'text/html').body;
  return el.textContent ?? '';
};

/** The words a cell shows: its label with any HTML taken off. */
function cellText(cell: Cell): string {
  const raw =
    cell.holder === cell.cell
      ? (cell.cell.getAttribute('value') ?? '')
      : (cell.holder.getAttribute('label') ?? '');
  const html = /(^|;)html=1(;|$)/.test(cell.cell.getAttribute('style') ?? '');
  const text = html ? decode(raw.replace(/<br\s*\/?>|<\/(div|p)>/gi, ' ')) : raw;
  return text.replace(/\s+/g, ' ').trim();
}

export function parseStyle(style: string | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (style ?? '').split(';')) {
    if (!part) {
      continue;
    }
    const at = part.indexOf('=');
    if (at < 0) {
      out.set(part, '');
    } else {
      out.set(part.slice(0, at), part.slice(at + 1));
    }
  }
  return out;
}

export function formatStyle(style: Map<string, string>): string {
  const parts = [...style].map(([key, value]) => (value === '' ? key : `${key}=${value}`));
  return parts.length > 0 ? `${parts.join(';')};` : '';
}

const geometryOf = (cell: Cell): Element | null =>
  Array.from(cell.cell.children).find((child) => child.getAttribute('as') === 'geometry') ?? null;

const num = (el: Element | null, name: string): number => Number(el?.getAttribute(name) ?? 0) || 0;

/** A vertex's top-left in the page, through its containers. */
function absolutePosition(cells: Map<string, Cell>, id: string): [number, number] {
  let x = 0;
  let y = 0;
  let current = cells.get(id);
  const seen = new Set<string>();
  while (current && current.vertex && !seen.has(current.id)) {
    seen.add(current.id);
    const geometry = geometryOf(current);
    x += num(geometry, 'x');
    y += num(geometry, 'y');
    current = current.parent ? cells.get(current.parent) : undefined;
  }
  return [x, y];
}

function kindOf(cells: Map<string, Cell>, cell: Cell): SelectionKind | null {
  if (cell.edge) {
    return 'edge';
  }
  if (!cell.vertex) {
    return null;
  }
  return cell.parent && cells.get(cell.parent)?.edge ? 'label' : 'node';
}

const pathOf = (id: string) => `cell/${id}`;
const idOf = (path: string): string | null => (path.startsWith('cell/') ? path.slice(5) : null);

const clip = (text: string) =>
  text.length <= MAX_LABEL ? text : `${text.slice(0, MAX_LABEL - 1)}…`;

function labelOf(cells: Map<string, Cell>, cell: Cell): string {
  const text = cellText(cell);
  if (text) {
    return clip(text);
  }
  if (cell.edge) {
    const end = (id: string | null) => {
      const other = id ? cells.get(id) : undefined;
      return other ? cellText(other) || other.id : '?';
    };
    return clip(
      `${end(cell.cell.getAttribute('source'))} -> ${end(cell.cell.getAttribute('target'))}`,
    );
  }
  const style = parseStyle(cell.cell.getAttribute('style'));
  const shape = style.get('shape') || [...style.keys()].find((key) => !style.get(key)) || 'shape';
  return `${shape} ${cell.id}`;
}

function elementOf(doc: DrawioDoc, cells: Map<string, Cell>, cell: Cell): SelectionElement | null {
  const kind = kindOf(cells, cell);
  if (!kind) {
    return null;
  }
  const style = parseStyle(cell.cell.getAttribute('style'));
  const geometry = geometryOf(cell);
  const text = cellText(cell);
  const colour = style.get(cell.edge ? 'strokeColor' : 'fillColor');
  const fontStyle = Number(style.get('fontStyle') ?? 0);
  const font = [
    fontStyle & 1 ? 'bold' : '',
    fontStyle & 2 ? 'italic' : '',
    style.get('fontFamily') ?? '',
    style.get('fontSize') ? `${style.get('fontSize')}px` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const props: SelectionElement['props'] = {
    ...(text ? { text } : {}),
    ...(colour ? { colour } : {}),
    ...(font ? { font } : {}),
  };
  if (cell.vertex && geometry && geometry.getAttribute('relative') !== '1') {
    props.position = absolutePosition(cells, cell.id);
    props.size = [num(geometry, 'width'), num(geometry, 'height')];
  }
  const contains = [...cells.values()]
    .filter((other) => other.parent === cell.id && kindOf(cells, other) != null)
    .map((other) => pathOf(other.id));
  const source = cell.cell.getAttribute('source');
  const target = cell.cell.getAttribute('target');
  const rels: SelectionElement['rels'] = {
    ...(contains.length > 0 ? { contains } : {}),
    ...(cell.edge && source && target ? { connects: [pathOf(source), pathOf(target)] } : {}),
  };
  return {
    ref: { type: 'drawio', container: doc.container, version: doc.version, path: pathOf(cell.id) },
    kind,
    label: labelOf(cells, cell),
    props,
    ...(rels.contains || rels.connects ? { rels } : {}),
  };
}

/** The source line that defines a cell, and the cell as one line of XML. */
function excerptOf(doc: DrawioDoc, cell: Cell): [number, string][] {
  const needle = `id="${cell.id}"`;
  const line = doc.xml.split('\n').findIndex((one) => one.includes(needle));
  const text = new XMLSerializer()
    .serializeToString(cell.holder)
    .replace(/\s*xmlns="[^"]*"/g, '')
    .replace(/>\s+</g, '><');
  return [[line >= 0 ? line + 1 : 1, text]];
}

/* ------------------------------------------------------------------------------------------ */
/* Edits                                                                                       */
/* ------------------------------------------------------------------------------------------ */

const DRAWIO_OPS: SelectionOp[] = [
  'relabel',
  'restyle',
  'move',
  'resize',
  'replace',
  'add',
  'remove',
  'connect',
];

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

function needCell(cells: Map<string, Cell>, path: string): Cell {
  const id = idOf(path);
  const cell = id ? cells.get(id) : undefined;
  if (!cell || !(cell.vertex || cell.edge)) {
    throw new SelectionEditError(`no cell ${path} in this version`, 'missing');
  }
  return cell;
}

function ensureGeometry(cell: Cell): Element {
  const existing = geometryOf(cell);
  if (existing) {
    return existing;
  }
  const geometry = cell.cell.ownerDocument.createElement('mxGeometry');
  geometry.setAttribute('as', 'geometry');
  cell.cell.appendChild(geometry);
  return geometry;
}

const setNum = (el: Element, name: string, value: number) =>
  el.setAttribute(name, String(Math.round(value * 100) / 100));

function setLabel(cell: Cell, text: string) {
  const html = /(^|;)html=1(;|$)/.test(cell.cell.getAttribute('style') ?? '');
  const value = html ? escapeHtml(text) : text;
  if (cell.holder === cell.cell) {
    cell.cell.setAttribute('value', value);
  } else {
    cell.holder.setAttribute('label', value);
  }
}

function freshId(cells: Map<string, Cell>, wanted?: unknown): string {
  if (typeof wanted === 'string' && /^[\w.-]{1,64}$/.test(wanted) && !cells.has(wanted)) {
    return wanted;
  }
  let n = cells.size + 1;
  while (cells.has(`sel-${n}`)) {
    n += 1;
  }
  return `sel-${n}`;
}

/** The layer new top-level cells go on: the first child of the root cell. */
function defaultLayer(cells: Map<string, Cell>): string {
  const root = [...cells.values()].find((cell) => !cell.parent);
  const layer = [...cells.values()].find((cell) => root && cell.parent === root.id);
  return layer?.id ?? '1';
}

function reparent(cells: Map<string, Cell>, cell: Cell, parentId: string) {
  if (cell.parent === parentId) {
    return;
  }
  const parent = cells.get(parentId);
  if (!parent) {
    throw new SelectionEditError(`no parent cell/${parentId}`, 'missing');
  }
  for (let at: Cell | undefined = parent; at; at = at.parent ? cells.get(at.parent) : undefined) {
    if (at.id === cell.id) {
      throw new SelectionEditError(`cell/${cell.id} cannot go inside itself`, 'args');
    }
  }
  if (cell.vertex) {
    const [x, y] = absolutePosition(cells, cell.id);
    const [px, py] = parent.vertex ? absolutePosition(cells, parent.id) : [0, 0];
    const geometry = ensureGeometry(cell);
    setNum(geometry, 'x', x - px);
    setNum(geometry, 'y', y - py);
  }
  cell.cell.setAttribute('parent', parentId);
  cell.parent = parentId;
  /* A child is drawn over its container only when it comes after it in the document. */
  const rootEl = cell.holder.parentElement;
  if (rootEl && parent.holder.parentElement === rootEl) {
    rootEl.appendChild(cell.holder);
  }
}

function addCell(model: Element, cells: Map<string, Cell>, args: Record<string, unknown>): Cell {
  const docXml = model.ownerDocument;
  const id = freshId(cells, args.id);
  const isEdge = args.kind === 'edge';
  const el = docXml.createElement('mxCell');
  el.setAttribute('id', id);
  el.setAttribute('value', typeof args.label === 'string' ? args.label : '');
  const defaultStyle = isEdge
    ? 'edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;'
    : 'rounded=0;whiteSpace=wrap;html=1;';
  el.setAttribute('style', typeof args.style === 'string' ? args.style : defaultStyle);
  if (typeof args.label === 'string' && /(^|;)html=1(;|$)/.test(el.getAttribute('style') ?? '')) {
    el.setAttribute('value', escapeHtml(args.label));
  }
  const parentPath = typeof args.parent === 'string' ? args.parent : null;
  const parentId = parentPath ? idOf(parentPath) : defaultLayer(cells);
  if (!parentId || !cells.has(parentId)) {
    throw new SelectionEditError(`no parent ${parentPath}`, 'missing');
  }
  el.setAttribute('parent', parentId);
  const geometry = docXml.createElement('mxGeometry');
  geometry.setAttribute('as', 'geometry');
  if (isEdge) {
    el.setAttribute('edge', '1');
    for (const end of ['source', 'target'] as const) {
      const endPath = args[end];
      const endId = typeof endPath === 'string' ? idOf(endPath) : null;
      if (!endId || !cells.has(endId)) {
        throw new SelectionEditError(`an edge needs an existing ${end}`, 'args');
      }
      el.setAttribute(end, endId);
    }
    geometry.setAttribute('relative', '1');
  } else {
    el.setAttribute('vertex', '1');
    setNum(geometry, 'x', finite(args.x) ?? 0);
    setNum(geometry, 'y', finite(args.y) ?? 0);
    setNum(geometry, 'width', finite(args.width) ?? 120);
    setNum(geometry, 'height', finite(args.height) ?? 60);
  }
  el.appendChild(geometry);
  model.getElementsByTagName('root')[0].appendChild(el);
  const cell: Cell = { id, holder: el, cell: el, parent: parentId, vertex: !isEdge, edge: isEdge };
  cells.set(id, cell);
  return cell;
}

function removeCell(cells: Map<string, Cell>, cell: Cell, changed: Set<string>) {
  for (const other of [...cells.values()]) {
    const attached =
      other.parent === cell.id ||
      other.cell.getAttribute('source') === cell.id ||
      other.cell.getAttribute('target') === cell.id;
    if (attached && cells.has(other.id)) {
      removeCell(cells, other, changed);
    }
  }
  cell.holder.parentElement?.removeChild(cell.holder);
  cells.delete(cell.id);
  changed.add(pathOf(cell.id));
}

function applyOne(
  model: Element,
  cells: Map<string, Cell>,
  edit: SelectionEdit,
  changed: Set<string>,
) {
  const args = edit.args ?? {};
  switch (edit.op) {
    case 'relabel': {
      const cell = needCell(cells, edit.path);
      if (typeof args.text !== 'string') {
        throw new SelectionEditError('relabel needs args.text', 'args');
      }
      setLabel(cell, args.text);
      changed.add(edit.path);
      return;
    }
    case 'restyle': {
      const cell = needCell(cells, edit.path);
      const patch = args.style;
      if (!patch || typeof patch !== 'object') {
        throw new SelectionEditError('restyle needs args.style {key: value | null}', 'args');
      }
      const style = parseStyle(cell.cell.getAttribute('style'));
      for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
        if (!/^[\w.-]+$/.test(key)) {
          throw new SelectionEditError(`bad style key ${key}`, 'args');
        }
        if (value == null) {
          style.delete(key);
        } else {
          style.set(key, String(value).replace(/[;=]/g, ''));
        }
      }
      cell.cell.setAttribute('style', formatStyle(style));
      changed.add(edit.path);
      return;
    }
    case 'move': {
      const cell = needCell(cells, edit.path);
      if (typeof args.parent === 'string') {
        const parentId = idOf(args.parent);
        if (!parentId) {
          throw new SelectionEditError(`bad parent ${args.parent}`, 'args');
        }
        reparent(cells, cell, parentId);
      }
      if (cell.vertex) {
        const geometry = ensureGeometry(cell);
        const dx = finite(args.dx) ?? 0;
        const dy = finite(args.dy) ?? 0;
        const x = finite(args.x);
        const y = finite(args.y);
        setNum(geometry, 'x', (x ?? num(geometry, 'x')) + dx);
        setNum(geometry, 'y', (y ?? num(geometry, 'y')) + dy);
      }
      changed.add(edit.path);
      return;
    }
    case 'resize': {
      const cell = needCell(cells, edit.path);
      if (!cell.vertex) {
        throw new SelectionEditError(`${edit.path} is an edge: it has no size`, 'args');
      }
      const geometry = ensureGeometry(cell);
      const factor = finite(args.factor);
      const width = finite(args.width) ?? num(geometry, 'width') * (factor ?? 1);
      const height = finite(args.height) ?? num(geometry, 'height') * (factor ?? 1);
      if (!(width > 0 && height > 0)) {
        throw new SelectionEditError('resize needs a positive width and height', 'args');
      }
      setNum(geometry, 'width', width);
      setNum(geometry, 'height', height);
      changed.add(edit.path);
      return;
    }
    case 'replace': {
      const cell = needCell(cells, edit.path);
      const fragment = typeof args.xml === 'string' ? parseXml(args.xml)?.documentElement : null;
      if (!fragment || fragment.getAttribute('id') !== cell.id) {
        throw new SelectionEditError(`replace needs args.xml, one cell with id ${cell.id}`, 'args');
      }
      const imported = model.ownerDocument.importNode(fragment, true);
      cell.holder.parentElement?.replaceChild(imported, cell.holder);
      changed.add(edit.path);
      return;
    }
    case 'add': {
      const cell = addCell(model, cells, args);
      changed.add(pathOf(cell.id));
      if (Array.isArray(args.contains)) {
        for (const path of args.contains) {
          const child = needCell(cells, String(path));
          reparent(cells, child, cell.id);
          changed.add(pathOf(child.id));
        }
      }
      return;
    }
    case 'remove': {
      removeCell(cells, needCell(cells, edit.path), changed);
      return;
    }
    case 'connect': {
      needCell(cells, edit.path);
      const cell = addCell(model, cells, { ...args, kind: 'edge', source: edit.path });
      changed.add(pathOf(cell.id));
      return;
    }
    default:
      throw new SelectionEditError(`draw.io does not take op ${String(edit.op)}`, 'op');
  }
}

/** The document with its first page's model swapped for `model`, stored plain. */
function withModel(xml: string, model: Element): string {
  const modelXml = new XMLSerializer().serializeToString(model).replace(/\s*xmlns="[^"]*"/, '');
  const doc = parseXml(xml);
  const root = doc?.documentElement;
  if (!doc || !root || root.nodeName === 'mxGraphModel') {
    return modelXml;
  }
  const diagram = root.getElementsByTagName('diagram')[0];
  if (!diagram) {
    return modelXml;
  }
  while (diagram.firstChild) {
    diagram.removeChild(diagram.firstChild);
  }
  diagram.appendChild(doc.importNode(model, true));
  return new XMLSerializer().serializeToString(doc).replace(/^<\?xml[^>]*\?>\s*/, '');
}

export function applyDrawioEdits(
  doc: DrawioDoc,
  edits: SelectionEdit[],
): { doc: DrawioDoc; changed: string[] } {
  if (!doc.model) {
    throw new SelectionEditError('the diagram has not been read yet', 'invalid');
  }
  const model = doc.model.cloneNode(true) as Element;
  const cells = cellsOf(model);
  const changed = new Set<string>();
  for (const edit of edits) {
    if (!DRAWIO_OPS.includes(edit.op)) {
      throw new SelectionEditError(`draw.io does not take op ${String(edit.op)}`, 'op');
    }
    applyOne(model, cells, edit, changed);
  }
  const xml = withModel(doc.xml, model);
  if (!parseXml(xml)) {
    throw new SelectionEditError('the edit did not produce a loadable diagram', 'invalid');
  }
  return {
    doc: { ...doc, xml, model: modelOf(xml) ?? model, version: doc.version + 1 },
    changed: [...changed],
  };
}

/* ------------------------------------------------------------------------------------------ */
/* What changed between two versions, as the person's own edit line                          */
/* ------------------------------------------------------------------------------------------ */

export interface CellChange {
  path: string;
  label: string;
  what: 'added' | 'removed' | 'moved' | 'resized' | 'relabelled' | 'restyled' | 'reparented';
  detail?: string;
}

const round = (n: number) => Math.round(n * 100) / 100;

export function diffDrawio(before: DrawioDoc, after: DrawioDoc): CellChange[] {
  if (!before.model || !after.model) {
    return [];
  }
  const a = cellsOf(before.model);
  const b = cellsOf(after.model);
  const out: CellChange[] = [];
  const shown = (cells: Map<string, Cell>, cell: Cell) => kindOf(cells, cell) != null;
  for (const cell of b.values()) {
    if (!shown(b, cell)) {
      continue;
    }
    const old = a.get(cell.id);
    const label = labelOf(b, cell);
    const path = pathOf(cell.id);
    if (!old) {
      out.push({ path, label, what: 'added' });
      continue;
    }
    if (old.parent !== cell.parent) {
      const parent = cell.parent ? b.get(cell.parent) : undefined;
      out.push({
        path,
        label,
        what: 'reparented',
        detail: parent?.vertex
          ? `into ${pathOf(parent.id)} "${labelOf(b, parent)}"`
          : 'to the page',
      });
    }
    if (cell.vertex) {
      const [x0, y0] = absolutePosition(a, old.id);
      const [x1, y1] = absolutePosition(b, cell.id);
      if (x0 !== x1 || y0 !== y1) {
        out.push({
          path,
          label,
          what: 'moved',
          detail: `by (${round(x1 - x0)}, ${round(y1 - y0)}) to (${round(x1)}, ${round(y1)})`,
        });
      }
      const g0 = geometryOf(old);
      const g1 = geometryOf(cell);
      const w0 = num(g0, 'width');
      const h0 = num(g0, 'height');
      const w1 = num(g1, 'width');
      const h1 = num(g1, 'height');
      if (w0 !== w1 || h0 !== h1) {
        out.push({ path, label, what: 'resized', detail: `${w0}x${h0} -> ${w1}x${h1}` });
      }
    }
    const t0 = cellText(old);
    const t1 = cellText(cell);
    if (t0 !== t1) {
      out.push({ path, label, what: 'relabelled', detail: `"${clip(t0)}" -> "${clip(t1)}"` });
    }
    const s0 = parseStyle(old.cell.getAttribute('style'));
    const s1 = parseStyle(cell.cell.getAttribute('style'));
    const keys = [...new Set([...s0.keys(), ...s1.keys()])].filter(
      (key) => s0.get(key) !== s1.get(key),
    );
    if (keys.length > 0) {
      out.push({
        path,
        label,
        what: 'restyled',
        detail: keys.map((key) => `${key}=${s1.get(key) ?? '(none)'}`).join(', '),
      });
    }
  }
  for (const cell of a.values()) {
    if (shown(a, cell) && !b.has(cell.id)) {
      out.push({ path: pathOf(cell.id), label: labelOf(a, cell), what: 'removed' });
    }
  }
  return out;
}

const EDIT_LINES = 20;

/** `edited diagram "architecture" v2 -> v3` and one line per changed cell. */
export function drawioEditLine(
  name: string,
  from: number,
  to: number,
  changes: CellChange[],
): string {
  const head = `edited diagram "${name}" v${from} -> v${to}`;
  if (changes.length === 0) {
    return `${head} (saved unchanged)`;
  }
  const lines = changes
    .slice(0, EDIT_LINES)
    .map(
      (change) =>
        `- ${change.what} ${change.path} "${change.label}"${change.detail ? ` ${change.detail}` : ''}`,
    );
  if (changes.length > EDIT_LINES) {
    lines.push(`(${changes.length - EDIT_LINES} more changes)`);
  }
  return [head, ...lines].join('\n');
}

/* ------------------------------------------------------------------------------------------ */
/* Loading from a message                                                                      */
/* ------------------------------------------------------------------------------------------ */

/** The `block`-th drawio fence in a message's text. */
export function drawioFence(text: string, block: number): string | null {
  const fences = [
    ...text.matchAll(/^ {0,3}(`{3,}|~{3,})[ \t]*drawio[ \t]*\n([\s\S]*?)\n {0,3}\1[ \t]*$/gim),
  ];
  return fences[block]?.[2] ?? null;
}

/** Which of a part's drawio fences holds `xml`: the block index a container names. */
export function drawioBlockOf(text: string, xml: string): number {
  const wanted = xml.trim();
  for (let block = 0; ; block++) {
    const fence = drawioFence(text, block);
    if (fence == null) {
      return 0;
    }
    if (fence.trim() === wanted) {
      return block;
    }
  }
}

export function messagePartText(message: TMessage, part: number): string {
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

/* ------------------------------------------------------------------------------------------ */
/* The type                                                                                    */
/* ------------------------------------------------------------------------------------------ */

function inside(shape: SelectionShape, box: [number, number, number, number]): boolean {
  const [x, y, w, h] = box;
  if (shape.kind === 'rect') {
    return (
      x >= shape.x &&
      y >= shape.y &&
      x + w <= shape.x + shape.width &&
      y + h <= shape.y + shape.height
    );
  }
  const corners: [number, number][] = [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ];
  const within = ([px, py]: [number, number]) => {
    let hit = false;
    const points = shape.points;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [xi, yi] = points[i];
      const [xj, yj] = points[j];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
        hit = !hit;
      }
    }
    return hit;
  };
  return corners.every(within);
}

export const drawioSelectable: Selectable<DrawioDoc> & DocLoader<DrawioDoc> = {
  type: 'drawio',
  ops: DRAWIO_OPS,

  elements(doc) {
    if (!doc.model) {
      return [];
    }
    const cells = cellsOf(doc.model);
    return [...cells.values()].flatMap((cell) => {
      const element = elementOf(doc, cells, cell);
      return element ? [element] : [];
    });
  },

  hitTest(doc, point: HitPoint) {
    const id = point.target?.closest?.(`[${CELL_ID_ATTR}]`)?.getAttribute(CELL_ID_ATTR);
    if (!id || !doc.model) {
      return null;
    }
    const cells = cellsOf(doc.model);
    const cell = cells.get(id);
    if (!cell || kindOf(cells, cell) == null) {
      return null;
    }
    return { type: 'drawio', container: doc.container, version: doc.version, path: pathOf(id) };
  },

  inShape(doc, shape) {
    return drawioSelectable
      .elements(doc)
      .filter((element) => {
        const { position, size } = element.props;
        return (
          element.kind === 'node' &&
          position &&
          size &&
          inside(shape, [position[0], position[1], size[0], size[1]])
        );
      })
      .map((element) => element.ref);
  },

  describe(doc, ref, detail: DescribeDetail): DescribedElement {
    const id = idOf(ref.path);
    const cells = doc.model ? cellsOf(doc.model) : new Map<string, Cell>();
    const cell = id ? cells.get(id) : undefined;
    const element = cell ? elementOf(doc, cells, cell) : null;
    if (!cell || !element) {
      return { ref, kind: 'node', label: id ?? ref.path };
    }
    const parts: string[] = [];
    const connects = element.rels?.connects;
    if (connects) {
      parts.push(`(${connects[0]} -> ${connects[1]})`);
    }
    const { position, size, colour } = element.props;
    if (position && size) {
      parts.push(`at (${round(position[0])}, ${round(position[1])}) size ${size[0]}x${size[1]}`);
    }
    if (colour) {
      parts.push(`colour ${colour}`);
    }
    const parent = cell.parent ? cells.get(cell.parent) : undefined;
    if (parent?.vertex) {
      parts.push(`in ${pathOf(parent.id)}`);
    }
    const contains = element.rels?.contains;
    if (contains) {
      parts.push(`holds ${contains.length}`);
    }
    return {
      ref,
      kind: element.kind,
      label: element.label,
      ...(parts.length > 0 ? { detail: parts.join(' ') } : {}),
      ...(detail === 'source' ? { excerpt: excerptOf(doc, cell) } : {}),
    };
  },

  heading(doc) {
    return { name: doc.name, title: `drawio "${doc.name}"` };
  },

  reanchor(ref, _oldDoc, newDoc) {
    const id = idOf(ref.path);
    if (!id || !newDoc.model) {
      return 'stale';
    }
    const cells = cellsOf(newDoc.model);
    const cell = cells.get(id);
    return cell && kindOf(cells, cell) ? { ...ref, version: newDoc.version } : 'stale';
  },

  apply: applyDrawioEdits,

  chip(entries: SelectionEntry[]) {
    const nodes = entries.filter((entry) => entry.kind === 'node').length;
    if (nodes !== entries.length) {
      return null;
    }
    return nodes === 1 ? '1 shape' : `${nodes} shapes`;
  },

  fromMessages(container, messages) {
    if (!('message' in container)) {
      return null;
    }
    const message = messages.find((one) => one.messageId === container.message);
    const xml = message
      ? drawioFence(messagePartText(message, container.part), container.block ?? 0)
      : null;
    return xml == null ? null : makeDrawioDoc(container, xml);
  },
};
