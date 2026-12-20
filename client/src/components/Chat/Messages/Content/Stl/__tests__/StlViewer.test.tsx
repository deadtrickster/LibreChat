import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';

const mockFailWebGL = { current: false };
const mockControls = {
  addEventListener: jest.fn(),
  removeEventListener: jest.fn(),
  target: { set: jest.fn() },
  update: jest.fn(),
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
  updateProjectionMatrix: jest.fn(),
  lookAt: jest.fn(),
};
const mockGeometry = {
  setAttribute: jest.fn(),
  computeVertexNormals: jest.fn(),
  dispose: jest.fn(),
};
const mockMesh = { name: 'mesh' };
const mockGrid = { position: { set: jest.fn() } };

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
  HemisphereLight: jest.fn(() => ({ light: 'hemisphere' })),
  DirectionalLight: jest.fn(() => ({ position: { set: jest.fn() }, light: 'directional' })),
  AmbientLight: jest.fn(() => ({ light: 'ambient' })),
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

beforeEach(() => {
  mockFailWebGL.current = false;
  mockRenderer.domElement = document.createElement('canvas');
  mockScene.add.mockClear();
  mockRenderer.render.mockClear();
  mockControls.target.set.mockClear();
  mockMaterial.wireframe = false;
});

describe('StlViewer', () => {
  it('fits the camera to the model and puts a mesh and a ground grid in the scene', async () => {
    render(
      <StlViewer
        positions={positions}
        bounds={{ min: [0, 0, 0], max: [40, 20.5, 12], size: [40, 20.5, 12] }}
      />,
    );

    const three = jest.requireMock<Record<string, jest.Mock>>('three');
    // Geometry comes from the parsed triangles, not a second parse in three.
    expect(three.BufferAttribute).toHaveBeenCalledWith(positions, 3);
    expect(mockGeometry.computeVertexNormals).toHaveBeenCalled();
    expect(mockScene.add).toHaveBeenCalledWith(mockMesh);
    expect(mockScene.add).toHaveBeenCalledWith(mockGrid);
    // GridHelper spans the model's bounds, sitting under it.
    expect(three.GridHelper).toHaveBeenCalledWith(60, 20, expect.any(Number), expect.any(Number));
    expect(mockGrid.position.set).toHaveBeenCalledWith(20, 0, 6);
    // The camera is placed on the fit diagonal and looks at the centre.
    expect(mockCamera.position.set).toHaveBeenCalledTimes(1);
    const [px, py, pz] = mockCamera.position.set.mock.calls[0] as [number, number, number];
    expect(px).toBeGreaterThan(0);
    expect(py).toBeGreaterThan(0);
    expect(pz).toBeGreaterThan(0);
    expect(mockCamera.near).toBeGreaterThan(0);
    expect(mockCamera.far).toBeGreaterThan(mockCamera.near);
    expect(mockControls.target.set).toHaveBeenCalledWith(20, 10.25, 6);
    expect(mockControls.enableDamping).toBe(true);
    expect(mockControls.screenSpacePanning).toBe(true);
    // The first frame is painted on the next animation frame.
    await waitFor(() => expect(mockRenderer.render).toHaveBeenCalledWith(mockScene, mockCamera));
  });

  it('toggles the wireframe on the existing material', () => {
    const bounds = {
      min: [0, 0, 0] as [number, number, number],
      max: [1, 1, 1] as [number, number, number],
      size: [1, 1, 1] as [number, number, number],
    };
    const view = render(<StlViewer positions={positions} bounds={bounds} wireframe={false} />);
    expect(mockMaterial.wireframe).toBe(false);

    view.rerender(<StlViewer positions={positions} bounds={bounds} wireframe />);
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
    expect(onUnavailable).toHaveBeenCalledWith('webgl');
  });

  it('hands the first painted frame back as a thumbnail and disposes on unmount', async () => {
    const onThumbnail = jest.fn();
    const view = render(
      <StlViewer
        positions={positions}
        bounds={{ min: [0, 0, 0], max: [40, 20.5, 12], size: [40, 20.5, 12] }}
        onThumbnail={onThumbnail}
      />,
    );

    await waitFor(() => expect(onThumbnail).toHaveBeenCalled());
    view.unmount();
    expect(mockGeometry.dispose).toHaveBeenCalled();
    expect(mockMaterial.dispose).toHaveBeenCalled();
    expect(mockRenderer.dispose).toHaveBeenCalled();
    expect(mockControls.dispose).toHaveBeenCalled();
  });
});
