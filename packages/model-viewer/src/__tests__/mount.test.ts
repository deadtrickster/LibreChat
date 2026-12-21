/**
 * @jest-environment jsdom
 */
import {
  MAX_MODEL_BYTES,
  ModelLimitError,
  modelColors,
  mountModelViewer,
  toArrayBuffer,
} from '../index';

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
  DirectionalLight: jest.fn(() => ({ position: { set: jest.fn() } })),
  Vector2: jest.fn((x: number, y: number) => ({ x, y })),
  Raycaster: jest.fn(() => mockRaycaster),
  DoubleSide: 2,
}));

jest.mock('three/examples/jsm/controls/OrbitControls.js', () => ({
  OrbitControls: jest.fn(() => mockControls),
}));

const positions = new Float32Array([0, 0, 0, 40, 0, 0, 0, 20.5, 12]);
const bounds = {
  min: [0, 0, 0] as [number, number, number],
  max: [40, 20.5, 12] as [number, number, number],
  size: [40, 20.5, 12] as [number, number, number],
};

const touchTap = (canvas: HTMLCanvasElement, clientX: number, clientY: number) => {
  const event = new MouseEvent('pointerup', { bubbles: true, clientX, clientY });
  Object.defineProperty(event, 'pointerType', { value: 'touch' });
  canvas.dispatchEvent(event);
};

beforeEach(() => {
  mockFailWebGL.current = false;
  mockRenderer.domElement = document.createElement('canvas');
  mockScene.add.mockClear();
  mockRenderer.render.mockClear();
  mockControls.target.set.mockClear();
  mockControls.reset.mockClear();
  mockControls.dispose.mockClear();
  mockMaterial.wireframe = false;
  mockMaterial.dispose.mockClear();
  mockGeometry.dispose.mockClear();
  mockRenderer.dispose.mockClear();
  mockGrid.rotation.x = 0;
  mockRaycaster.intersectObject.mockReturnValue([]);
});

