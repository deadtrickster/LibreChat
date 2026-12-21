import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockFailWebGL = { current: false };
const mockControls = {
  addEventListener: jest.fn(),
  removeEventListener: jest.fn(),
  target: { set: jest.fn() },
  update: jest.fn(),
  saveState: jest.fn(),
  reset: jest.fn(),
  dispose: jest.fn(),
  enableDamping: false,
  dampingFactor: 0,
  screenSpacePanning: false,
  minDistance: 0,
  maxDistance: 0,
  rotateSpeed: 0,
  zoomSpeed: 0,
  panSpeed: 0,
};
const mockMaterial = { wireframe: false, dispose: jest.fn() };
const mockScene = { add: jest.fn(), children: [] as unknown[] };
const mockRenderer = {
  domElement: document.createElement('canvas'),
  setPixelRatio: jest.fn(),
  setClearColor: jest.fn(),
  setSize: jest.fn(),
  render: jest.fn(),
  dispose: jest.fn(),
  forceContextLoss: jest.fn(),
};
const mockCamera = {
  aspect: 1,
  near: 0,
  far: 0,
  position: { set: jest.fn() },
  up: { set: jest.fn() },
  updateProjectionMatrix: jest.fn(),
  lookAt: jest.fn(),
};
const mockGeometry = {
  setAttribute: jest.fn(),
  computeVertexNormals: jest.fn(),
  dispose: jest.fn(),
};
const mockMesh = { name: 'mesh' };
const mockGrid = { position: { set: jest.fn() }, rotation: { x: 0 } };
const mockAxes = { position: { set: jest.fn() }, name: 'axes' };
const mockHemisphere = { position: { set: jest.fn() }, name: 'hemisphere' };
const mockRaycaster = {
  setFromCamera: jest.fn(),
  intersectObject: jest.fn<Array<{ point: { x: number; y: number; z: number } }>, unknown[]>(),
};

jest.mock('three', () => ({
  WebGLRenderer: jest.fn(() => {
    if (mockFailWebGL.current) {
      throw new Error('WebGL is not available');
    }
    return mockRenderer;
  }),
  Scene: jest.fn(() => mockScene),
  PerspectiveCamera: jest.fn((fov: number, aspect: number, near: number, far: number) => {
    mockCamera.aspect = aspect;
    mockCamera.near = near;
    mockCamera.far = far;
    return mockCamera;
  }),
  BufferGeometry: jest.fn(() => mockGeometry),
  BufferAttribute: jest.fn((array: Float32Array, itemSize: number) => ({ array, itemSize })),
  MeshStandardMaterial: jest.fn(() => mockMaterial),
  Mesh: jest.fn(() => mockMesh),
  GridHelper: jest.fn(() => mockGrid),
  AxesHelper: jest.fn(() => mockAxes),
  HemisphereLight: jest.fn(() => mockHemisphere),
  DirectionalLight: jest.fn(() => ({ position: { set: jest.fn() }, light: 'directional' })),
  AmbientLight: jest.fn(() => ({ light: 'ambient' })),
  Vector2: jest.fn((x: number, y: number) => ({
    x,
    y,
    set(nx: number, ny: number) {
      this.x = nx;
      this.y = ny;
    },
  })),
  Raycaster: jest.fn(() => mockRaycaster),
  DoubleSide: 2,
}));

jest.mock('three/examples/jsm/controls/OrbitControls.js', () => ({
  OrbitControls: jest.fn(() => mockControls),
}));

/** English text with `{{0}}`-style options filled in, as i18next renders it. */
jest.mock('~/hooks', () => ({
  useLocalize:
    () =>
    (key: string, options?: Record<string, string>): string => {
      const english = jest.requireActual<Record<string, string>>('~/locales/en/translation.json');
      const template = english[key] ?? key;
      return options
        ? template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name] ?? ''))
        : template;
    },
}));

import StlViewer from '../StlViewer';

const positions = new Float32Array([0, 0, 0, 40, 0, 0, 0, 20.5, 12]);
const bounds = {
  min: [0, 0, 0] as [number, number, number],
  max: [40, 20.5, 12] as [number, number, number],
  size: [40, 20.5, 12] as [number, number, number],
};

