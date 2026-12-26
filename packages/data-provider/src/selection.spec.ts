import {
  appendSelectionBlock,
  buildSelectionBlock,
  chipText,
  containerKey,
  contentKey,
  countKinds,
  elementPath,
  parseElementPath,
  refKey,
  selectionWriteSchema,
  splitSelectionBlocks,
  appendSelectionHint,
  buildSelectionHint,
  contentVersionText,
  outsideSelection,
  selectionEditSchema,
  splitSelectionHint,
  undeclaredOps,
} from './selection';
import type { DescribedGroup, ElementRef } from './selection';

const ref = (path: string, version = 1): ElementRef => ({
  type: 'mermaid',
  container: { message: 'm1', part: 0, block: 0 },
  version,
  path,
});

const loginFlow: DescribedGroup = {
  title: 'mermaid "login flow" (flowchart)',
  name: 'login flow',
  version: 1,
  elements: [
    {
      ref: ref('node/B'),
      kind: 'node',
      label: 'Check password',
      excerpt: [[3, 'A[Login] -->|ok| B{Check password}']],
    },
    {
      ref: ref('edge/L_A_B_0'),
      kind: 'edge',
      label: 'ok',
      detail: '(A -> B)',
      excerpt: [[3, 'A[Login] -->|ok| B{Check password}']],
    },
  ],
};

