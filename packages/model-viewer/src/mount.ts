import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  MAX_MODEL_BYTES,
  MAX_MODEL_TRIANGLES,
  ModelLimitError,
  disposeObject,
  modelColors,
  parseModelBytes,
  toArrayBuffer,
} from './parse';
import { fitModelCamera, formatModelDimensions, modelGroundGrid } from './scene';
import type {
  ModelBounds,
  ModelTheme,
  ModelViewerBBox,
  ModelViewerHandle,
  ModelViewerOptions,
} from './types';

const FALLBACK_WIDTH: number = 640;
const FALLBACK_HEIGHT: number = 360;
const THUMBNAIL_WIDTH: number = 320;
const THUMBNAIL_HEIGHT: number = 200;
const DOUBLE_TAP_MS: number = 350;
const DOUBLE_TAP_PX: number = 24;

type ResolvedTheme = Exclude<ModelTheme, 'auto'>;

type BuildModel = {
  root: THREE.Object3D;
  primaryMaterial: THREE.MeshStandardMaterial | null;
  primaryGeometry: THREE.BufferGeometry | null;
  triangles: number;
  bounds: ModelBounds;
};

function prefersDark(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
  );
}

function resolveTheme(theme: ModelTheme | undefined): ResolvedTheme {
  if (theme === 'light' || theme === 'dark') {
    return theme;
  }
  return prefersDark() ? 'dark' : 'light';
}

function emptyBBox(): ModelViewerBBox {
  return {
    min: [0, 0, 0],
    max: [0, 0, 0],
    size: [0, 0, 0],
    label: formatModelDimensions([0, 0, 0]),
  };
}

function makeBBox(bounds: ModelBounds): ModelViewerBBox {
  return {
    min: bounds.min,
    max: bounds.max,
    size: bounds.size,
    label: formatModelDimensions(bounds.size),
  };
}

function boundsFromPositions(positions: ArrayLike<number>): ModelBounds {
  if (!positions || positions.length < 9) {
    throw new Error('model has no geometry');
  }
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      continue;
    }
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  if (!Number.isFinite(minX)) {
    throw new Error('model has no geometry');
  }
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
    size: [maxX - minX, maxY - minY, maxZ - minZ],
  };
}

