/**
 * SVG as a selectable type: the drawable elements of an ```svg fence, addressed `node/<id>`
 * (`label/<id>` for text), and the edits the type takes. Everything works on a standard DOM
 * Document, so the page passes its DOMParser and the server passes jsdom's; no SVG library.
 */

import type { ContentVersion } from './selection';

export const SVG_SELECTION_TYPE = 'svg';

/** What an SVG accepts from `selection_edit`. */
export const SVG_OPS = ['restyle', 'relabel', 'move', 'resize', 'remove', 'replace'] as const;

/** The elements a person can point at. Groups count: a `<g>` moves as one. */
export const SVG_DRAWABLE = [
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'image',
  'use',
] as const;

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ATTRS = [
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'font-weight',
  'font-size',
  'font-style',
  'color',
];

export interface SvgParser {
  parse: (source: string) => Document;
  serialize: (node: Node) => string;
}

export interface SvgElementInfo {
  path: string;
  kind: 'node' | 'label';
  label: string;
  tag: string;
  element: Element;
}

/** The `block`-th svg fence in a message's text. */
export function svgFence(text: string, block: number): string | null {
  const fences = [...text.matchAll(/```svg[^\n]*\n([\s\S]*?)```/g)];
  return fences[block]?.[1]?.replace(/\n$/, '') ?? null;
}

/** The root `<svg>` of a parsed source, or null when the source is not SVG. */
export function svgRoot(doc: Document): Element | null {
  const root = doc.documentElement;
  if (!root || root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length > 0) {
    return null;
  }
  return root;
}

const idOk = (id: string) => /^[A-Za-z_][\w.:-]{0,63}$/.test(id);

/**
 * Every drawable element in document order. An element's id is its own `id` when it has a
 * usable one, else `n<index>` by position, which holds while nothing is inserted before it.
 */
