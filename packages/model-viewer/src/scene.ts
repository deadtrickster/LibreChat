/**
 * Camera and ground math for the viewer, kept free of three.js so the fit can
 * be asserted without WebGL. Every model lands centred, fully in frame,
 * whatever unit scale it was exported at.
 *
 * The scene is Z-up: printing files sit on the XY plate and grow along +Z, so
 * the camera, the plate and the pivot all use that frame.
 */
import type { ModelBounds, ModelVec3 } from './types';

export type ModelCameraFit = {
  center: ModelVec3;
  radius: number;
  distance: number;
  near: number;
  far: number;
  position: ModelVec3;
  target: ModelVec3;
};

export type ModelGroundGrid = {
  size: number;
  divisions: number;
  position: ModelVec3;
  /** Radians about X, so the helper lies in the XY plate. */
  rotationX: number;
};

export const MODEL_CAMERA_FOV: number = 45;
/** Printing files are Z-up; three's defaults assume Y-up. */
export const MODEL_UP: ModelVec3 = [0, 0, 1];
/** Breathing room between the model's bounding sphere and the frame. */
const FIT_MARGIN = 1.15;
/** A zero-extent model still needs a positive sphere to divide by. */
const MIN_RADIUS = 1e-3;
/** Front-right-above in Z-up terms: +X right, -Y towards the viewer, +Z up. */
export const MODEL_VIEW_DIRECTION: ModelVec3 = [1, -1, 0.8];
/** GridHelper lies in XZ; a quarter turn about X lays it in the XY plate. */
export const MODEL_GRID_ROTATION_X: number = Math.PI / 2;

const normalize = ([x, y, z]: ModelVec3): ModelVec3 => {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
};

/** A camera that fits `bounds` in frame from a fixed three-quarter view. */
export function fitModelCamera(
  bounds: ModelBounds,
  fovDegrees: number = MODEL_CAMERA_FOV,
): ModelCameraFit {
  const center: ModelVec3 = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const halfDiagonal = Math.hypot(bounds.size[0], bounds.size[1], bounds.size[2]) / 2;
  const radius = Math.max(halfDiagonal, MIN_RADIUS);
  const halfFov = (fovDegrees * Math.PI) / 360;
  const distance = (radius / Math.sin(halfFov)) * FIT_MARGIN;
  const direction = normalize(MODEL_VIEW_DIRECTION);
  const position: ModelVec3 = [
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
export function modelGroundGrid(bounds: ModelBounds): ModelGroundGrid {
  const footprint = Math.max(bounds.size[0], bounds.size[1], MIN_RADIUS);
  return {
    size: footprint * 1.5,
    divisions: 20,
    position: [
      (bounds.min[0] + bounds.max[0]) / 2,
      (bounds.min[1] + bounds.max[1]) / 2,
      bounds.min[2],
    ],
    rotationX: MODEL_GRID_ROTATION_X,
  };
}

function fmtMm(n: number): string {
  if (!Number.isFinite(n)) {
    return '0';
  }
  return Math.abs(n - Math.round(n)) < 0.05 ? String(Math.round(n)) : n.toFixed(1);
}

/** The bounding box as text, in millimetres. */
export function formatModelDimensions(size: ModelVec3): string {
  return `${fmtMm(size[0])} × ${fmtMm(size[1])} × ${fmtMm(size[2])} mm`;
}