function filenameFromUrl(url: string): string {
  return url.split(/[?#]/)[0].split('/').pop() ?? '';
}

function captureThumbnail(source: HTMLCanvasElement): string | null {
  try {
    const target = document.createElement('canvas');
    target.width = THUMBNAIL_WIDTH;
    target.height = THUMBNAIL_HEIGHT;
    const context = target.getContext('2d');
    if (!context) {
      return null;
    }
    const sourceWidth = source.width || THUMBNAIL_WIDTH;
    const sourceHeight = source.height || THUMBNAIL_HEIGHT;
    const scale = Math.min(THUMBNAIL_WIDTH / sourceWidth, THUMBNAIL_HEIGHT / sourceHeight);
    const drawWidth = sourceWidth * scale;
    const drawHeight = sourceHeight * scale;
    context.drawImage(
      source,
      (THUMBNAIL_WIDTH - drawWidth) / 2,
      (THUMBNAIL_HEIGHT - drawHeight) / 2,
      drawWidth,
      drawHeight,
    );
    return target.toDataURL('image/png');
  } catch {
    return null;
  }
}

function lazyHandle(
  ready: Promise<void>,
  current: () => ModelViewerHandle | null,
  dispose: () => void,
): ModelViewerHandle {
  return {
    ready,
    reset() {
      current()?.reset();
    },
    setWireframe(on: boolean) {
      current()?.setWireframe(on);
    },
    dispose,
    get bbox() {
      return current()?.bbox ?? emptyBBox();
    },
    get triangles() {
      return current()?.triangles ?? 0;
    },
  };
}

function buildViewer(
  container: HTMLElement,
  opts: ModelViewerOptions,
  model: BuildModel,
  theme: ResolvedTheme,
): ModelViewerHandle {
  const { root, bounds, triangles } = model;
  const { primaryMaterial, primaryGeometry } = model;
  const colors = modelColors(theme);

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
  } catch {
    opts.onUnavailable?.('webgl');
    throw new Error('WebGL is not available');
  }

  renderer.setPixelRatio(
    typeof window !== 'undefined' && window.devicePixelRatio ? Math.min(window.devicePixelRatio, 2) : 1,
  );
  renderer.setClearColor(0x000000, 0);

  const width = Math.max(1, container.clientWidth || opts.fallbackWidth || FALLBACK_WIDTH);
  const height = Math.max(1, container.clientHeight || opts.fallbackHeight || FALLBACK_HEIGHT);

  const scene = new THREE.Scene();
  const fit = fitModelCamera(bounds);
  const grid = modelGroundGrid(bounds);
  const camera = new THREE.PerspectiveCamera(45, width / height, fit.near, fit.far);
  /* Up before OrbitControls exists: the orbit then turns about Z, not three's Y. */
  camera.up.set(0, 0, 1);
  camera.position.set(fit.position[0], fit.position[1], fit.position[2]);
  camera.lookAt(fit.target[0], fit.target[1], fit.target[2]);
  camera.updateProjectionMatrix();

  scene.add(root);

  const gridHelper = new THREE.GridHelper(
    grid.size,
    grid.divisions,
    colors.grid,
    colors.gridSub,
  );
  gridHelper.rotation.x = grid.rotationX;
  gridHelper.position.set(grid.position[0], grid.position[1], grid.position[2]);
  scene.add(gridHelper);

  const axes = new THREE.AxesHelper(grid.size * 0.2);
  axes.position.set(
    grid.position[0] - grid.size / 2,
    grid.position[1] - grid.size / 2,
    grid.position[2],
  );
  scene.add(axes);

  const hemi = new THREE.HemisphereLight(0xffffff, 0x6b7280, 2.2);
  hemi.position.set(0, 0, 1);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(fit.position[0], fit.position[1], fit.position[2]);
  scene.add(key);

  const fill = new THREE.DirectionalLight(0xffffff, 0.8);
  fill.position.set(
    fit.center[0] - fit.radius,
    fit.center[1] - fit.radius,
    fit.center[2] + fit.radius * 0.5,
  );
  scene.add(fill);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(fit.target[0], fit.target[1], fit.target[2]);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.screenSpacePanning = true;
  controls.rotateSpeed = 0.8;
  controls.zoomSpeed = 0.9;
  controls.panSpeed = 0.8;
  controls.minDistance = fit.radius * 0.05;
  controls.maxDistance = fit.radius * 30;
  controls.update();
  controls.saveState();

  renderer.domElement.className = opts.canvasClass ?? 'block h-full w-full touch-none';
  container.appendChild(renderer.domElement);

  const scheduleFrame =
    typeof requestAnimationFrame === 'function'
      ? (cb: FrameRequestCallback): number => requestAnimationFrame(cb)
      : (cb: FrameRequestCallback): number => setTimeout(() => cb(Date.now()), 16) as unknown as number;
  const cancelFrame =
    typeof cancelAnimationFrame === 'function'
      ? (id: number): void => cancelAnimationFrame(id)
      : (id: number): void => clearTimeout(id);

  let frame: number | null = null;
  let painted = false;
  let redraw: () => void = () => undefined;

  const resize = (): void => {
    const nextWidth = Math.max(1, container.clientWidth || opts.fallbackWidth || FALLBACK_WIDTH);
    const nextHeight = Math.max(1, container.clientHeight || opts.fallbackHeight || FALLBACK_HEIGHT);
    renderer.setSize(nextWidth, nextHeight, false);
    camera.aspect = nextWidth / nextHeight;
    camera.updateProjectionMatrix();
    redraw();
  };

  resize();
  const observer =
    typeof ResizeObserver === 'function' ? new ResizeObserver(() => resize()) : undefined;
  observer?.observe(container);

  const draw = (): void => {
    frame = null;
    const moved = controls.update();
    renderer.render(scene, camera);
    if (!painted) {
      painted = true;
      opts.onThumbnail?.(captureThumbnail(renderer.domElement));
    }
    if (moved) {
      frame = scheduleFrame(draw);
    }
  };

  const drawSoon = (): void => {
    if (frame != null) {
      return;
    }
    frame = scheduleFrame(draw);
  };

  redraw = drawSoon;
  controls.addEventListener('change', drawSoon);
  drawSoon();

  const resetView = (): void => {
    controls.reset();
    drawSoon();
  };

  const aimAt = (clientX: number, clientY: number): void => {
    const rect = renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return;
    }
    const pointer = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, camera);
    const recursive = (root as { isMesh?: boolean }).isMesh === false;
    const hits = raycaster.intersectObject(root, recursive);
    if (!hits.length || !hits[0].point) {
      return;
    }
    const point = hits[0].point;
    controls.target.set(point.x, point.y, point.z);
    controls.update();
    drawSoon();
  };

  const handleDoubleClick = (event: MouseEvent): void => {
    aimAt(event.clientX, event.clientY);
  };

  let lastTap: { x: number; y: number; t: number } | null = null;
  const handlePointerUp = (event: PointerEvent): void => {
    const x = event.clientX;
    const y = event.clientY;
    const t = event.timeStamp;
    if (
      lastTap &&
      t - lastTap.t < DOUBLE_TAP_MS &&
      Math.hypot(x - lastTap.x, y - lastTap.y) < DOUBLE_TAP_PX
    ) {
      lastTap = null;
      if (opts.doubleTap === 'reset') {
        resetView();
      } else {
        aimAt(x, y);
      }
      return;
    }
    lastTap = { x, y, t };
  };

  const handleContextLost = (event: Event): void => {
    event.preventDefault();
    if (frame != null) {
      cancelFrame(frame);
      frame = null;
    }
    opts.onUnavailable?.('lost');
  };

  renderer.domElement.addEventListener('dblclick', handleDoubleClick);
  if (opts.doubleTap !== 'none') {
    renderer.domElement.addEventListener('pointerup', handlePointerUp);
  }
  renderer.domElement.addEventListener('webglcontextlost', handleContextLost);

  let wireframe = !!opts.wireframe;
  const setWireframe = (on: boolean): void => {
    wireframe = !!on;
    const apply = (material: unknown): void => {
      const mat = material as { wireframe?: boolean; needsUpdate?: boolean } | null | undefined;
      if (mat && 'wireframe' in mat) {
        mat.wireframe = wireframe;
        mat.needsUpdate = true;
      }
    };
    if (primaryMaterial) {
      apply(primaryMaterial);
    }
    if (root && typeof root.traverse === 'function') {
      root.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) {
          return;
        }
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
        mats.forEach(apply);
      });
    }
  };
  if (wireframe) {
    setWireframe(true);
  }

  let disposed = false;
  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (frame != null) {
      cancelFrame(frame);
      frame = null;
    }
    observer?.disconnect();
    controls.removeEventListener('change', drawSoon);
    renderer.domElement.removeEventListener('dblclick', handleDoubleClick);
    renderer.domElement.removeEventListener('pointerup', handlePointerUp);
    renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
    controls.dispose();
    disposeObject(root);
    if (primaryGeometry && typeof primaryGeometry.dispose === 'function') {
      primaryGeometry.dispose();
    }
    if (primaryMaterial && typeof primaryMaterial.dispose === 'function') {
      primaryMaterial.dispose();
    }
    const gridGeometry = (gridHelper as unknown as { geometry?: { dispose?: () => void } }).geometry;
    if (gridGeometry && typeof gridGeometry.dispose === 'function') {
      gridGeometry.dispose();
    }
    const gridMaterial = (gridHelper as unknown as { material?: { dispose?: () => void } }).material;
    if (gridMaterial && typeof gridMaterial.dispose === 'function') {
      gridMaterial.dispose();
    }
    const axesGeometry = (axes as unknown as { geometry?: { dispose?: () => void } }).geometry;
    if (axesGeometry && typeof axesGeometry.dispose === 'function') {
      axesGeometry.dispose();
    }
    const axesMaterial = (axes as unknown as { material?: { dispose?: () => void } }).material;
    if (axesMaterial && typeof axesMaterial.dispose === 'function') {
      axesMaterial.dispose();
    }
    renderer.dispose();
    const parent = renderer.domElement.parentNode;
    if (parent) {
      parent.removeChild(renderer.domElement);
    }
  };

  const bbox = makeBBox(bounds);

  return {
    ready: Promise.resolve(),
    reset: resetView,
    setWireframe,
    dispose,
    bbox,
    triangles,
  };
}

