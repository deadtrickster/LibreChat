import {
  MermaidEditError,
  applyMermaidEdits,
  describeMermaidElement,
  mermaidChanged,
  parseFlowchart,
  reanchorMermaidRef,
  sequenceStatements,
} from './mermaidSource';
import type { ElementRef } from './selection';

const LOGIN = [
  'flowchart TD',
  '  A[Login] -->|ok| B{Check password}',
  '  B -->|yes| C[Home]',
  '  B -.->|no| R[Retry]',
  '  R --> A',
].join('\n');

const HANDSHAKE = [
  'sequenceDiagram',
  '  participant Client',
  '  participant Auth',
  '  Client->>Auth: token',
  '  Auth-->>Client: session',
  '  Note right of Auth: checks the token',
  '  Client->>Auth: refresh',
].join('\n');

const ref = (path: string, extra: Partial<ElementRef> = {}): ElementRef => ({
  type: 'mermaid',
  container: { message: 'm1', part: 0, block: 0 },
  version: 1,
  path,
  ...extra,
});

describe('parseFlowchart', () => {
  it('reads nodes with their labels and edges with the ids the drawing gives them', () => {
    const chart = parseFlowchart(LOGIN);
    expect([...chart.nodes.keys()]).toEqual(['A', 'B', 'C', 'R']);
    expect(chart.nodes.get('B')?.label).toBe('Check password');
    expect(chart.edges.map((edge) => edge.path)).toEqual([
      'edge/L_A_B_0',
      'edge/L_B_C_0',
      'edge/L_B_R_0',
      'edge/L_R_A_0',
    ]);
    expect(chart.edges[2].link.label).toBe('no');
  });

  it('reads chains, & groups and worded links', () => {
    const chart = parseFlowchart('graph LR\n  A --> B & C -- go --> D\n  A --> B');
    expect(chart.edges.map((edge) => edge.path)).toEqual([
      'edge/L_A_B_0',
      'edge/L_A_C_0',
      'edge/L_B_D_0',
      'edge/L_C_D_0',
      'edge/L_A_B_1',
    ]);
    expect(chart.edges[2].link.label).toBe('go');
  });
});

describe('sequenceStatements', () => {
  it('numbers messages and notes as the drawing does', () => {
    expect(sequenceStatements(HANDSHAKE).map((one) => [one.id, one.kind, one.text])).toEqual([
      ['i0', 'edge', 'token'],
      ['i1', 'edge', 'session'],
      ['i2', 'label', 'checks the token'],
      ['i3', 'edge', 'refresh'],
    ]);
  });
});

