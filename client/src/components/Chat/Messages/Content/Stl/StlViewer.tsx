import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { StlBounds } from '~/utils/stlScene';
import { fitStlCamera, stlGroundGrid, STL_CAMERA_FOV } from '~/utils/stlScene';
import { useLocalize } from '~/hooks';

/** Fallback canvas size when the host has no layout yet (jsdom, a hidden panel). */
const FALLBACK_WIDTH = 640;
const FALLBACK_HEIGHT = 360;
const THUMBNAIL_WIDTH = 320;
const THUMBNAIL_HEIGHT = 200;
const MODEL_COLOR = 0x8aa0b8;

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
    scene.add(new THREE.Mesh(geometry, material));

    const gridHelper = new THREE.GridHelper(grid.size, grid.divisions, MODEL_COLOR, MODEL_COLOR);
    gridHelper.position.set(...grid.position);
    scene.add(gridHelper);

    /* Soft, even light: a sky/ground pair plus a key and a fill, so a face turned
     * away from the key still reads. */
    scene.add(new THREE.HemisphereLight(0xffffff, 0x6b7280, 2.2));
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(...fit.position);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 0.8);
    fill.position.set(fit.center[0] - fit.radius, fit.center[1] - fit.radius, fit.center[2]);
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

    return () => {
      if (frame != null) {
        cancelAnimationFrame(frame);
      }
      observer?.disconnect();
      controls.removeEventListener('change', drawSoon);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      controls.dispose();
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      materialRef.current = null;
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
    <div className={className}>
      <div
        ref={hostRef}
        data-testid="stl-viewer"
        data-wireframe={String(wireframe)}
        className="h-full w-full"
      />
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
