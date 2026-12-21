/**
 * The STL viewer's camera and ground math now lives in @letibot/model-viewer.
 * These aliases keep the existing client imports and tests on the old names.
 */
export {
  MODEL_CAMERA_FOV as STL_CAMERA_FOV,
  MODEL_GRID_ROTATION_X as STL_GRID_ROTATION_X,
  MODEL_UP as STL_UP,
  MODEL_VIEW_DIRECTION as STL_VIEW_DIRECTION,
  fitModelCamera as fitStlCamera,
  modelGroundGrid as stlGroundGrid,
} from '@letibot/model-viewer';
export type {
  ModelBounds as StlBounds,
  ModelCameraFit as StlCameraFit,
  ModelGroundGrid as StlGroundGrid,
  ModelVec3 as StlVec3,
} from '@letibot/model-viewer';
