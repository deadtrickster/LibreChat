/**
 * STL parsing for the in-chat 3D viewer. Binary and ASCII files are both read
 * into one non-indexed triangle list; the caps below keep a hostile or
 * accidental file from freezing the tab. STL carries no unit, so coordinates
 * are shown as millimetres, the CAD convention.
 */

/** Largest STL the viewer reads into memory. */
export const STL_MAX_BYTES = 50 * 1024 * 1024;
/** Largest triangle count the viewer draws; a binary STL hits this first at 25 MB. */
export const STL_MAX_TRIANGLES = 500_000;

export type StlFormat = 'binary' | 'ascii';
export type StlErrorCode = 'empty' | 'too_large' | 'too_many_triangles' | 'malformed';

export interface StlModel {
  format: StlFormat;
  triangleCount: number;
  /** Nine floats per triangle: x, y, z for each of its three vertices, in millimetres. */
  positions: Float32Array;
  min: [number, number, number];
  max: [number, number, number];
  /** Extent of the bounding box per axis, in millimetres. */
  size: [number, number, number];
}

export class StlParseError extends Error {
  readonly code: StlErrorCode;

  constructor(code: StlErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'StlParseError';
    this.code = code;
  }
}

const BINARY_HEADER_BYTES = 80;
/** Twelve floats (the face normal and three vertices) and a two-byte attribute word. */
const BINARY_TRIANGLE_BYTES = 50;
const STL_EXTENSION = /\.stl$/i;
const STL_MIME_TYPES = new Set(['model/stl', 'application/sla']);

/** Whether an attachment or upload is an STL the viewer should draw. */
export function isStlFile(
  file: { filename?: string | null; type?: string | null } | null | undefined,
): boolean {
  if (!file) {
    return false;
  }
  if (STL_EXTENSION.test((file.filename ?? '').trim())) {
    return true;
  }
  const mime = (file.type ?? '').split(';')[0].trim().toLowerCase();
  return STL_MIME_TYPES.has(mime);
}

/** Refuse a file by its size alone, before its bytes are read into memory. */
export function assertStlSize(byteLength: number): void {
  if (byteLength > STL_MAX_BYTES) {
    throw new StlParseError('too_large');
  }
}

/** Reads a downloaded blob into bytes; `Blob.arrayBuffer` where it exists, `FileReader` otherwise. */
export function readStlBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the STL file'));
    reader.readAsArrayBuffer(blob);
  });
}

export function parseStl(input: ArrayBuffer | ArrayBufferView): StlModel {
  /* `ArrayBuffer.isView` rather than `instanceof`: a Blob's buffer can come
   * from another realm, where the constructor check is false. */
  const bytes = ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input as ArrayBuffer);
  if (bytes.byteLength === 0) {
    throw new StlParseError('empty');
  }
  assertStlSize(bytes.byteLength);
  return parseBinaryStl(bytes) ?? parseAsciiStl(bytes);
}

function parseBinaryStl(bytes: Uint8Array): StlModel | null {
  if (bytes.byteLength < BINARY_HEADER_BYTES + 4) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint32(BINARY_HEADER_BYTES, true);
  /* The declared count is only believable when it accounts for the file exactly;
   * some binary writers start the 80-byte header with "solid", so this test runs
   * before the ASCII attempt. */
  if (BINARY_HEADER_BYTES + 4 + count * BINARY_TRIANGLE_BYTES !== bytes.byteLength) {
    return null;
  }
  if (count === 0) {
    throw new StlParseError('empty');
  }
  if (count > STL_MAX_TRIANGLES) {
    throw new StlParseError('too_many_triangles');
  }
  const positions = new Float32Array(count * 9);
  let out = 0;
  for (let i = 0; i < count; i++) {
    const base = BINARY_HEADER_BYTES + 4 + i * BINARY_TRIANGLE_BYTES + 12;
    for (let j = 0; j < 9; j++) {
      positions[out++] = view.getFloat32(base + j * 4, true);
    }
  }
  return buildModel('binary', count, positions);
}

