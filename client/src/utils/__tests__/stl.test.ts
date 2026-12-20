import {
  isStlFile,
  parseStl,
  StlParseError,
  STL_MAX_TRIANGLES,
  formatStlDimensions,
  assertStlSize,
  STL_MAX_BYTES,
} from '../stl';

/** One binary triangle: 12 floats (normal + three vertices) and a zero attribute word. */
function binaryStl(
  triangles: Array<[[number, number, number], [number, number, number], [number, number, number]]>,
  header = 'binary stl',
): Uint8Array {
  const buffer = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buffer);
  for (let i = 0; i < Math.min(header.length, 80); i++) {
    view.setUint8(i, header.charCodeAt(i));
  }
  view.setUint32(80, triangles.length, true);
  triangles.forEach((triangle, index) => {
    const base = 84 + index * 50;
    // normal (0, 0, 1)
    view.setFloat32(base, 0, true);
    view.setFloat32(base + 4, 0, true);
    view.setFloat32(base + 8, 1, true);
    triangle.forEach((vertex, vertexIndex) => {
      const offset = base + 12 + vertexIndex * 12;
      view.setFloat32(offset, vertex[0], true);
      view.setFloat32(offset + 4, vertex[1], true);
      view.setFloat32(offset + 8, vertex[2], true);
    });
    view.setUint16(base + 48, 0, true);
  });
  return new Uint8Array(buffer);
}

const ASCII_STL = `solid plate
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 40 0 0
      vertex 0 20 0
    endloop
  endfacet
  facet normal 0 0 1
    outer loop
      vertex 40 0 0
      vertex 40 20 0
      vertex 0 20 0
    endloop
  endfacet
endsolid plate
`;

function asciiBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function failure(run: () => unknown): StlParseError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(StlParseError);
    return error as StlParseError;
  }
  throw new Error('expected parseStl to fail');
}

describe('isStlFile', () => {
  it('recognizes the .stl extension and the stl media types', () => {
    expect(isStlFile({ filename: 'bracket.stl' })).toBe(true);
    expect(isStlFile({ filename: 'Bracket.STL' })).toBe(true);
    expect(isStlFile({ filename: 'models/bracket.stl' })).toBe(true);
    expect(isStlFile({ type: 'model/stl' })).toBe(true);
    expect(isStlFile({ type: 'application/sla' })).toBe(true);
    expect(isStlFile({ filename: 'bracket.obj' })).toBe(false);
    expect(isStlFile({ filename: 'bracket.stl.txt' })).toBe(false);
    expect(isStlFile({})).toBe(false);
  });
});

describe('parseStl binary', () => {
  it('reads triangles, positions and the bounding box in millimetres', () => {
    const model = parseStl(
      binaryStl([
        [
          [0, 0, 0],
          [40, 0, 0],
          [0, 20.5, 0],
        ],
        [
          [0, 0, 12],
          [-5, 20.5, 0],
          [40, 0, 0],
        ],
      ]),
    );

    expect(model.format).toBe('binary');
    expect(model.triangleCount).toBe(2);
    expect(model.positions).toBeInstanceOf(Float32Array);
    expect(model.positions).toHaveLength(18);
    expect(Array.from(model.positions.slice(0, 9))).toEqual([0, 0, 0, 40, 0, 0, 0, 20.5, 0]);
    expect(model.min).toEqual([-5, 0, 0]);
    expect(model.max).toEqual([40, 20.5, 12]);
    expect(model.size).toEqual([45, 20.5, 12]);
  });

  it('treats a binary file whose header begins with "solid" as binary', () => {
    const model = parseStl(
      binaryStl(
        [
          [
            [0, 0, 0],
            [1, 0, 0],
            [0, 1, 0],
          ],
        ],
        'solid binary header',
      ),
    );
    expect(model.format).toBe('binary');
    expect(model.triangleCount).toBe(1);
  });

  it('rejects a binary file with more triangles than the viewer draws', () => {
    const bytes = new Uint8Array(84 + (STL_MAX_TRIANGLES + 1) * 50);
    new DataView(bytes.buffer).setUint32(80, STL_MAX_TRIANGLES + 1, true);
    expect(failure(() => parseStl(bytes)).code).toBe('too_many_triangles');
  });
});

describe('parseStl ASCII', () => {
  it('reads facets and reports the same bounding box as the binary form', () => {
    const model = parseStl(asciiBytes(ASCII_STL));

    expect(model.format).toBe('ascii');
    expect(model.triangleCount).toBe(2);
    expect(Array.from(model.positions.slice(0, 9))).toEqual([0, 0, 0, 40, 0, 0, 0, 20, 0]);
    expect(model.min).toEqual([0, 0, 0]);
    expect(model.max).toEqual([40, 20, 0]);
    expect(model.size).toEqual([40, 20, 0]);
  });

  it('accepts scientific notation, a BOM and a missing endsolid', () => {
    const model = parseStl(
      asciiBytes(
        '\ufeffsolid s\nfacet normal 0 0 1\nouter loop\nvertex 1e-3 0 0\nvertex 0 -2.5E1 0\nvertex 0 0 3\nendloop\nendfacet\n',
      ),
    );
    expect(model.triangleCount).toBe(1);
    expect(model.min).toEqual([0, -25, 0]);
    // Float32 storage, so the tiny coordinate is compared with its precision in mind.
    expect(model.max[0]).toBeCloseTo(0.001, 6);
    expect(model.max[1]).toBe(0);
    expect(model.max[2]).toBe(3);
  });

  it('rejects a facet that does not have exactly three vertices', () => {
    const twoVertices =
      'solid s\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nendloop\nendfacet\nendsolid s\n';
    expect(failure(() => parseStl(asciiBytes(twoVertices))).code).toBe('malformed');
  });

  it('rejects a non-finite coordinate', () => {
    const nan =
      'solid s\nfacet normal 0 0 1\nouter loop\nvertex NaN 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid s\n';
    expect(failure(() => parseStl(asciiBytes(nan))).code).toBe('malformed');
  });
});

describe('parseStl limits and malformed input', () => {
  it('refuses a file over the size cap before reading it', () => {
    expect(failure(() => assertStlSize(STL_MAX_BYTES + 1)).code).toBe('too_large');
    expect(() => assertStlSize(STL_MAX_BYTES)).not.toThrow();
    expect(failure(() => parseStl(new Uint8Array(STL_MAX_BYTES + 1))).code).toBe('too_large');
  });

  it('refuses an empty file', () => {
    expect(failure(() => parseStl(new Uint8Array(0))).code).toBe('empty');
  });

  it('refuses bytes that are neither a binary nor an ASCII STL', () => {
    expect(failure(() => parseStl(asciiBytes('hello world'))).code).toBe('malformed');
    // A binary header whose triangle count does not match the file length.
    const truncated = binaryStl([
      [
        [0, 0, 0],
        [1, 0, 0],
        [0, 1, 0],
      ],
    ]).slice(0, 100);
    expect(failure(() => parseStl(truncated)).code).toBe('malformed');
  });

  it('refuses an ASCII STL with no facets', () => {
    expect(failure(() => parseStl(asciiBytes('solid empty\nendsolid empty\n'))).code).toBe('empty');
  });
});

describe('formatStlDimensions', () => {
  it('prints the bounding box in millimetres', () => {
    expect(formatStlDimensions([40, 20.5, 12])).toBe('40.0 × 20.5 × 12.0 mm');
    expect(formatStlDimensions([0.26, 0.14, 3.04])).toBe('0.3 × 0.1 × 3.0 mm');
  });
});
