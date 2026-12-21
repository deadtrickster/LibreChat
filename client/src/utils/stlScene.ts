/**
 * Camera and ground math for the STL viewer, kept free of three.js so the fit
 * can be asserted in jsdom. Every model lands centred, fully in frame, whatever
 * unit scale it was exported at.
 *
 * The scene is Z-up: printing files sit on the XY plate and grow along +Z, so
 * the camera, the plate and the pivot all use that frame.
 */

export type StlVec3 = [number, number, number];

export const STL_CAMERA_FOV = 45;
/** Printing files are Z-up; three's defaults assume Y-up. */
export const STL_UP: StlVec3 = [0, 0, 1];
/** Breathing room between the model's bounding sphere and the frame. */
const FIT_MARGIN = 1.15;
/** A zero-extent model still needs a positive sphere to divide by. */
const MIN_RADIUS = 1e-3;
/** Front-right-above in Z-up terms: +X right, -Y towards the viewer, +Z up. */
export const STL_VIEW_DIRECTION: StlVec3 = [1, -1, 0.8];
/** GridHelper lies in XZ; a quarter turn about X lays it in the XY plate. */
export const STL_GRID_ROTATION_X = Math.PI / 2;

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
  /** Radians about X, so the helper lies in the XY plate. */
  rotationX: number;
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
  const direction = normalize(STL_VIEW_DIRECTION);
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

/** The build plate under the model: XY, at the part's bottom face. */
export function stlGroundGrid(bounds: StlBounds): StlGroundGrid {
  const footprint = Math.max(bounds.size[0], bounds.size[1], MIN_RADIUS);
  return {
    size: footprint * 1.5,
    divisions: 20,
    position: [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      bounds.min[2],
    ],
    rotationX: STL_GRID_ROTATION_X,
  };
}
