/**
 * Mermaid against the Selectable contract (S1, S2, S11): one case per diagram type, on drawings
 * the render service made with the chat's mermaid version.
 */
import {
  mermaidSelectable,
  makeMermaidDoc,
  annotateMermaidSvg,
  SEL_PATH_ATTR,
} from '../adapters/mermaid';
import type { MermaidDoc } from '../adapters/mermaid';
import { runSelectableConformance } from '../testkit/conformance';
import type { ConformanceCase } from '../testkit/conformance';
import { fixture } from '../testkit/fixtures';

const container = { message: 'msg-1', part: 0, block: 0 };

const docOf = (name: string): MermaidDoc => {
  const { source, svg } = fixture(name, 'mermaid-diagram-1700000000000-abc12');
  annotateMermaidSvg(svg);
  return makeMermaidDoc(container, source, svg);
};

/** Drops one line from the source and redraws nothing: survivors are judged by the source. */
const withoutLine = (name: string, line: RegExp, path: string) => () => {
  const { source } = fixture(name);
  const next = source
    .split('\n')
    .filter((text) => !line.test(text))
    .join('\n');
  return { doc: makeMermaidDoc(container, next, null), path };
};

const drawnNode = (doc: MermaidDoc, element: { ref: { path: string } }) =>
  doc.svg?.querySelector(`[${SEL_PATH_ATTR}="${element.ref.path}"]`) ?? null;

const structured = (name: string, line: RegExp, path: string): ConformanceCase<MermaidDoc> => ({
  name,
  doc: () => docOf(name),
  drawnNode,
  without: withoutLine(name, line, path),
});

/** Content selected by source line: drops line `n` and expects `line/n` to go stale. */
const lines = (name: string, n: number): ConformanceCase<MermaidDoc> => ({
  name: `${name} (by line)`,
  doc: () => docOf(name),
  without: () => {
    const next = fixture(name)
      .source.split('\n')
      .filter((_text, i) => i !== n - 1)
      .join('\n');
    return { doc: makeMermaidDoc(container, next, null), path: `line/${n}` };
  },
});

runSelectableConformance(mermaidSelectable, [
  structured('flowchart', /subgraph S1|^\s*end$|^\s*C$/, 'node/S1'),
  structured('class', /class Duck|Duck :/, 'node/Duck'),
  structured('state', /Running/, 'node/Running'),
  structured('er', /LINE_ITEM/, 'node/LINE_ITEM'),
  structured('sequence', /participant Bob|Bob/, 'node/Bob'),
  structured('gantt', /Code\s+:a2/, 'node/a2'),
  lines('pie', 3),
  lines('mindmap', 4),
  lines('journey', 4),
  lines('gitgraph', 4),
  lines('timeline', 4),
]);