describe('applyMermaidEdits per op', () => {
  it('restyle adds a style line for a node, and merges into an existing one', () => {
    const once = applyMermaidEdits(
      LOGIN,
      [{ op: 'restyle', path: 'node/B', style: { fill: '#f66', 'font-weight': 'bold' } }],
      ['node/B'],
    );
    expect(once.source.split('\n').pop()).toBe('  style B fill:#f66,font-weight:bold');
    expect(once.changed).toEqual(['node/B']);
    expect(once.also).toEqual([]);
    const twice = applyMermaidEdits(
      once.source,
      [{ op: 'restyle', path: 'node/B', style: { 'font-size': '22px' } }],
      ['node/B'],
    );
    expect(twice.source.split('\n').pop()).toBe(
      '  style B fill:#f66,font-weight:bold,font-size:22px',
    );
  });

  it('restyle on an edge writes linkStyle by the edge index', () => {
    const out = applyMermaidEdits(
      LOGIN,
      [{ op: 'restyle', path: 'edge/L_B_R_0', style: { stroke: 'red' } }],
      ['edge/L_B_R_0'],
    );
    expect(out.source).toContain('  linkStyle 2 stroke:red');
    expect(out.changed).toEqual(['edge/L_B_R_0']);
  });

  it('relabel rewrites a node label in place, and labels a bare node', () => {
    const out = applyMermaidEdits(
      LOGIN,
      [{ op: 'relabel', path: 'node/C', text: 'Dashboard' }],
      ['node/C'],
    );
    expect(out.source).toContain('B -->|yes| C[Dashboard]');
    const bare = applyMermaidEdits(
      'graph TD\n  X --> Y',
      [{ op: 'relabel', path: 'node/Y', text: 'Why (now)?' }],
      ['node/Y'],
    );
    expect(bare.source).toBe('graph TD\n  X --> Y["Why (now)?"]');
  });

  it('relabel on an edge replaces its label or adds one', () => {
    const out = applyMermaidEdits(
      LOGIN,
      [{ op: 'relabel', path: 'edge/L_R_A_0', text: 'again' }],
      ['edge/L_R_A_0'],
    );
    expect(out.source).toContain('R -->|again| A');
  });

  it('remove drops a node with its edges and keeps the other shapes', () => {
    const out = applyMermaidEdits(LOGIN, [{ op: 'remove', path: 'node/R' }], ['node/R']);
    expect(out.source).not.toMatch(/\bR\b/);
    expect(out.source).toContain('A[Login] -->|ok| B{Check password}');
    expect(out.changed.sort()).toEqual(['edge/L_B_R_0', 'edge/L_R_A_0', 'node/R']);
    expect(out.also.map((one) => one.path).sort()).toEqual(['edge/L_B_R_0', 'edge/L_R_A_0']);
  });

  it('remove of one edge in a chain keeps the rest of the chain', () => {
    const out = applyMermaidEdits(
      'graph LR\n  A[a] --> B[b] --> C[c]',
      [{ op: 'remove', path: 'edge/L_A_B_0' }],
      ['edge/L_A_B_0'],
    );
    expect(out.source).toBe('graph LR\n  B[b] --> C[c]\n  A[a]');
  });

  it('connect and add append statements and count what they create as their own', () => {
    const out = applyMermaidEdits(
      LOGIN,
      [{ op: 'connect', from: 'node/C', to: 'node/A', label: 'logout' }],
      ['node/C'],
    );
    expect(out.source.split('\n').pop()).toBe('  C -->|logout| A');
    expect(out.also).toEqual([]);
    const added = applyMermaidEdits(LOGIN, [{ op: 'add', text: 'C --> L[Log]' }], ['node/C']);
    expect(added.source.split('\n').pop()).toBe('  C --> L[Log]');
    expect(added.also).toEqual([]);
  });

  it('replace swaps two sequence messages for four, and the rest stays byte for byte', () => {
    const out = applyMermaidEdits(
      HANDSHAKE,
      [
        { op: 'replace', path: 'edge/i0', text: 'Client->>Gateway: token\nGateway->>Auth: token' },
        {
          op: 'replace',
          path: 'edge/i1',
          text: 'Auth-->>Gateway: session\nGateway-->>Client: session',
        },
      ],
      ['edge/i0', 'edge/i1'],
    );
    expect(out.source).toBe(
      [
        'sequenceDiagram',
        '  participant Client',
        '  participant Auth',
        '  Client->>Gateway: token',
        '  Gateway->>Auth: token',
        '  Auth-->>Gateway: session',
        '  Gateway-->>Client: session',
        '  Note right of Auth: checks the token',
        '  Client->>Auth: refresh',
      ].join('\n'),
    );
    expect(out.also).toEqual([]);
  });

  it('replace on lines of a type the server reads only by line', () => {
    const pie = 'pie title Pets\n  "Dogs" : 386\n  "Cats" : 85';
    const out = applyMermaidEdits(
      pie,
      [{ op: 'replace', path: 'line/3', text: '"Cats" : 120' }],
      ['line/3'],
    );
    expect(out.source).toBe('pie title Pets\n  "Dogs" : 386\n  "Cats" : 120');
    expect(out.also).toEqual([]);
  });

  it('refuses an op mermaid does not declare, by name', () => {
    expect(() => applyMermaidEdits(LOGIN, [{ op: 'move', path: 'node/B' }], ['node/B'])).toThrow(
      'mermaid does not support move; it supports relabel, restyle, replace, add, remove, connect',
    );
  });

  it('refuses restyle where the type has no styles, and an unknown node', () => {
    expect(() =>
      applyMermaidEdits(
        HANDSHAKE,
        [{ op: 'restyle', path: 'edge/i0', style: { fill: 'red' } }],
        [],
      ),
    ).toThrow(MermaidEditError);
    expect(() =>
      applyMermaidEdits(LOGIN, [{ op: 'restyle', path: 'node/Z', style: { fill: 'red' } }], []),
    ).toThrow('no node node/Z in the diagram');
  });
});