describe('mountModelViewer positions', () => {
  it('mounts synchronously, fits the camera and reports bounds', async () => {
    const host = document.createElement('div');
    const handle = mountModelViewer(host, { positions, bounds });

    await expect(handle.ready).resolves.toBeUndefined();
    expect(handle.triangles).toBe(1);
    expect(handle.bbox.label).toBe('40 × 20.5 × 12 mm');
    expect(handle.bbox.min).toEqual([0, 0, 0]);
    expect(host.querySelector('canvas')).toBe(mockRenderer.domElement);
    expect(mockControls.saveState).toHaveBeenCalled();
    expect(mockCamera.up.set.mock.invocationCallOrder[0]).toBeLessThan(
      jest.requireMock<{ OrbitControls: jest.Mock }>(
        'three/examples/jsm/controls/OrbitControls.js',
      ).OrbitControls.mock.invocationCallOrder[0],
    );
    expect(mockCamera.position.set).toHaveBeenCalledTimes(1);
    expect(mockControls.target.set).toHaveBeenCalledWith(20, 10.25, 6);
    expect(mockGrid.position.set).toHaveBeenCalledWith(20, 10.25, 0);
    expect(mockAxes.position.set).toHaveBeenCalledWith(-10, -19.75, 0);
    expect(mockHemisphere.position.set).toHaveBeenCalledWith(0, 0, 1);
    handle.dispose();
  });

  it('resets the saved view and toggles the existing material', () => {
    const host = document.createElement('div');
    const handle = mountModelViewer(host, { positions, bounds, wireframe: false });
    expect(mockMaterial.wireframe).toBe(false);
    handle.setWireframe(true);
    expect(mockMaterial.wireframe).toBe(true);
    handle.reset();
    expect(mockControls.reset).toHaveBeenCalled();
    handle.dispose();
  });

  it('aims the pivot on double-click and ignores a miss', () => {
    const host = document.createElement('div');
    const handle = mountModelViewer(host, { positions, bounds });
    const canvas = host.querySelector('canvas') as HTMLCanvasElement;
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360, x: 0, y: 0 }) as DOMRect;
    mockControls.target.set.mockClear();
    mockRaycaster.intersectObject.mockReturnValue([{ point: { x: 101, y: 51, z: 5 } }]);
    canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 320, clientY: 180 }));
    expect(mockRaycaster.intersectObject).toHaveBeenCalledWith(mockMesh, false);
    expect(mockControls.target.set).toHaveBeenCalledWith(101, 51, 5);

    mockControls.target.set.mockClear();
    mockRaycaster.intersectObject.mockReturnValue([]);
    canvas.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 10, clientY: 10 }));
    expect(mockControls.target.set).not.toHaveBeenCalled();
    handle.dispose();
  });

  it('turns touch double-tap into a reset when asked', () => {
    const host = document.createElement('div');
    const handle = mountModelViewer(host, { positions, bounds, doubleTap: 'reset' });
    const canvas = host.querySelector('canvas') as HTMLCanvasElement;
    touchTap(canvas, 320, 180);
    expect(mockControls.reset).not.toHaveBeenCalled();
    touchTap(canvas, 322, 181);
    expect(mockControls.reset).toHaveBeenCalled();
    handle.dispose();
  });

  it('does not register touch double-tap when disabled', () => {
    const host = document.createElement('div');
    const canvas = mockRenderer.domElement;
    const spy = jest.spyOn(canvas, 'addEventListener');
    const handle = mountModelViewer(host, { positions, bounds, doubleTap: 'none' });
    expect(spy.mock.calls.some(([type]) => type === 'pointerup')).toBe(false);
    handle.dispose();
  });

  it('reports a browser without WebGL and throws', () => {
    mockFailWebGL.current = true;
    const host = document.createElement('div');
    const onUnavailable = jest.fn();
    expect(() =>
      mountModelViewer(host, {
        positions,
        bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
        onUnavailable,
      }),
    ).toThrow('WebGL is not available');
    expect(onUnavailable).toHaveBeenCalledWith('webgl');
  });

  it('disposes geometry, material, controls and renderer', () => {
    const host = document.createElement('div');
    const handle = mountModelViewer(host, { positions, bounds });
    handle.dispose();
    expect(mockGeometry.dispose).toHaveBeenCalled();
    expect(mockMaterial.dispose).toHaveBeenCalled();
    expect(mockControls.dispose).toHaveBeenCalled();
    expect(mockRenderer.dispose).toHaveBeenCalled();
    expect(host.querySelector('canvas')).toBeNull();
  });
});

describe('mountModelViewer limits', () => {
  it('rejects bytes over the byte cap before parsing', () => {
    const host = document.createElement('div');
    const bytes = new ArrayBuffer(MAX_MODEL_BYTES + 1);
    expect(() => mountModelViewer(host, { bytes, name: 'part.stl' })).toThrow(ModelLimitError);
  });

  it('rejects a known size over the cap before fetching', () => {
    const host = document.createElement('div');
    expect(() =>
      mountModelViewer(host, { url: 'https://example.test/part.stl', size: MAX_MODEL_BYTES + 1 }),
    ).toThrow(ModelLimitError);
  });

  it('requires a source', () => {
    const host = document.createElement('div');
    expect(() => mountModelViewer(host, {})).toThrow('model viewer requires url, bytes or positions');
  });
});

describe('helpers', () => {
  it('copies a typed-array view into an ArrayBuffer', () => {
    const view = new Uint8Array([1, 2, 3, 4]).subarray(1, 3);
    const buf = toArrayBuffer(view);
    expect(buf.byteLength).toBe(2);
    expect(Array.from(new Uint8Array(buf))).toEqual([2, 3]);
  });

  it('has light and dark model colors', () => {
    expect(modelColors('light').model).toBe(0x8aa0b8);
    expect(modelColors('dark').model).not.toBe(modelColors('light').model);
  });
});
