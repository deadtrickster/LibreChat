import * as THREE from 'three';
import type { ModelBounds, ModelTheme } from './types';

export const MAX_MODEL_BYTES: number = 64 * 1024 * 1024;
export const MAX_MODEL_TRIANGLES: number = 1_500_000;

export type ModelLimitCode = 'too_large' | 'too_many_triangles';

export class ModelLimitError extends Error {
  readonly code: ModelLimitCode;

  constructor(code: ModelLimitCode, message: string) {
    super(message);
    this.name = 'ModelLimitError';
    this.code = code;
  }
}

export type ModelColors = {
  model: number;
  grid: number;
  gridSub: number;
};

export type ParsedModel = {
  root: THREE.Object3D;
  primaryMaterial: THREE.MeshStandardMaterial | null;
  primaryGeometry: THREE.BufferGeometry | null;
  triangles: number;
  bounds: ModelBounds;
};

export function modelColors(theme: Exclude<ModelTheme, 'auto'>): ModelColors {
  return theme === 'dark'
    ? { model: 0xb8c4d9, grid: 0x64748b, gridSub: 0x334155 }
    : { model: 0x8aa0b8, grid: 0x8aa0b8, gridSub: 0x8aa0b8 };
}

export function toArrayBuffer(bytes: ArrayBuffer | ArrayBufferView): ArrayBuffer {
  if (bytes instanceof ArrayBuffer) {
    return bytes;
  }
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice().buffer;
}

export function countTriangles(root: THREE.Object3D): number {
  let tris = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) {
      return;
    }
    const geometry = mesh.geometry;
    if (geometry.index) {
      tris += geometry.index.count / 3;
    } else if (geometry.attributes && geometry.attributes.position) {
      tris += geometry.attributes.position.count / 3;
    }
  });
  return Math.round(tris);
}

export function disposeObject(root: THREE.Object3D): void {
  if (!root || typeof root.traverse !== 'function') {
    return;
  }
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry && typeof mesh.geometry.dispose === 'function') {
      mesh.geometry.dispose();
    }
    const mats = Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
        ? [mesh.material]
        : [];
    mats.forEach((m) => {
      if (!m) {
        return;
      }
      Object.keys(m).forEach((key) => {
        const value = (m as unknown as Record<string, unknown>)[key] as
          | { isTexture?: boolean; dispose?: () => void }
          | undefined;
        if (value && value.isTexture && typeof value.dispose === 'function') {
          value.dispose();
        }
      });
      if (typeof m.dispose === 'function') {
        m.dispose();
      }
    });
  });
}

function isObj(name: string): boolean {
  return /\.obj$/i.test(name);
}

function is3mf(name: string): boolean {
  return /\.3mf$/i.test(name);
}

function materialFor(color: number, wireframe: boolean): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.65,
    metalness: 0.1,
    wireframe,
    side: THREE.DoubleSide,
  });
}

function boundsOf(root: THREE.Object3D): ModelBounds {
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) {
    throw new Error('model has no geometry');
  }
  const size = box.getSize(new THREE.Vector3());
  return {
    min: [box.min.x, box.min.y, box.min.z],
    max: [box.max.x, box.max.y, box.max.z],
    size: [size.x, size.y, size.z],
  };
}

/** Parse STL/3MF/OBJ bytes into a scene graph, applying the triangle cap. */
export async function parseModelBytes(
  bytes: ArrayBuffer | ArrayBufferView,
  name: string,
  theme: Exclude<ModelTheme, 'auto'>,
  maxBytes: number = MAX_MODEL_BYTES,
  maxTriangles: number = MAX_MODEL_TRIANGLES,
  wireframe: boolean = false,
): Promise<ParsedModel> {
  const buf = toArrayBuffer(bytes);
  if (buf.byteLength > maxBytes) {
    throw new ModelLimitError(
      'too_large',
      `model is ${(buf.byteLength / 1048576).toFixed(1)} MB; preview cap is ${maxBytes / 1048576} MB`,
    );
  }
  const colors = modelColors(theme);
  let root: THREE.Object3D;
  let primaryMaterial: THREE.MeshStandardMaterial | null = null;
  let primaryGeometry: THREE.BufferGeometry | null = null;

  if (is3mf(name)) {
    const { ThreeMFLoader } = await import('three/examples/jsm/loaders/3MFLoader.js');
    root = new ThreeMFLoader().parse(buf) as THREE.Object3D;
    if (!root) {
      throw new Error('could not parse 3MF');
    }
  } else if (isObj(name)) {
    const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
    const text = new TextDecoder().decode(buf);
    root = new OBJLoader().parse(text);
    const material = materialFor(colors.model, wireframe);
    primaryMaterial = material;
    root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) {
        return;
      }
      if (mesh.material) {
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => {
          if (m && typeof m.dispose === 'function') {
            m.dispose();
          }
        });
      }
      mesh.material = material;
    });
  } else {
    const { STLLoader } = await import('three/examples/jsm/loaders/STLLoader.js');
    const geometry = new STLLoader().parse(buf) as THREE.BufferGeometry;
    geometry.computeVertexNormals();
    const material = materialFor(colors.model, wireframe);
    primaryMaterial = material;
    primaryGeometry = geometry;
    root = new THREE.Mesh(geometry, material);
  }

  const triangles = countTriangles(root);
  if (triangles > maxTriangles) {
    disposeObject(root);
    throw new ModelLimitError(
      'too_many_triangles',
      `model has ${triangles.toLocaleString()} triangles; preview cap is ${maxTriangles.toLocaleString()}`,
    );
  }

  try {
    return { root, primaryMaterial, primaryGeometry, triangles, bounds: boundsOf(root) };
  } catch (error) {
    disposeObject(root);
    throw error;
  }
}