function tokenReader(text: string): () => string | null {
  const tokens = /\S+/g;
  return () => {
    const match = tokens.exec(text);
    return match ? match[0] : null;
  };
}

function parseAsciiStl(bytes: Uint8Array): StlModel {
  const text = new TextDecoder('utf-8')
    .decode(bytes)
    .replace(/^\ufeff/, '')
    .trimStart();
  if (!/^solid(?:\s|$)/i.test(text)) {
    throw new StlParseError('malformed');
  }
  const next = tokenReader(text);
  /* The token stream starts with `solid <name>`; the name is the rest of the line
   * and its word count is not fixed, so it runs to the first keyword. */
  next();
  let positions = new Float32Array(9 * 64);
  let floats = 0;
  let triangles = 0;
  let inName = true;
  let inFacet = false;
  let verticesInFacet = 0;

  const readNumber = (): number => {
    const value = next();
    const parsed = value == null ? NaN : Number(value);
    if (!Number.isFinite(parsed)) {
      throw new StlParseError('malformed');
    }
    return parsed;
  };

  const readFacetHeader = () => {
    const normal = next();
    if (normal == null || normal.toLowerCase() !== 'normal') {
      throw new StlParseError('malformed');
    }
    for (let axis = 0; axis < 3; axis++) {
      readNumber();
    }
  };

  const push = (value: number) => {
    if (floats === positions.length) {
      const capacity = Math.min(positions.length * 2, (STL_MAX_TRIANGLES + 1) * 9);
      if (floats === capacity) {
        throw new StlParseError('too_many_triangles');
      }
      const grown = new Float32Array(capacity);
      grown.set(positions.subarray(0, floats));
      positions = grown;
    }
    positions[floats++] = value;
  };

  for (;;) {
    const raw = next();
    if (raw == null) {
      break;
    }
    const token = raw.toLowerCase();
    if (inName) {
      if (token === 'endsolid') {
        break;
      }
      if (token !== 'facet') {
        continue;
      }
      inName = false;
      readFacetHeader();
      inFacet = true;
      verticesInFacet = 0;
      continue;
    }
    if (token === 'endsolid') {
      break;
    }
    if (token === 'outer' || token === 'loop' || token === 'endloop') {
      continue;
    }
    if (token === 'facet') {
      if (inFacet) {
        throw new StlParseError('malformed');
      }
      readFacetHeader();
      inFacet = true;
      verticesInFacet = 0;
      continue;
    }
    if (token === 'vertex') {
      if (!inFacet || verticesInFacet >= 3) {
        throw new StlParseError('malformed');
      }
      for (let axis = 0; axis < 3; axis++) {
        push(readNumber());
      }
      verticesInFacet++;
      continue;
    }
    if (token === 'endfacet') {
      if (!inFacet || verticesInFacet !== 3) {
        throw new StlParseError('malformed');
      }
      triangles++;
      if (triangles > STL_MAX_TRIANGLES) {
        throw new StlParseError('too_many_triangles');
      }
      inFacet = false;
      verticesInFacet = 0;
      continue;
    }
    throw new StlParseError('malformed');
  }

  if (inFacet || verticesInFacet !== 0) {
    throw new StlParseError('malformed');
  }
  if (triangles === 0) {
    throw new StlParseError('empty');
  }
  return buildModel('ascii', triangles, positions.subarray(0, triangles * 9));
}

function buildModel(format: StlFormat, triangleCount: number, positions: Float32Array): StlModel {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new StlParseError('malformed');
    }
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return {
    format,
    triangleCount,
    positions,
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    size: [maxX - minX, maxY - minY, maxZ - minZ],
  };
}

/** The bounding box as text, in millimetres. */
export function formatStlDimensions(size: [number, number, number]): string {
  return `${size[0].toFixed(1)} × ${size[1].toFixed(1)} × ${size[2].toFixed(1)} mm`;
}
