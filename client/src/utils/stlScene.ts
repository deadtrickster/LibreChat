/**
 * Camera and ground math for the STL viewer, kept free of three.js so the fit
 * can be asserted in jsdom. Every model lands centred, fully in frame, whatever
 * unit scale it was exported at.
 */

export type StlVec3 = [number, number, number];

export const STL_CAMERA_FOV = 45;
/** Breathing room between the model's bounding sphere and the frame. */
const FIT_MARGIN = 1.15;
/** A zero-extent model still needs a positive sphere to divide by. */
const MIN_RADIUS = 1e-3;
/** The camera looks from the front, right and above. */
const VIEW_DIRECTION: StlVec3 = [1, 0.8, 1];

export interface StlBounds {
  min: StlVec3;
  max: StlVec3;
  size: StlVec3;
}

export interface StlCameraFit {
  center: StlVec3;
  radius: number;
  distance: number;
  near: number;
  far: number;
  position: StlVec3;
  target: StlVec3;
}

export interface StlGroundGrid {
  size: number;
  divisions: number;
  position: StlVec3;
}

const normalize = ([x, y, z]: StlVec3): StlVec3 => {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
};

/** A camera that fits `bounds` in frame from a fixed three-quarter view. */
export function fitStlCamera(bounds: StlBounds, fovDegrees = STL_CAMERA_FOV): StlCameraFit {
  const center: StlVec3 = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const halfDiagonal = Math.hypot(bounds.size[0], bounds.size[1], bounds.size[2]) / 2;
  const radius = Math.max(halfDiagonal, MIN_RADIUS);
  const halfFov = (fovDegrees * Math.PI) / 360;
  const distance = (radius / Math.sin(halfFov)) * FIT_MARGIN;
  const direction = normalize(VIEW_DIRECTION);
  const position: StlVec3 = [
    center[0] + direction[0] * distance,
    center[1] + direction[1] * distance,
    center[2] + direction[2] * distance,
  ];
  return {
    center,
    radius,
    distance,
    near: radius / 100,
    far: distance + radius * 10,
    position,
    target: center,
  };
}

/** A ground grid under the model, wide enough to read as a floor at any scale. */
export function stlGroundGrid(bounds: StlBounds): StlGroundGrid {
  const span = Math.max(bounds.size[0], bounds.size[1], bounds.size[2], MIN_RADIUS);
  return {
    size: span * 1.5,
    divisions: 20,
    position: [
      (bounds.min[0] + bounds.max[0]) / 2,
      bounds.min[1],
      (bounds.min[2] + bounds.max[2]) / 2,
    ],
  };
}