describe('selection shape (S10, S11)', () => {
  it('keys a ref by its content and path, not its version', () => {
    expect(refKey(ref('node/B', 1))).toBe(refKey(ref('node/B', 2)));
    expect(containerKey('mermaid', { artifact: 'a-1' })).toBe('mermaid:a:a-1');
    expect(containerKey('mermaid', { message: 'm', part: 2 })).toBe('mermaid:m:m:2:0');
  });

  it('accepts refs with W3C selectors and refuses unknown kinds and containers', () => {
    const ok = selectionWriteSchema.safeParse({
      entries: [
        {
          ref: {
            ...ref('line/4-5'),
            selector: {
              type: 'RangeSelector',
              startSelector: { type: 'TextPositionSelector', start: 4, end: 4 },
              endSelector: { type: 'TextPositionSelector', start: 5, end: 5 },
            },
          },
          kind: 'span',
          label: 'lines 4-5',
        },
        {
          ref: {
            type: 'image',
            container: { artifact: 'img-1' },
            version: 1,
            path: 'region/abc',
            selector: {
              type: 'FragmentSelector',
              conformsTo: 'http://www.w3.org/TR/media-frags/',
              value: 'xywh=1,2,3,4',
            },
          },
          kind: 'region',
          label: 'region 8%',
        },
      ],
    });
    expect(ok.success).toBe(true);
    expect(
      selectionWriteSchema.safeParse({ entries: [{ ref: ref('x'), kind: 'blob', label: '' }] })
        .success,
    ).toBe(false);
    expect(
      selectionWriteSchema.safeParse({
        entries: [
          {
            ref: { ...ref('x'), container: { message: 'm', part: 0, extra: 1 } },
            kind: 'node',
            label: '',
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe('element paths (S7, S10)', () => {
  it('reads [<local>/]<kind>/<id>, the id keeping its slashes', () => {
    expect(parseElementPath('node/B')).toEqual({ word: 'node', id: 'B' });
    expect(parseElementPath('line/4')).toEqual({ word: 'line', id: '4' });
    expect(parseElementPath('p1/span/L1-L3')).toEqual({ local: 'p1', word: 'span', id: 'L1-L3' });
    expect(parseElementPath('cell/a/b')).toEqual({ word: 'cell', id: 'a/b' });
    expect(parseElementPath('blob/x')).toBeNull();
    expect(parseElementPath('node')).toBeNull();
    expect(elementPath('span', 'all', 'p2')).toBe('p2/span/all');
  });

  it('keys content by container and local prefix', () => {
    const container = { message: 'm', part: 0 };
    expect(contentKey({ type: 'proposal', container, path: 'p1/span/all' })).toBe(
      'proposal:m:m:0:0/p1',
    );
    expect(contentKey({ type: 'mermaid', container, path: 'node/A' })).toBe('mermaid:m:m:0:0');
  });

  it('refuses a stored path of another form', () => {
    expect(
      selectionWriteSchema.safeParse({ entries: [{ ref: ref('blob/x'), kind: 'node', label: '' }] })
        .success,
    ).toBe(false);
  });
});

describe('chip text (S1, S10)', () => {
  it('counts kinds in first-seen order', () => {
    expect(countKinds(['node', 'edge', 'node'])).toBe('2 nodes, 1 edge');
    expect(chipText(['node'], 'login flow')).toBe('1 node - login flow');
    expect(countKinds(['span', 'span'])).toBe('2 spans');
  });
});

describe('the pushed block (S10)', () => {
  it('names each element by path and label, then the source lines once', () => {
    expect(buildSelectionBlock([loginFlow])).toBe(
      [
        '```selection',
        'selected: 1 node, 1 edge in mermaid "login flow" (flowchart) v1',
        '- node/B "Check password"',
        '- edge/L_A_B_0 "ok" (A -> B)',
        'source:',
        '3: A[Login] -->|ok| B{Check password}',
        '```',
      ].join('\n'),
    );
  });

  it('is empty when nothing is selected', () => {
    expect(buildSelectionBlock([])).toBe('');
    expect(buildSelectionBlock([{ ...loginFlow, elements: [] }])).toBe('');
  });

  it('stays under its character cap and counts what it left out', () => {
    const many: DescribedGroup = {
      ...loginFlow,
      elements: Array.from({ length: 300 }, (_, i) => ({
        ref: ref(`node/N${i}`),
        kind: 'node' as const,
        label: `Step number ${i} of the long flow`,
      })),
    };
    const block = buildSelectionBlock([many]);
    expect(block.length).toBeLessThanOrEqual(2400 + 64);
    expect(block).toMatch(/\(\d+ more not shown\)/);
    const small = buildSelectionBlock([many], { elementsPerGroup: 5 });
    expect(small).toContain('(295 more not shown)');
  });

  it('cannot be closed early by backticks in a label', () => {
    const tricky: DescribedGroup = {
      ...loginFlow,
      elements: [{ ref: ref('node/X'), kind: 'node', label: 'a ```\nb' }],
    };
    const block = buildSelectionBlock([tricky]);
    expect(block.match(/```/g)).toHaveLength(2);
  });

  it('rides after the words and splits back out for the chip under the message', () => {
    const block = buildSelectionBlock([loginFlow]);
    const sent = appendSelectionBlock('make this red  \n', block);
    expect(sent.startsWith('make this red\n\n```selection\n')).toBe(true);
    const parsed = splitSelectionBlocks(sent);
    expect(parsed.text).toBe('make this red');
    expect(parsed.blocks).toHaveLength(1);
    expect(parsed.blocks[0].headings).toEqual([
      '1 node, 1 edge in mermaid "login flow" (flowchart) v1',
    ]);
    expect(splitSelectionBlocks('plain words').blocks).toEqual([]);
    expect(appendSelectionBlock('', block)).toBe(block);
  });
});

describe('the pull hint', () => {
  it('counts what is selected in each piece of content and names the tool', () => {
    const hint = buildSelectionHint([
      { title: 'mermaid "login flow" (flowchart)', kinds: ['node'] },
    ]);
    expect(hint).toBe(
      '[selection: the person has 1 node in mermaid "login flow" (flowchart) selected; call get_selection to read it if the request refers to it]',
    );
    expect(
      buildSelectionHint([
        { title: 'a', kinds: ['node', 'edge'] },
        { title: 'b', kinds: [] },
      ]),
    ).toContain('1 node, 1 edge in a selected; call get_selection to read them');
    expect(buildSelectionHint([{ title: 'a', kinds: [] }])).toBe('');
  });

  it('rides after the words and splits off again for display', () => {
    const hint = buildSelectionHint([{ title: 'mermaid "x" (flowchart)', kinds: ['node'] }]);
    const sent = appendSelectionHint('make it bigger', hint);
    expect(sent).toBe(`make it bigger\n\n${hint}`);
    expect(splitSelectionHint(sent)).toEqual({
      text: 'make it bigger',
      hint: '1 node in mermaid "x" (flowchart)',
    });
    expect(splitSelectionHint('no hint here')).toEqual({ text: 'no hint here', hint: null });
  });

  it('prints the edit target under a group heading when it has one', () => {
    const block = buildSelectionBlock([{ ...loginFlow, target: 'mermaid:m:m1:0:0' }]);
    expect(block).toContain('v1\ntarget: mermaid:m:m1:0:0\n- node/B');
  });
});

describe('the ops vocabulary', () => {
  it('refuses undeclared ops by name and validates edits', () => {
    expect(undeclaredOps('proposal', ['replace'], [{ op: 'replace' }])).toBeNull();
    expect(undeclaredOps('proposal', ['replace'], [{ op: 'restyle' }, { op: 'move' }])).toBe(
      'proposal does not support restyle, move; it supports replace',
    );
    expect(
      selectionEditSchema.safeParse({
        base_version: 1,
        edits: [{ op: 'restyle', path: 'node/B', style: { fill: '#f00' } }],
      }).success,
    ).toBe(true);
    expect(
      selectionEditSchema.safeParse({
        base_version: 1,
        edits: [{ op: 'restyle', path: 'node/B', style: { fill: 'red;x:y' } }],
      }).success,
    ).toBe(false);
    expect(outsideSelection(['node/B', 'node/R'], ['node/B'])).toEqual(['node/R']);
    expect(contentVersionText('v1', [], 1)).toBe('v1');
  });
});
