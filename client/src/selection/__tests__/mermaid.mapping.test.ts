/**
 * The one real unknown of selection on mermaid: rendered SVG ids map back to the SOURCE ids and
 * labels, per diagram type (S1, S2). Types with no source ids in the drawing select by line.
 */
import {
  diagramTitleOf,
  diagramTypeOf,
  makeMermaidDoc,
  mapMermaidSvg,
  mermaidFence,
  mermaidSelectable,
  sourceLabels,
} from '../adapters/mermaid';
import { fixture } from '../testkit/fixtures';

const container = { message: 'msg-1', part: 0, block: 0 };
const PREFIX = 'mermaid-diagram-1700000000000-abc12';

const mapped = (name: string) => {
  const { source, svg } = fixture(name, PREFIX);
  return mermaidSelectable
    .elements(makeMermaidDoc(container, source, svg))
    .map((element) => [
      element.ref.path,
      element.kind,
      element.label,
      element.rels?.connects?.join('->') ?? '',
    ]);
};

describe('mermaid svg ids map back to source ids', () => {
  it('flowchart: nodes, the subgraph and edges with their ends and labels', () => {
    expect(mapped('flowchart')).toEqual([
      ['node/A', 'node', 'Login', ''],
      ['node/B', 'node', 'Check', ''],
      ['node/C', 'node', 'Home', ''],
      ['node/S1', 'node', 'Auth', ''],
      ['edge/L_A_B_0', 'edge', 'ok', 'A->B'],
      ['edge/L_B_C_0', 'edge', 'yes', 'B->C'],
      ['edge/L_B_A_0', 'edge', 'no', 'B->A'],
    ]);
  });

  it('class: classes and the relation between them', () => {
    expect(mapped('class')).toEqual([
      ['node/Animal', 'node', expect.stringContaining('Animal'), ''],
      ['node/Duck', 'node', 'Duck', ''],
      ['edge/id_Animal_Duck_1', 'edge', 'inherits', 'Animal->Duck'],
    ]);
  });

  it('state: states without the start and end markers, transitions by index', () => {
    const rows = mapped('state');
    expect(rows.filter((row) => row[1] === 'node').map((row) => row[0])).toEqual([
      'node/Idle',
      'node/Running',
    ]);
    expect(rows.filter((row) => row[1] === 'edge').map((row) => [row[0], row[2]])).toEqual([
      ['edge/edge0', 'edge0'],
      ['edge/edge1', 'start'],
      ['edge/edge2', 'stop'],
      ['edge/edge3', 'edge3'],
    ]);
  });

  it('er: entities by name and relationships with both ends', () => {
    expect(mapped('er')).toEqual([
      ['node/CUSTOMER', 'node', 'CUSTOMER', ''],
      ['node/ORDER', 'node', 'ORDER', ''],
      ['node/LINE_ITEM', 'node', 'LINE_ITEM', ''],
      ['edge/id_entity-CUSTOMER-0_entity-ORDER-1_0', 'edge', 'places', 'CUSTOMER->ORDER'],
      ['edge/id_entity-ORDER-1_entity-LINE_ITEM-2_1', 'edge', 'contains', 'ORDER->LINE_ITEM'],
    ]);
  });

  it('sequence: participants by source id with their alias, messages with sender and receiver', () => {
    const rows = mapped('sequence');
    expect(rows).toEqual(
      expect.arrayContaining([
        ['node/Alice', 'node', 'Alice', ''],
        ['node/Bob', 'node', 'Server', ''],
        ['edge/i0', 'edge', 'Hello', 'Alice->Bob'],
        ['edge/i1', 'edge', 'Hi back', 'Bob->Alice'],
        ['label/i2', 'label', 'thinks', ''],
      ]),
    );
  });

  it('gantt: tasks by their source id and name', () => {
    expect(mapped('gantt')).toEqual([
      ['node/a1', 'node', 'Design', ''],
      ['node/a2', 'node', 'Code', ''],
    ]);
  });

  it.each(['pie', 'mindmap', 'journey', 'gitgraph', 'timeline'])(
    '%s has no source ids in its drawing and falls back to source lines',
    (name) => {
      const rows = mapped(name);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row[0].startsWith('line/') && row[1] === 'span')).toBe(true);
    },
  );

  it('ignores the root id, whatever the chat named the drawing', () => {
    const a = fixture('flowchart', 'one-1').svg;
    const b = fixture('flowchart', 'mermaid-diagram-9-x-y').svg;
    expect(mapMermaidSvg(a).map((e) => e.path)).toEqual(mapMermaidSvg(b).map((e) => e.path));
  });
});