beforeEach(() => {
  mockFailWebGL.current = false;
  mockRenderer.domElement = document.createElement('canvas');
  mockScene.add.mockClear();
  mockRenderer.render.mockClear();
  mockControls.target.set.mockClear();
  mockMaterial.wireframe = false;
  mockGrid.rotation.x = 0;
  mockRaycaster.intersectObject.mockReturnValue([]);
});

/** jsdom has no PointerEvent, so a tap is a MouseEvent carrying a pointerType. */
const touchTap = (canvas: HTMLCanvasElement, clientX: number, clientY: number) => {
  const event = new MouseEvent('pointerup', { bubbles: true, clientX, clientY });
  Object.defineProperty(event, 'pointerType', { value: 'touch' });
  canvas.dispatchEvent(event);
};

/** jsdom lays every element out at zero, so give the canvas a rect to hit-test against. */
const sizedCanvas = (container: HTMLElement): HTMLCanvasElement => {
  const canvas = container.querySelector('canvas');
  if (!canvas) {
    throw new Error('the viewer did not mount a canvas');
  }
  canvas.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      width: 640,
      height: 360,
      right: 640,
      bottom: 360,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  return canvas;
};

describe('StlViewer', () => {
  it('fits the camera to the model and puts a mesh and a Z-up plate in the scene', async () => {
    render(<StlViewer positions={positions} bounds={bounds} />);

    const three = jest.requireMock<Record<string, jest.Mock>>('three');
    const orbit = jest.requireMock<{ OrbitControls: jest.Mock }>(
      'three/examples/jsm/controls/OrbitControls.js',
    );
    // Geometry comes from the parsed triangles, not a second parse in three.
    expect(three.BufferAttribute).toHaveBeenCalledWith(positions, 3);
    expect(mockGeometry.computeVertexNormals).toHaveBeenCalled();
    expect(mockScene.add).toHaveBeenCalledWith(mockMesh);
    expect(mockScene.add).toHaveBeenCalledWith(mockGrid);

    // Up is Z, and it is set before OrbitControls exists so orbit turns about Z.
    expect(mockCamera.up.set).toHaveBeenCalledWith(0, 0, 1);
    expect(mockCamera.up.set.mock.invocationCallOrder[0]).toBeLessThan(
      orbit.OrbitControls.mock.invocationCallOrder[0],
    );

    // The plate lies in XY at the part's bottom face, spanning its footprint.
    expect(three.GridHelper).toHaveBeenCalledWith(60, 20, expect.any(Number), expect.any(Number));
    expect(mockGrid.rotation.x).toBeCloseTo(Math.PI / 2, 12);
    expect(mockGrid.position.set).toHaveBeenCalledWith(20, 10.25, 0);

    // An axes cue sits at the plate's corner: X red, Y green, Z blue.
    expect(three.AxesHelper).toHaveBeenCalledWith(12);
    expect(mockScene.add).toHaveBeenCalledWith(mockAxes);
    expect(mockAxes.position.set).toHaveBeenCalledWith(-10, -19.75, 0);

    // The sky half of the hemisphere light points along +Z.
    expect(three.HemisphereLight).toHaveBeenCalledWith(0xffffff, 0x6b7280, 2.2);
    expect(mockHemisphere.position.set).toHaveBeenCalledWith(0, 0, 1);

    // The camera is placed on the fit diagonal, front-right-above in Z-up terms.
    expect(mockCamera.position.set).toHaveBeenCalledTimes(1);
    const [px, py, pz] = mockCamera.position.set.mock.calls[0] as [number, number, number];
    expect(px).toBeGreaterThan(20);
    expect(py).toBeLessThan(10.25);
    expect(pz).toBeGreaterThan(6);
    expect(mockCamera.near).toBeGreaterThan(0);
    expect(mockCamera.far).toBeGreaterThan(mockCamera.near);
    expect(mockControls.target.set).toHaveBeenCalledWith(20, 10.25, 6);
    expect(mockControls.enableDamping).toBe(true);
    expect(mockControls.screenSpacePanning).toBe(true);
    // The fitted view is saved so the reset button has somewhere to go back to.
    expect(mockControls.saveState).toHaveBeenCalled();
    // The first frame is painted on the next animation frame.
    await waitFor(() => expect(mockRenderer.render).toHaveBeenCalledWith(mockScene, mockCamera));
  });

  it('orbits an off-origin part about its own bounding-box centre', () => {
    render(
      <StlViewer
        positions={positions}
        bounds={{ min: [100, 50, 0], max: [120, 60, 5], size: [20, 10, 5] }}
      />,
    );

    expect(mockControls.target.set).toHaveBeenCalledWith(110, 55, 2.5);
  });

  it('offers a reset button that restores the saved view', async () => {
    render(<StlViewer positions={positions} bounds={bounds} />);

    const button = screen.getByTestId('stl-reset-view');
    expect(button).toBeVisible();
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('aria-label', 'Reset view');
    expect(button).toHaveAttribute('title', 'Reset view');
    expect(button).toHaveTextContent('Reset view');
    expect(mockControls.reset).not.toHaveBeenCalled();

    fireEvent.click(button);
    expect(mockControls.reset).toHaveBeenCalled();
  });

  it('aims the pivot at the point double-clicked on the part', async () => {
    const view = render(<StlViewer positions={positions} bounds={bounds} />);
    const canvas = sizedCanvas(view.container);
    mockRaycaster.intersectObject.mockReturnValue([{ point: { x: 101, y: 51, z: 5 } }]);
    mockControls.target.set.mockClear();

    fireEvent.doubleClick(canvas, { clientX: 320, clientY: 180 });

    expect(mockRaycaster.intersectObject).toHaveBeenCalledWith(mockMesh, false);
    expect(mockControls.target.set).toHaveBeenCalledWith(101, 51, 5);
    expect(mockControls.update).toHaveBeenCalled();
  });

  it('aims the pivot on a touch double-tap as well', () => {
    const view = render(<StlViewer positions={positions} bounds={bounds} />);
    const canvas = sizedCanvas(view.container);
    mockRaycaster.intersectObject.mockReturnValue([{ point: { x: 101, y: 51, z: 5 } }]);
    mockControls.target.set.mockClear();

    touchTap(canvas, 320, 180);
    expect(mockControls.target.set).not.toHaveBeenCalled();
    touchTap(canvas, 322, 181);

    expect(mockControls.target.set).toHaveBeenCalledWith(101, 51, 5);
  });

  it('ignores a double-click that misses the part', () => {
    const view = render(<StlViewer positions={positions} bounds={bounds} />);
    const canvas = sizedCanvas(view.container);
    mockRaycaster.intersectObject.mockReturnValue([]);
    mockControls.target.set.mockClear();

    fireEvent.doubleClick(canvas, { clientX: 10, clientY: 10 });

    expect(mockControls.target.set).not.toHaveBeenCalled();
  });

  it('toggles the wireframe on the existing material', () => {
    const tiny = {
      min: [0, 0, 0] as [number, number, number],
      max: [1, 1, 1] as [number, number, number],
      size: [1, 1, 1] as [number, number, number],
    };
    const view = render(<StlViewer positions={positions} bounds={tiny} wireframe={false} />);
    expect(mockMaterial.wireframe).toBe(false);

    view.rerender(<StlViewer positions={positions} bounds={tiny} wireframe />);
    expect(mockMaterial.wireframe).toBe(true);
  });

  it('reports a browser without WebGL instead of throwing', async () => {
    mockFailWebGL.current = true;
    const onUnavailable = jest.fn();
    render(
      <StlViewer
        positions={positions}
        bounds={{ min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] }}
        onUnavailable={onUnavailable}
      />,
    );

    expect(await screen.findByTestId('stl-unavailable')).toBeInTheDocument();
    expect(screen.getByText('3D preview is not available in this browser')).toBeInTheDocument();
    expect(screen.queryByTestId('stl-reset-view')).not.toBeInTheDocument();
    expect(onUnavailable).toHaveBeenCalledWith('webgl');
  });

  it('hands the first painted frame back as a thumbnail and disposes on unmount', async () => {
    const onThumbnail = jest.fn();
    const view = render(
      <StlViewer positions={positions} bounds={bounds} onThumbnail={onThumbnail} />,
    );

    await waitFor(() => expect(onThumbnail).toHaveBeenCalled());
    view.unmount();
    expect(mockGeometry.dispose).toHaveBeenCalled();
    expect(mockMaterial.dispose).toHaveBeenCalled();
    expect(mockRenderer.dispose).toHaveBeenCalled();
    expect(mockControls.dispose).toHaveBeenCalled();
  });
});
