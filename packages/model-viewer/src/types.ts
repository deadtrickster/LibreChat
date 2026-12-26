export type ModelVec3 = [number, number, number];

export interface ModelBounds {
  min: ModelVec3;
  max: ModelVec3;
  size: ModelVec3;
}

export interface ModelViewerBBox extends ModelBounds {
  /** Human-readable extent in millimetres. */
  label: string;
}

export type ModelTheme = 'light' | 'dark' | 'auto';
export type ModelUnavailableReason = 'webgl' | 'lost';
export type ModelDoubleTap = 'pivot' | 'reset' | 'none';

export interface ModelViewerOptions {
  /** Fetch the model from this URL. `name` selects the loader by extension. */
  url?: string;
  /** Raw STL, 3MF or OBJ bytes. `name` selects the loader by extension. */
  bytes?: ArrayBuffer | ArrayBufferView;
  /** Already-parsed STL triangles (nine floats per triangle), for callers with their own parser. */
  positions?: Float32Array;
  /** Bounds for already-parsed positions; computed from positions when omitted. */
  bounds?: ModelBounds;
  /** File name or extension used to choose STL, 3MF or OBJ. */
  name?: string;
  /** Known byte length, checked before a URL fetch. */
  size?: number;
  theme?: ModelTheme;
  wireframe?: boolean;
  maxBytes?: number;
  maxTriangles?: number;
  /** What a touch double-tap does; `pivot` raycasts the model, `reset` refits the camera. */
  doubleTap?: ModelDoubleTap;
  /** Class applied to the canvas; defaults to the Tailwind full-size/touch-none classes. */
  canvasClass?: string;
  fallbackWidth?: number;
  fallbackHeight?: number;
  /** The first painted frame as a PNG data URL, or null when the canvas cannot be read. */
  onThumbnail?: (dataUrl: string | null) => void;
  /** `webgl` when the browser refused a context, `lost` when it dropped one. */
  onUnavailable?: (reason: ModelUnavailableReason) => void;
}

export interface ModelViewerHandle {
  /** Resolves once a URL/bytes model has mounted; already resolved for positions. */
  readonly ready: Promise<void>;
  reset(): void;
  setWireframe(on: boolean): void;
  dispose(): void;
  readonly bbox: ModelViewerBBox;
  readonly triangles: number;
}