describe('mermaid source reading', () => {
  it('reads the type, the title and the labels from the source', () => {
    expect(diagramTypeOf('---\ntitle: login flow\n---\nflowchart LR\nA-->B')).toBe('flowchart');
    expect(diagramTypeOf('%% note\nstateDiagram-v2\n')).toBe('state');
    expect(diagramTitleOf('---\ntitle: "login flow"\n---\nflowchart LR')).toBe('login flow');
    expect(diagramTitleOf('gantt\n  title Plan\n')).toBe('Plan');
    const labels = sourceLabels(
      'flowchart TD\n  A(["Start here"]) --> B((Round))\n  B -->|x| C{{Hex}}\n  D[/Slant/]',
      'flowchart',
    );
    expect([...labels]).toEqual([
      ['A', 'Start here'],
      ['B', 'Round'],
      ['C', 'Hex'],
      ['D', 'Slant'],
    ]);
  });

  it('finds the n-th mermaid fence of a message part', () => {
    const text = 'a\n```mermaid\ngraph TD\nA-->B\n```\nb\n```mermaid\npie\n"x":1\n```\n';
    expect(mermaidFence(text, 0)).toBe('graph TD\nA-->B');
    expect(mermaidFence(text, 1)).toBe('pie\n"x":1');
    expect(mermaidFence(text, 2)).toBeNull();
  });

  it('loads a diagram that is not on screen from the conversation messages', () => {
    const doc = mermaidSelectable.fromMessages!({ message: 'm2', part: 1, block: 0 }, [
      {
        messageId: 'm2',
        content: [
          { type: 'text', text: 'none here' },
          { type: 'text', text: 'see\n```mermaid\nflowchart TD\n  A[Login] --> B\n```' },
        ],
      } as never,
    ]);
    expect(doc?.source).toBe('flowchart TD\n  A[Login] --> B');
    expect(
      mermaidSelectable.describe(doc!, { ...doc!, path: 'node/A' } as never, 'ids').label,
    ).toBe('Login');
  });
});

describe('line spans re-anchor by their quote (S2, S11)', () => {
  it('follows a line that moved and goes stale when it is gone or ambiguous', () => {
    const doc = makeMermaidDoc(container, 'pie\n  "Dogs" : 386\n  "Cats" : 85', null);
    const cats = mermaidSelectable.elements(doc).find((e) => e.label.includes('Cats'))!;
    expect(cats.ref.path).toBe('line/3');
    const moved = makeMermaidDoc(
      container,
      'pie\n  title Pets\n  "Dogs" : 386\n  "Cats" : 85',
      null,
    );
    expect(mermaidSelectable.reanchor(cats.ref, doc, moved)).toMatchObject({ path: 'line/4' });
    const gone = makeMermaidDoc(container, 'pie\n  "Dogs" : 386', null);
    expect(mermaidSelectable.reanchor(cats.ref, doc, gone)).toBe('stale');
    const twice = makeMermaidDoc(container, 'pie\n  "Cats" : 85\n  x\n  "Cats" : 85', null);
    expect(mermaidSelectable.reanchor(cats.ref, doc, twice)).toBe('stale');
  });
});