describe('also changed', () => {
  it('names elements the edit touched outside the selection', () => {
    const out = applyMermaidEdits(
      LOGIN,
      [
        { op: 'restyle', path: 'node/B', style: { fill: 'red' } },
        { op: 'restyle', path: 'node/R', style: { fill: 'red' } },
      ],
      ['node/B'],
    );
    expect(out.changed.sort()).toEqual(['node/B', 'node/R']);
    expect(out.also).toEqual([{ path: 'node/R', label: 'Retry' }]);
  });

  it('a sequence edit of an unselected message is outside', () => {
    const out = applyMermaidEdits(
      HANDSHAKE,
      [
        { op: 'replace', path: 'edge/i0', text: 'Client->>Gateway: token' },
        { op: 'relabel', path: 'edge/i3', text: 'renew' },
      ],
      ['edge/i0'],
    );
    expect(out.also.map((one) => one.label).sort()).toEqual(['refresh', 'renew']);
  });

  it('mermaidChanged compares line types by line', () => {
    expect(mermaidChanged('pie\n  "a" : 1\n  "b" : 2', 'pie\n  "a" : 1\n  "b" : 3')).toEqual([
      'line/3',
    ]);
  });
});

describe('element descriptions and re-anchoring', () => {
  it('describes a node with its source lines, and an edge with its ends', () => {
    expect(describeMermaidElement(LOGIN, ref('node/B'))).toEqual({
      kind: 'node',
      label: 'Check password',
      excerpt: [
        [2, 'A[Login] -->|ok| B{Check password}'],
        [3, 'B -->|yes| C[Home]'],
        [4, 'B -.->|no| R[Retry]'],
      ],
    });
    expect(describeMermaidElement(LOGIN, ref('edge/L_B_R_0'))).toMatchObject({
      kind: 'edge',
      label: 'no',
      detail: '(B -> R)',
    });
    expect(describeMermaidElement(LOGIN, ref('node/Gone'))).toBeNull();
  });

  it('describes a sequence message by its statement, and a stale line as gone', () => {
    expect(describeMermaidElement(HANDSHAKE, ref('edge/i3'), 'refresh')).toMatchObject({
      kind: 'edge',
      label: 'refresh',
      excerpt: [[7, 'Client->>Auth: refresh']],
    });
    const quote = ref('line/2', {
      selector: { type: 'TextQuoteSelector', exact: '  "Dogs" : 386' },
    });
    expect(describeMermaidElement('pie\n  "Dogs" : 386', quote)).not.toBeNull();
    expect(describeMermaidElement('pie\n  "Dogs" : 400', quote)).toBeNull();
  });

  it('keeps a node that survived, follows a moved message by its words, and marks the rest stale', () => {
    expect(reanchorMermaidRef(ref('node/B'), LOGIN, 2)).toMatchObject({
      path: 'node/B',
      version: 2,
    });
    expect(reanchorMermaidRef(ref('node/Q'), LOGIN, 2)).toBe('stale');
    const moved = HANDSHAKE.replace(
      '  Client->>Auth: token',
      '  Client->>Auth: hello\n  Client->>Auth: token',
    );
    expect(reanchorMermaidRef(ref('edge/i0'), moved, 2, 'token')).toMatchObject({
      path: 'edge/i1',
    });
    expect(reanchorMermaidRef(ref('edge/i0'), moved, 2, 'gone')).toBe('stale');
  });
});
