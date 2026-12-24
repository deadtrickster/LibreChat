import { visit, SKIP } from 'unist-util-visit';
import type { Node, Parent } from 'unist';

/** `[cite:<book>.<page>.<chunk>]`, as kb_search's tool description asks the model to write it. */
export const CITE_RE = /\[cite:([A-Za-z0-9_-]+\.(?:\d+|-)\.[a-z][A-Za-z0-9_.\-/]*)\]/g;
/** A fact-check answer opens with its verdict in brackets. */
export const VERDICT_RE = /^\s*\[(SUPPORTED|CONTRADICTED|PARTIAL|NOT COVERED)\]\s*/;
export const VERDICTS = ['SUPPORTED', 'CONTRADICTED', 'PARTIAL', 'NOT COVERED'] as const;
export type Verdict = (typeof VERDICTS)[number];

type TextNode = Node & { value: string };
type ElementNode = Node & {
  data: { hName: string; hProperties: Record<string, string> };
  children: TextNode[];
};

const element = (hName: string, props: Record<string, string>, text: string): ElementNode => ({
  type: hName,
  data: { hName, hProperties: props },
  children: [{ type: 'text', value: text } as TextNode],
});

/** Splits one text node into text, `library-cite` chips and, at a paragraph's start, a verdict. */
export function splitLibraryText(value: string, atParagraphStart: boolean): Node[] {
  const out: Node[] = [];
  let rest = value;
  if (atParagraphStart) {
    const m = VERDICT_RE.exec(rest);
    if (m) {
      out.push(element('library-verdict', { verdict: m[1] }, m[1]));
      rest = rest.slice(m[0].length);
    }
  }
  let last = 0;
  CITE_RE.lastIndex = 0;
  for (let m = CITE_RE.exec(rest); m; m = CITE_RE.exec(rest)) {
    if (m.index > last) {
      out.push({ type: 'text', value: rest.slice(last, m.index) } as TextNode);
    }
    out.push(element('library-cite', { cite: m[1] }, m[1]));
    last = m.index + m[0].length;
  }
  if (last < rest.length) {
    out.push({ type: 'text', value: rest.slice(last) } as TextNode);
  }
  return out;
}

type DirectiveNode = Node & {
  name?: string;
  attributes?: Record<string, unknown>;
  children?: Node[];
};

/** remark-directive reads the `:b1` of `[cite:b1.12...]` as a text directive, and the artifact
 *  plugin puts it back as a separate text node. Where a paragraph holds a cite, bare directives
 *  become text again and neighbouring text nodes are joined, so the cite is whole. */
function rejoinCites(parent: Parent) {
  const kids = parent.children as Node[];
  const hasCite = kids.some((k) => k.type === 'text' && (k as TextNode).value.includes('[cite'));
  if (!hasCite || kids.length < 2) {
    return;
  }
  const out: Node[] = [];
  for (const k of kids) {
    const d = k as DirectiveNode;
    const bare =
      k.type === 'textDirective' &&
      !(d.children && d.children.length) &&
      !(d.attributes && Object.keys(d.attributes).length);
    const node = bare ? ({ type: 'text', value: `:${d.name ?? ''}` } as TextNode) : k;
    const prev = out[out.length - 1];
    if (node.type === 'text' && prev?.type === 'text') {
      (prev as TextNode).value += (node as TextNode).value;
    } else {
      out.push(node.type === 'text' && !bare ? { ...node } : node);
    }
  }
  parent.children = out as Parent['children'];
}

/** Library citations and verdicts out of plain markdown text; code is left alone. */
export function remarkLibrary() {
  return (tree: Node) => {
    visit(tree, (node: Node) => {
      if (Array.isArray((node as Parent).children)) {
        rejoinCites(node as Parent);
      }
    });
    visit(tree, 'text', (node: Node, index: number | undefined, parent: Parent | undefined) => {
      if (!parent || index == null) {
        return;
      }
      const value = (node as TextNode).value;
      const atStart = parent.type === 'paragraph' && index === 0;
      if (!value.includes('[cite:') && !(atStart && VERDICT_RE.test(value))) {
        return;
      }
      const parts = splitLibraryText(value, atStart);
      parent.children.splice(index, 1, ...(parts as Parent['children']));
      return [SKIP, index + parts.length];
    });
  };
}

export default remarkLibrary;
