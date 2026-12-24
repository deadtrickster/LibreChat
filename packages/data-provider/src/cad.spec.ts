import {
  cadDescribe,
  cadElements,
  cadLabel,
  cadPathOf,
  cadRef,
  isCadPath,
  parseCadPath,
} from './cad';
import {
  chipText,
  containerKey,
  refKey,
  selectionEntrySchema,
  selectionWriteSchema,
} from './selection';
import type { CadTopology } from './cad';

const bracket: CadTopology = {
  schema: 1,
  engine: 'build123d',
  units: 'mm',
  bbox: { min: [-30, -20, -2.5], max: [30, 20, 2.5] },
  bodies: [
    {
      path: 'body/bracket',
      id: 'body/bracket',
      kind: 'body',
      noun: 'body',
      index: 0,
      key: 'bracket',
      label: 'bracket',
      size_mm: [60, 40, 5],
      volume_mm3: 11607.3,
      centroid: [0, 0, 0],
      holes: 4,
      fillets: 0,
      face_paths: ['body/bracket/face/0', 'body/bracket/face/1'],
    },
  ],
  faces: [
    {
      path: 'body/bracket/face/0',
      kind: 'face',
      noun: 'face',
      body: 'body/bracket',
      body_key: 'bracket',
      index: 0,
      surface: 'plane',
      surface_type: 0,
      area: 200,
      centroid: [-30, 0, 0],
      size_mm: [40, 5],
      normal: [-1, 0, 0],
      edges: ['body/bracket/edge/0', 'body/bracket/edge/1'],
    },
    {
      path: 'body/bracket/face/1',
      kind: 'face',
      noun: 'face',
      body: 'body/bracket',
      body_key: 'bracket',
      index: 1,
      surface: 'cylinder',
      surface_type: 1,
      area: 78.5,
      centroid: [15, 0, 0],
      radius: 2.5,
      convexity: 'concave',
      axis: { direction: [0, 0, 1], point: [15, 0, 0] },
      hole: { diameter: 5, radius: 2.5, through: true, axis: [0, 0, 1], axis_point: [15, 0, 0] },
      edges: [],
    },
  ],
  edges: [
    {
      path: 'body/bracket/edge/0',
      kind: 'edge',
      noun: 'edge',
      body: 'body/bracket',
      body_key: 'bracket',
      index: 0,
      curve: 'line',
      curve_type: 0,
      length: 5,
      centroid: [-30, -20, 0],
      dir: [0, 0, 1],
      convexity: 'convex',
      angle_deg: 90,
      faces: ['body/bracket/face/0', 'body/bracket/face/1'],
      vertices: ['body/bracket/vertex/0', 'body/bracket/vertex/1'],
    },
  ],
  vertices: [
    {
      path: 'body/bracket/vertex/0',
      kind: 'vertex',
      noun: 'vertex',
      body: 'body/bracket',
      body_key: 'bracket',
      index: 0,
      point: [-30, -20, 2.5],
      edges: ['body/bracket/edge/0'],
    },
  ],
};

