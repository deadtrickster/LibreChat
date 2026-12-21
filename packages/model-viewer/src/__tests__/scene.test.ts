import {
  MODEL_CAMERA_FOV,
  MODEL_GRID_ROTATION_X,
  MODEL_UP,
  MODEL_VIEW_DIRECTION,
  fitModelCamera,
  formatModelDimensions,
  modelGroundGrid,
} from '../scene';
import type { ModelBounds } from '../types';

const box = (
  min: [number, number, number],
  max: [number, number, number],
): ModelBounds => ({
  min,
  max,
  size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
});

describe('fitModelCamera', () => {
  it('centres a model and backs the camera off its bounding sphere', () => {
    const bounds = box([0, 0, 0], [10, 10, 10]);
    const fit = fitModelCamera(bounds);
    const radius = (Math.sqrt(3) * 10) / 2;
    const halfFov = (MODEL_CAMERA_FOV * Math.PI) / 360;

    expect(fit.center).toEqual([5, 5, 5]);
    expect(fit.radius).toBeCloseTo(radius, 6);
    expect(fit.distance).toBeCloseTo((radius / Math.sin(halfFov)) * 1.15, 6);
    const offset = fit.position.map((value, axis) => value - fit.center[axis]);
    expect(Math.hypot(offset[0], offset[1], offset[2])).toBeCloseTo(fit.distance, 6);
    expect(offset[0]).toBeCloseTo(-offset[1], 6);
    expect(offset[2]).toBeLessThan(offset[0]);
    expect(offset[2]).toBeGreaterThan(0);
  });

  it('stands a flat part up, looking down on it in Z-up terms', () => {
    const bounds = box([0, 0, 0], [20, 10, 5]);
    const fit = fitModelCamera(bounds);
    expect(MODEL_UP).toEqual([0, 0, 1]);
    expect(MODEL_VIEW_DIRECTION).toEqual([1, -1, 0.8]);
    expect(fit.position[2]).toBeGreaterThan(bounds.max[2]);
    expect(fit.position[0]).toBeGreaterThan(fit.center[0]);
    expect(fit.position[1]).toBeLessThan(fit.center[1]);
  });

  it('keeps the near plane in front of the camera and the far plane behind the model', () => {
    const fit = fitModelCamera(box([0, 0, 0], [40, 20, 12]));
    expect(fit.near).toBeGreaterThan(0);
    expect(fit.near).toBeLessThan(fit.distance - fit.radius);
    expect(fit.far).toBeGreaterThan(fit.distance + fit.radius);
  });

  it('fits a model placed far from the origin and one of a different unit scale', () => {
    const small = fitModelCamera(box([-1000, -1000, -1000], [-990, -990, -990]));
    expect(small.center).toEqual([-995, -995, -995]);
    expect(small.distance).toBeLessThan(fitModelCamera(box([0, 0, 0], [100, 100, 100])).distance);

    const shifted = fitModelCamera(box([500, 0, 0], [510, 10, 10]));
    expect(shifted.center).toEqual([505, 5, 5]);
    expect(shifted.position[0]).toBeGreaterThan(505);
  });

  it('pivots on the bounding-box centre of an off-origin part', () => {
    const fit = fitModelCamera(box([100, 50, 0], [120, 60, 5]));
    expect(fit.center).toEqual([110, 55, 2.5]);
    expect(fit.target).toEqual([110, 55, 2.5]);
  });

  it('survives a zero-extent model without producing a non-finite camera', () => {
    const fit = fitModelCamera(box([2, 2, 2], [2, 2, 2]));
    expect(Number.isFinite(fit.distance)).toBe(true);
    expect(fit.distance).toBeGreaterThan(0);
    expect(Number.isFinite(fit.near)).toBe(true);
    expect(fit.near).toBeGreaterThan(0);
    expect(fit.position.every(Number.isFinite)).toBe(true);
  });
});

describe('modelGroundGrid', () => {
  it('lays the plate under the part, spanning half again the XY footprint', () => {
    const grid = modelGroundGrid(box([0, 0, 0], [40, 20, 12]));
    expect(grid.size).toBe(60);
    expect(grid.divisions).toBe(20);
    expect(grid.rotationX).toBe(MODEL_GRID_ROTATION_X);
    expect(grid.rotationX).toBeCloseTo(Math.PI / 2, 12);
    expect(grid.position).toEqual([20, 10, 0]);
  });

  it('takes the footprint of a tall part, not its height', () => {
    const grid = modelGroundGrid(box([-10, -5, 0], [10, 5, 80]));
    expect(grid.size).toBe(30);
    expect(grid.position).toEqual([0, 0, 0]);
  });

  it('sits under an off-origin part', () => {
    const grid = modelGroundGrid(box([100, 50, 0], [120, 60, 5]));
    expect(grid.size).toBe(30);
    expect(grid.position).toEqual([110, 55, 0]);
  });
});

describe('formatModelDimensions', () => {
  it('rounds near-whole millimetres and keeps one decimal otherwise', () => {
    expect(formatModelDimensions([40, 20.5, 12])).toBe('40 × 20.5 × 12 mm');
    expect(formatModelDimensions([0, 0, 0])).toBe('0 × 0 × 0 mm');
  });
});
