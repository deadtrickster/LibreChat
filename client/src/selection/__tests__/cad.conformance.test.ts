/**
 * CAD against the Selectable contract (P11, P11b): elements come from the version's topology, a
 * click on a row carrying `data-sel-path` hits that element, describe agrees with elements, and
 * reanchor keeps what survives a newer version and marks what is gone as stale.
 */
import { cadSelectable, CAD_SEL_PATH_ATTR, makeCadDoc } from '../adapters/cad';
import type { CadDoc } from '../adapters/cad';
import { runSelectableConformance } from '../testkit/conformance';
import type { CadEntity, CadTopology } from 'librechat-data-provider';

const topo = (): CadTopology => {
  const edge = (index: number, extra: Partial<CadEntity>): CadEntity => ({
    kind: 'edge',
    noun: 'edge',
    path: `body/bracket/edge/${index}`,
    body: 'body/bracket',
    body_key: 'bracket',
    ...extra,
  });
  const vertex = (index: number, point: number[]): CadEntity => ({
    kind: 'vertex',
    noun: 'vertex',
    path: `body/bracket/vertex/${index}`,
    body: 'body/bracket',
    body_key: 'bracket',
    point,
  });
  return {
    engine: 'build123d',
    units: 'mm',
    bodies: [
      {
        kind: 'body',
        noun: 'body',
        path: 'body/bracket',
        key: 'bracket',
        label: 'bracket',
        size_mm: [60, 40, 5],
        volume_mm3: 11607.3,
        area_mm2: 5957,
        holes: 1,
        face_paths: ['body/bracket/face/0', 'body/bracket/face/1'],
        centroid: [0, 0, 0],
      },
    ],
    faces: [
      {
        kind: 'face',
        noun: 'face',
        path: 'body/bracket/face/0',
        body: 'body/bracket',
        body_key: 'bracket',
        surface: 'plane',
        normal: [0, 0, 1],
        size_mm: [60, 40],
        area: 2400,
        centroid: [0, 0, 2.5],
        edges: ['body/bracket/edge/0', 'body/bracket/edge/1'],
      },
      {
        kind: 'face',
        noun: 'face',
        path: 'body/bracket/face/1',
        body: 'body/bracket',
        body_key: 'bracket',
        surface: 'cylinder',
        hole: { diameter: 5, through: true, axis: [0, 0, 1], axis_point: [10, 10, 0] },
        centroid: [10, 10, 0],
        edges: ['body/bracket/edge/2'],
      },
    ],
    edges: [
      edge(0, {
        curve: 'line',
        length: 60,
        dir: [1, 0, 0],
        convexity: 'convex',
        angle_deg: 90,
        centroid: [-30, 0, 2.5],
        faces: ['body/bracket/face/0'],
        vertices: ['body/bracket/vertex/0', 'body/bracket/vertex/1'],
      }),
      edge(1, {
        curve: 'line',
        length: 40,
        dir: [0, 1, 0],
        convexity: 'convex',
        angle_deg: 90,
        centroid: [0, 20, 2.5],
        faces: ['body/bracket/face/0'],
        vertices: ['body/bracket/vertex/2', 'body/bracket/vertex/3'],
      }),
      edge(2, {
        curve: 'circle',
        length: 15.7,
        radius: 2.5,
        centroid: [10, 10, 0],
        faces: ['body/bracket/face/1'],
        vertices: [],
      }),
    ],
    vertices: [
      vertex(0, [-30, 0, 2.5]),
      vertex(1, [30, 0, 2.5]),
      vertex(2, [0, 20, 2.5]),
      vertex(3, [0, -20, 2.5]),
    ],
  };
};

const doc = (): CadDoc => makeCadDoc('me301aa98093e', 1, topo());

/** The same version one vertex short. */
const withoutVertex = () => {
  const next = topo();
  next.vertices = (next.vertices ?? []).filter((one) => one.path !== 'body/bracket/vertex/3');
  return { doc: makeCadDoc('me301aa98093e', 1, next), path: 'body/bracket/vertex/3' };
};

const drawnNode = (doc: CadDoc, element: { ref: { path: string } }) => {
  const node = document.createElement('button');
  node.setAttribute(CAD_SEL_PATH_ATTR, element.ref.path);
  const child = document.createElement('span');
  node.appendChild(child);
  void doc;
  return node;
};

runSelectableConformance(cadSelectable, [
  {
    name: 'build123d bracket',
    doc,
    drawnNode,
    without: withoutVertex,
  },
]);

describe('cad Selectable details', () => {
  it('names a body, a hole face and an edge the way the chips and block do', () => {
    const current = doc();
    const describe = (path: string) => {
      const ref = { type: 'cad', container: { cad: current.modelId }, version: 1, path };
      return cadSelectable.describe(current, ref, 'ids');
    };
    expect(describe('body/bracket')).toMatchObject({
      kind: 'node',
      noun: 'body',
      label: 'body bracket - 60x40x5 mm, 11.61 cm3, 1 holes',
    });
    expect(describe('body/bracket/face/1')).toMatchObject({
      kind: 'node',
      noun: 'face',
      label: 'face 1 - hole d=5 mm, through, axis +Z at (10, 10), on body bracket',
    });
    expect(describe('body/bracket/edge/0')).toMatchObject({
      kind: 'edge',
      noun: 'edge',
      label: 'edge 0 - line 60 mm along X, convex 90 deg, between faces 0',
    });
  });

  it('heads the block with the body name and describes source with the label line', () => {
    const current = doc();
    expect(cadSelectable.heading(current)).toEqual({
      name: 'bracket',
      title: 'cad "bracket" (build123d)',
    });
    const ref = {
      type: 'cad',
      container: { cad: current.modelId },
      version: 1,
      path: 'body/bracket/face/0',
    };
    const described = cadSelectable.describe(current, ref, 'source');
    expect(described.excerpt?.[0]?.[1]).toContain('face 0 - planar');
  });
});