export function svgElements(doc: Document): SvgElementInfo[] {
  const root = svgRoot(doc);
  if (!root) {
    return [];
  }
  const out: SvgElementInfo[] = [];
  let index = 0;
  const walk = (parent: Element) => {
    for (const el of Array.from(parent.children)) {
      const tag = el.localName;
      if ((SVG_DRAWABLE as readonly string[]).includes(tag)) {
        const own = el.getAttribute('id') ?? '';
        const id = idOk(own) ? own : `n${index}`;
        index += 1;
        const text = tag === 'text' ? (el.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
        const title = Array.from(el.children).find((child) => child.localName === 'title');
        const label = text || title?.textContent?.trim() || (idOk(own) ? own : `${tag} ${id}`);
        out.push({
          path: `${tag === 'text' ? 'label' : 'node'}/${id}`,
          kind: tag === 'text' ? 'label' : 'node',
          label: label.slice(0, 80),
          tag,
          element: el,
        });
      }
      if (tag !== 'text' && tag !== 'defs' && tag !== 'clipPath' && tag !== 'mask') {
        walk(el);
      }
    }
  };
  walk(root);
  return out;
}

export function findSvgElement(doc: Document, path: string): SvgElementInfo | null {
  return svgElements(doc).find((one) => one.path === path) ?? null;
}

/** Two numbers from `"dx,dy"`, `"dx dy"` or one number for both. */
function pair(text: string | undefined): [number, number] | null {
  const nums = (text ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
  if (nums.length === 0 || nums.length > 2 || nums.some((n) => !Number.isFinite(n))) {
    return null;
  }
  return [nums[0], nums[1] ?? nums[0]];
}

const round = (n: number) => Math.round(n * 1000) / 1000;

function prependTransform(el: Element, transform: string) {
  const old = el.getAttribute('transform');
  el.setAttribute('transform', old ? `${transform} ${old}` : transform);
}

/** Sets a presentation attribute and drops the same property from an inline style. */
function setStyle(el: Element, key: string, value: string) {
  el.setAttribute(key, value);
  const style = el.getAttribute('style');
  if (style) {
    const kept = style
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part && part.split(':')[0].trim() !== key)
      .join('; ');
    if (kept) {
      el.setAttribute('style', kept);
    } else {
      el.removeAttribute('style');
    }
  }
}

/** Scales an element by `sx`, `sy`: its own size attributes when it has them, else a transform. */
function scaleElement(el: Element, sx: number, sy: number) {
  const num = (name: string) => Number(el.getAttribute(name));
  const has = (...names: string[]) =>
    names.every((name) => Number.isFinite(num(name)) && el.hasAttribute(name));
  const tag = el.localName;
  if ((tag === 'rect' || tag === 'image') && has('width', 'height')) {
    el.setAttribute('width', String(round(num('width') * sx)));
    el.setAttribute('height', String(round(num('height') * sy)));
  } else if (tag === 'circle' && has('r') && sx === sy) {
    el.setAttribute('r', String(round(num('r') * sx)));
  } else if (tag === 'ellipse' && has('rx', 'ry')) {
    el.setAttribute('rx', String(round(num('rx') * sx)));
    el.setAttribute('ry', String(round(num('ry') * sy)));
  } else {
    prependTransform(el, `scale(${round(sx)} ${round(sy)})`);
  }
}

export interface SvgEdit {
  op: string;
  path?: string;
  text?: string;
  style?: Record<string, string | undefined>;
}

/**
 * Applies edits to an SVG source. `move` takes `text: "dx,dy"`, `resize` takes `text: "s"` or
 * `"sx,sy"`, `relabel` replaces a text element's words, `replace` swaps an element for the
 * markup in `text` (or the whole SVG without a path). Throws on an edit that cannot apply.
 */
export function applySvgEdits(
  source: string,
  edits: SvgEdit[],
  parser: SvgParser,
): { source: string; changed: string[] } {
  let doc = parser.parse(source);
  if (!svgRoot(doc)) {
    throw new Error('the source is not an SVG document');
  }
  const changed: string[] = [];
  for (const edit of edits) {
    if (edit.op === 'replace' && !edit.path) {
      const next = parser.parse(edit.text ?? '');
      if (!svgRoot(next)) {
        throw new Error('replace needs a whole <svg> document');
      }
      doc = next;
      changed.push('*');
      continue;
    }
    const found = edit.path ? findSvgElement(doc, edit.path) : null;
    if (!found) {
      throw new Error(`${edit.path ?? 'no path'} is not an element of this SVG`);
    }
    const el = found.element;
    switch (edit.op) {
      case 'restyle': {
        const entries = Object.entries(edit.style ?? {}).filter(
          (entry): entry is [string, string] =>
            typeof entry[1] === 'string' && STYLE_ATTRS.includes(entry[0]),
        );
        if (entries.length === 0) {
          throw new Error('restyle needs style keys: fill, stroke, stroke-width, ...');
        }
        entries.forEach(([key, value]) => setStyle(el, key, value));
        break;
      }
      case 'relabel': {
        if (found.tag !== 'text') {
          throw new Error(`${edit.path} is a ${found.tag}; relabel takes a text element`);
        }
        const spans = Array.from(el.children).filter((child) => child.localName === 'tspan');
        if (spans.length > 0) {
          spans[0].textContent = edit.text ?? '';
          spans.slice(1).forEach((span) => span.remove());
        } else {
          el.textContent = edit.text ?? '';
        }
        break;
      }
      case 'move': {
        const d = pair(edit.text);
        if (!d) {
          throw new Error('move needs text "dx,dy"');
        }
        prependTransform(el, `translate(${round(d[0])} ${round(d[1])})`);
        break;
      }
      case 'resize': {
        const s = pair(edit.text);
        if (!s || s[0] <= 0 || s[1] <= 0) {
          throw new Error('resize needs text "s" or "sx,sy", above 0');
        }
        scaleElement(el, s[0], s[1]);
        break;
      }
      case 'remove':
        el.remove();
        break;
      case 'replace': {
        const wrapped = parser.parse(`<svg xmlns="${SVG_NS}">${edit.text ?? ''}</svg>`);
        const root = svgRoot(wrapped);
        if (!root || root.children.length === 0) {
          throw new Error('replace needs SVG markup for the element');
        }
        const parent = el.parentNode;
        for (const child of Array.from(root.children)) {
          parent?.insertBefore(doc.importNode(child, true), el);
        }
        el.remove();
        break;
      }
      default:
        throw new Error(`svg does not support ${edit.op}`);
    }
    changed.push(edit.path as string);
  }
  return { source: parser.serialize(doc), changed: [...new Set(changed)] };
}

/** A short description of one element for the model: its tag, label and own attributes. */
export function describeSvgElement(source: string, path: string, parser: SvgParser) {
  const doc = parser.parse(source);
  const found = findSvgElement(doc, path);
  if (!found) {
    return null;
  }
  const markup = parser
    .serialize(found.element)
    .replace(/ xmlns="[^"]*"/, '')
    .replace(/\s+/g, ' ')
    .slice(0, 400);
  return { kind: found.kind, label: found.label, excerpt: [[1, markup]] as [number, string][] };
}

/** A ref survives a new version when its path still names an element; otherwise it is stale. */
export function reanchorSvgPath(source: string, path: string, parser: SvgParser): boolean {
  return findSvgElement(parser.parse(source), path) != null;
}

/** `title` or the first text element: what the chip and the model call the drawing. */
export function svgHeading(source: string, parser: SvgParser): { name: string; title: string } {
  const doc = parser.parse(source);
  const root = svgRoot(doc);
  const title = root
    ? Array.from(root.children)
        .find((child) => child.localName === 'title')
        ?.textContent?.trim()
    : '';
  const name = (title || 'drawing').slice(0, 60);
  return { name, title: `svg "${name}"` };
}

/** The versions after v1 a message keeps of its `block`-th svg fence in `part`. */
export function svgVersionsOf(metadata: unknown, part: number, block = 0): ContentVersion[] {
  const all = (metadata as { svgVersions?: Record<string, { versions?: unknown }> } | null)
    ?.svgVersions;
  const versions = all?.[`${part}:${block}`]?.versions;
  return Array.isArray(versions) ? (versions as ContentVersion[]) : [];
}