/**
 * Mount a 3D model viewer into a container.
 *
 * `positions` mounts synchronously. `bytes` and `url` return a handle immediately
 * and complete parsing/mounting through `ready`.
 */
export function mountModelViewer(
  container: HTMLElement,
  opts: ModelViewerOptions = {},
): ModelViewerHandle {
  const theme = resolveTheme(opts.theme);
  const maxBytes = opts.maxBytes ?? MAX_MODEL_BYTES;
  const maxTriangles = opts.maxTriangles ?? MAX_MODEL_TRIANGLES;

  if (opts.size != null && opts.size > maxBytes) {
    throw new ModelLimitError(
      'too_large',
      `model is ${(opts.size / 1048576).toFixed(1)} MB; preview cap is ${maxBytes / 1048576} MB`,
    );
  }

  if (opts.positions) {
    const bounds = opts.bounds ?? boundsFromPositions(opts.positions);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(opts.positions, 3));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({
      color: modelColors(theme).model,
      roughness: 0.65,
      metalness: 0.1,
      wireframe: !!opts.wireframe,
      side: THREE.DoubleSide,
    });
    const root = new THREE.Mesh(geometry, material);
    const triangles = Math.floor(opts.positions.length / 9);
    return buildViewer(
      container,
      opts,
      {
        root,
        primaryMaterial: material,
        primaryGeometry: geometry,
        triangles,
        bounds,
      },
      theme,
    );
  }

  if (opts.bytes) {
    const buf = toArrayBuffer(opts.bytes);
    if (buf.byteLength > maxBytes) {
      throw new ModelLimitError(
        'too_large',
        `model is ${(buf.byteLength / 1048576).toFixed(1)} MB; preview cap is ${maxBytes / 1048576} MB`,
      );
    }
    let inner: ModelViewerHandle | null = null;
    let disposed = false;
    const ready = parseModelBytes(
      buf,
      opts.name ?? '',
      theme,
      maxBytes,
      maxTriangles,
      !!opts.wireframe,
    ).then((parsed) => {
      if (disposed) {
        disposeObject(parsed.root);
        parsed.primaryGeometry?.dispose?.();
        parsed.primaryMaterial?.dispose?.();
        return;
      }
      inner = buildViewer(container, opts, parsed, theme);
    });
    return lazyHandle(ready, () => inner, () => {
      disposed = true;
      inner?.dispose();
      inner = null;
    });
  }

  if (opts.url) {
    const name = opts.name ?? filenameFromUrl(opts.url);
    let inner: ModelViewerHandle | null = null;
    let disposed = false;
    const ready = fetch(opts.url)
      .then((response) => {
        if (!response.ok) {
          throw new Error(`model fetch failed with HTTP ${response.status}`);
        }
        return response.arrayBuffer();
      })
      .then((buf) => {
        if (buf.byteLength > maxBytes) {
          throw new ModelLimitError(
            'too_large',
            `model is ${(buf.byteLength / 1048576).toFixed(1)} MB; preview cap is ${maxBytes / 1048576} MB`,
          );
        }
        return parseModelBytes(buf, name, theme, maxBytes, maxTriangles, !!opts.wireframe);
      })
      .then((parsed) => {
        if (disposed) {
          disposeObject(parsed.root);
          parsed.primaryGeometry?.dispose?.();
          parsed.primaryMaterial?.dispose?.();
          return;
        }
        inner = buildViewer(container, opts, parsed, theme);
      });
    return lazyHandle(ready, () => inner, () => {
      disposed = true;
      inner?.dispose();
      inner = null;
    });
  }

  throw new Error('model viewer requires url, bytes or positions');
}
