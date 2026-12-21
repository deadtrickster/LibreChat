import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RotateCcw } from 'lucide-react';
import type { StlBounds } from '~/utils/stlScene';
import { fitStlCamera, stlGroundGrid, STL_CAMERA_FOV, STL_UP } from '~/utils/stlScene';
import { useLocalize } from '~/hooks';

/** Fallback canvas size when the host has no layout yet (jsdom, a hidden panel). */
const FALLBACK_WIDTH = 640;
const FALLBACK_HEIGHT = 360;
const THUMBNAIL_WIDTH = 320;
const THUMBNAIL_HEIGHT = 200;
const MODEL_COLOR = 0x8aa0b8;
/** A double-tap is two touch pointers lifted inside this window and radius. */
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 24;

export interface StlViewerProps {
  /** Nine floats per triangle, in millimetres. */
  positions: Float32Array;
  bounds: StlBounds;
  wireframe?: boolean;
  className?: string;
  /** The first painted frame as a PNG data URL, or null when the canvas cannot be read. */
  onThumbnail?: (dataUrl: string | null) => void;
  /** `webgl` when the browser refused a context, `lost` when it dropped one. */
  onUnavailable?: (reason: 'webgl' | 'lost') => void;
}

/** The readable frame, scaled into a small letterboxed PNG. */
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

/**
 * The 3D half of the STL card: three.js, lazily imported, draws the parsed
 * triangles and orbits them. Everything that can fail — no WebGL, a lost
 * context — is caught here so the message itself never crashes.
 */