describe('CAD paths and labels', () => {
  it('parses and prints the path words of the contract', () => {
    expect(parseCadPath('body/lid')).toEqual({ body: 'lid', kind: 'body' });
    expect(parseCadPath('body/bracket/face/7')).toEqual({
      body: 'bracket',
      kind: 'face',
      index: 7,
    });
    expect(parseCadPath('body/0/edge/31')).toEqual({ body: '0', kind: 'edge', index: 31 });
    expect(parseCadPath('body/lid/vertex/2')).toEqual({ body: 'lid', kind: 'vertex', index: 2 });
    expect(parseCadPath('node/B')).toBeNull();
    expect(parseCadPath('body/lid/face')).toBeNull();
    expect(cadPathOf('lid', 'face', 3)).toBe('body/lid/face/3');
    expect(isCadPath('body/lid/face/3')).toBe(true);
  });

  it('prints the same labels cad_topology prints', () => {
    const index = new Map(
      [...bracket.bodies!, ...bracket.faces!, ...bracket.edges!, ...bracket.vertices!].map(
        (entity) => [entity.path, entity],
      ),
    );
    expect(cadLabel(index.get('body/bracket')!, bracket)).toBe(
      'body bracket - 60x40x5 mm, 11.61 cm3, 4 holes',
    );
    expect(cadLabel(index.get('body/bracket/face/0')!, bracket)).toBe(
      'face 0 - planar, 40x5 mm, normal -X, on body bracket',
    );
    expect(cadLabel(index.get('body/bracket/face/1')!, bracket)).toBe(
      'face 1 - hole d=5 mm, through, axis +Z at (15, 0), on body bracket',
    );
    expect(cadLabel(index.get('body/bracket/edge/0')!, bracket)).toBe(
      'edge 0 - line 5 mm along Z, convex 90 deg, between faces 0 and 1',
    );
    expect(cadLabel(index.get('body/bracket/vertex/0')!, bracket)).toBe(
      'vertex 0 at (-30, -20, 2.5)',
    );
  });

  it('lists elements with the contract kinds, nouns and rels', () => {
    const elements = cadElements(bracket, 'm123', 4);
    expect(elements.map((element) => [element.ref.path, element.kind, element.noun])).toEqual([
      ['body/bracket', 'node', 'body'],
      ['body/bracket/face/0', 'node', 'face'],
      ['body/bracket/face/1', 'node', 'face'],
      ['body/bracket/edge/0', 'edge', 'edge'],
      ['body/bracket/vertex/0', 'node', 'vertex'],
    ]);
    expect(elements[0].rels).toEqual({
      contains: ['body/bracket/face/0', 'body/bracket/face/1'],
    });
    expect(elements[3].rels).toEqual({
      connects: ['body/bracket/vertex/0', 'body/bracket/vertex/1'],
    });
    expect(elements.every((element) => element.ref.version === 4)).toBe(true);
    expect(elements.every((element) => element.ref.type === 'cad')).toBe(true);
  });

  it('describes with the label and keeps the source excerpt for a param or the hint', () => {
    const ref = cadRef('m123', 4, 'body/bracket/face/1');
    expect(cadDescribe(bracket, ref, 'ids')).toEqual({
      ref,
      kind: 'node',
      noun: 'face',
      label: 'face 1 - hole d=5 mm, through, axis +Z at (15, 0), on body bracket',
    });
    const source = cadDescribe(bracket, ref, 'source', {
      params: [{ name: 'hole_d', value: 5, dimension: 'diameter', drives: ['x', 'y', 'z'] }],
      selectorHint: { selector: '>Z', verified: true, count: 1 },
    });
    expect(source.excerpt).toEqual([
      [1, 'param hole_d = 5 -> diameter (3 more)'],
      [2, 'selector_hint: >Z (verified, 1)'],
    ]);
    expect(cadDescribe(bracket, ref, 'source').excerpt?.length).toBe(1);
  });
});

describe('CAD refs in the stored selection', () => {
  it('keys a cad ref by its model, not its version', () => {
    expect(containerKey('cad', { cad: 'm123' })).toBe('cad:c:m123');
    expect(refKey(cadRef('m123', 1, 'body/lid'))).toBe(refKey(cadRef('m123', 4, 'body/lid')));
  });

  it('accepts a cad ref and refuses a path word that is not a cad path', () => {
    const entry = {
      ref: cadRef('m123', 4, 'body/bracket/face/7'),
      kind: 'node' as const,
      noun: 'face',
      label: 'face 7 - hole d=5 mm, through, axis Z at (10, 10), on body bracket',
    };
    expect(selectionEntrySchema.safeParse(entry).success).toBe(true);
    expect(selectionWriteSchema.safeParse({ entries: [entry] }).success).toBe(true);
    const wrongPath = { ...entry, ref: { ...entry.ref, path: 'node/B' } };
    expect(selectionEntrySchema.safeParse(wrongPath).success).toBe(false);
    const wrongContainer = {
      ...entry,
      ref: { ...entry.ref, container: { message: 'm1', part: 0 } },
    };
    expect(selectionEntrySchema.safeParse(wrongContainer).success).toBe(false);
  });

  it('carries a fate with its parts', () => {
    const entry = {
      ref: cadRef('m123', 4, 'body/bracket/face/7'),
      kind: 'node' as const,
      noun: 'face',
      label: 'face 7',
      fate: {
        fate: 'split' as const,
        parts: [cadRef('m123', 5, 'body/bracket/face/2')],
        note: 'split in 2',
      },
    };
    expect(selectionEntrySchema.safeParse(entry).success).toBe(true);
  });

  it('words a chip by noun: 1 face, 4 edges, 1 body, 2 vertices', () => {
    expect(chipText(['node'], 'bracket', ['face'])).toBe('1 face - bracket');
    expect(
      chipText(['edge', 'edge', 'edge', 'edge'], 'bracket', ['edge', 'edge', 'edge', 'edge']),
    ).toBe('4 edges - bracket');
    expect(chipText(['node'], 'lid', ['body'])).toBe('1 body - lid');
    expect(chipText(['node', 'node'], 'lid', ['vertex', 'vertex'])).toBe('2 vertices - lid');
    expect(chipText(['node', 'edge'], 'flow')).toBe('1 node, 1 edge - flow');
  });
});