export default function StlViewer({
  positions,
  bounds,
  wireframe = false,
  className,
  onThumbnail,
  onUnavailable,
}: StlViewerProps) {
  const localize = useLocalize();
  const hostRef = useRef<HTMLDivElement>(null);
  const materialRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const resetViewRef = useRef<(() => void) | null>(null);
  const thumbnailRef = useRef(onThumbnail);
  const unavailableRef = useRef(onUnavailable);
  const [isUnavailable, setIsUnavailable] = useState(false);
  thumbnailRef.current = onThumbnail;
  unavailableRef.current = onUnavailable;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setIsUnavailable(true);
      unavailableRef.current?.('webgl');
      return;
    }
    setIsUnavailable(false);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);

    const width = host.clientWidth || FALLBACK_WIDTH;
    const height = host.clientHeight || FALLBACK_HEIGHT;
    const fit = fitStlCamera(bounds);
    const grid = stlGroundGrid(bounds);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(STL_CAMERA_FOV, width / height, fit.near, fit.far);
    camera.position.set(...fit.position);
    /* Up before OrbitControls exists: the orbit then turns about Z, not three's Y. */
    camera.up.set(...STL_UP);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.computeVertexNormals();
    const material = new THREE.MeshStandardMaterial({
      color: MODEL_COLOR,
      roughness: 0.65,
      metalness: 0.1,
      wireframe,
      side: THREE.DoubleSide,
    });
    materialRef.current = material;
    const model = new THREE.Mesh(geometry, material);
    scene.add(model);

    const gridHelper = new THREE.GridHelper(grid.size, grid.divisions, MODEL_COLOR, MODEL_COLOR);
    gridHelper.rotation.x = grid.rotationX;
    gridHelper.position.set(...grid.position);
    scene.add(gridHelper);

    /* X red, Y green, Z blue at a plate corner, so the part's up axis reads at a glance. */
    const axes = new THREE.AxesHelper(grid.size * 0.2);
    axes.position.set(
      grid.position[0] - grid.size / 2,
      grid.position[1] - grid.size / 2,
      grid.position[2],
    );
    scene.add(axes);

    /* Soft, even light: a sky/ground pair plus a key and a fill, so a face turned
     * away from the key still reads. A hemisphere light's position is its sky direction. */
    const hemisphere = new THREE.HemisphereLight(0xffffff, 0x6b7280, 2.2);
    hemisphere.position.set(...STL_UP);
    scene.add(hemisphere);
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(...fit.position);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.8);
    fill.position.set(
      fit.center[0] - fit.radius,
      fit.center[1] - fit.radius,
      fit.center[2] + fit.radius * 0.5,
    );
    scene.add(fill);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...fit.target);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.screenSpacePanning = true;
    controls.rotateSpeed = 0.8;
    controls.zoomSpeed = 0.9;
    controls.panSpeed = 0.8;
    controls.minDistance = fit.radius * 0.05;
    controls.maxDistance = fit.radius * 30;
    controls.update();
    /* The fitted view is the state the reset button returns to. */
    controls.saveState();

    renderer.domElement.className = 'block h-full w-full touch-none';
    host.appendChild(renderer.domElement);

    const handleContextLost = (event: Event) => {
      event.preventDefault();
      setIsUnavailable(true);
      unavailableRef.current?.('lost');
    };
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);

    /* Set once the draw loop exists; a resize before that is covered by the first frame. */
    let redraw: () => void = () => undefined;
    const resize = () => {
      const nextWidth = host.clientWidth || FALLBACK_WIDTH;
      const nextHeight = host.clientHeight || FALLBACK_HEIGHT;
      renderer.setSize(nextWidth, nextHeight);
      camera.aspect = nextWidth / nextHeight;
      camera.updateProjectionMatrix();
      redraw();
    };
    resize();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : undefined;
    observer?.observe(host);

    let frame: number | null = null;
    let painted = false;
    /* Draw on demand: a still model costs no frames, and damping keeps the loop
     * alive only until the camera settles. */
    const draw = () => {
      frame = null;
      const moved = controls.update();
      renderer.render(scene, camera);
      if (!painted) {
        painted = true;
        thumbnailRef.current?.(captureThumbnail(renderer.domElement));
      }
      if (moved) {
        frame = requestAnimationFrame(draw);
      }
    };
    const drawSoon = () => {
      if (frame == null) {
        frame = requestAnimationFrame(draw);
      }
    };
    controls.addEventListener('change', drawSoon);
    redraw = drawSoon;
    drawSoon();

    /* The reset button returns to the fitted view saved above. */
    resetViewRef.current = () => {
      controls.reset();
      drawSoon();
    };

    /* A double-click or double-tap on the part re-aims the pivot at that point:
     * the camera stays where it is and the view turns to look at what was hit. */
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const aimAt = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) {
        return;
      }
      pointer.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      const [hit] = raycaster.intersectObject(model, false);
      if (!hit) {
        return;
      }
      controls.target.set(hit.point.x, hit.point.y, hit.point.z);
      controls.update();
      drawSoon();
    };
    const handleDoubleClick = (event: MouseEvent) => aimAt(event.clientX, event.clientY);
    renderer.domElement.addEventListener('dblclick', handleDoubleClick);

    let lastTap: { at: number; x: number; y: number } | null = null;
    const handlePointerUp = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') {
        return;
      }
      const isDoubleTap =
        lastTap != null &&
        event.timeStamp - lastTap.at <= DOUBLE_TAP_MS &&
        Math.abs(event.clientX - lastTap.x) <= DOUBLE_TAP_PX &&
        Math.abs(event.clientY - lastTap.y) <= DOUBLE_TAP_PX;
      lastTap = isDoubleTap ? null : { at: event.timeStamp, x: event.clientX, y: event.clientY };
      if (isDoubleTap) {
        aimAt(event.clientX, event.clientY);
      }
    };
    renderer.domElement.addEventListener('pointerup', handlePointerUp);

    return () => {
      if (frame != null) {
        cancelAnimationFrame(frame);
      }
      observer?.disconnect();
      controls.removeEventListener('change', drawSoon);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('dblclick', handleDoubleClick);
      renderer.domElement.removeEventListener('pointerup', handlePointerUp);
      controls.dispose();
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      materialRef.current = null;
      resetViewRef.current = null;
    };
    // `wireframe` is applied below without rebuilding the scene.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions, bounds]);

  useEffect(() => {
    if (materialRef.current) {
      materialRef.current.wireframe = wireframe;
    }
  }, [wireframe]);

  return (
    <div className={['relative', className].filter(Boolean).join(' ')}>
      <div
        ref={hostRef}
        data-testid="stl-viewer"
        data-wireframe={String(wireframe)}
        className="h-full w-full"
      />
      {!isUnavailable && (
        <button
          type="button"
          data-testid="stl-reset-view"
          aria-label={localize('com_ui_stl_reset_view')}
          title={localize('com_ui_stl_reset_view')}
          onClick={() => resetViewRef.current?.()}
          className="bg-surface-secondary/80 text-text-secondary hover:text-text-primary absolute top-2 right-2 flex items-center gap-1 rounded px-2 py-1 text-xs"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
          {localize('com_ui_stl_reset_view')}
        </button>
      )}
      {isUnavailable && (
        <div
          data-testid="stl-unavailable"
          className="text-text-secondary flex h-full w-full items-center justify-center p-4 text-center text-sm"
        >
          {localize('com_ui_stl_unavailable')}
        </div>
      )}
    </div>
  );
}
