# @letibot/model-viewer

One framework-free 3D model viewer for STL, 3MF and OBJ, shared by LibreChat and artifactd.
It renders into any DOM container with three.js and ships as a single ES module. `three`
stays a peer dependency so the consuming app controls its own three version and chunk.

## Usage

```ts
import { mountModelViewer } from '@letibot/model-viewer';

const viewer = mountModelViewer(container, {
  url: '/artifacts/part.stl',
  name: 'part.stl',
  theme: 'auto',
});
await viewer.ready;
viewer.setWireframe(true);
console.log(viewer.bbox.label, viewer.triangles);
viewer.dispose();
```

Callers that already parsed an STL can pass triangles synchronously:

```ts
const viewer = mountModelViewer(container, {
  positions: new Float32Array([/* nine floats per triangle */]),
  bounds: { min: [0, 0, 0], max: [40, 20, 12], size: [40, 20, 12] },
});
```

`positions` mounts synchronously. `bytes` and `url` return a handle immediately and finish
parsing and mounting through `ready`. `bytes` accepts an `ArrayBuffer` or any typed-array
view; `name` chooses the loader by `.stl`, `.3mf` or `.obj` extension.

## Handle

- `ready` — resolves once a `bytes`/`url` model has mounted; already resolved for `positions`.
- `reset()` — restores the fitted camera view.
- `setWireframe(on)` — toggles wireframe on the existing model material.
- `dispose()` — stops drawing, removes listeners and the canvas, and disposes geometry,
  materials and the renderer.
- `bbox` — `{ min, max, size, label }`; `label` is formatted in millimetres.
- `triangles` — triangle count after parsing.

## Options

- `url`, `bytes`, `positions`, `bounds`, `name`, `size`
- `theme`: `'light' | 'dark' | 'auto'` (default `auto`, follows `prefers-color-scheme`)
- `wireframe`, `maxBytes`, `maxTriangles`
- `doubleTap`: `'pivot' | 'reset' | 'none'` (default `pivot`; artifactd uses `none` so its
  own gesture layer owns the double-tap)
- `canvasClass`, `fallbackWidth`, `fallbackHeight`
- `onThumbnail(dataUrl | null)` — first painted frame as a small PNG data URL
- `onUnavailable('webgl' | 'lost')` — context refusal or loss

## Limits

Defaults are `MAX_MODEL_BYTES = 64 * 1024 * 1024` and
`MAX_MODEL_TRIANGLES = 1_500_000`. Oversized input throws `ModelLimitError` with `code`
`too_large` or `too_many_triangles`. Callers can pass their own caps; LibreChat keeps its
existing 50 MB / 500k parser caps in `client/src/utils/stl.ts`.

## Scene

The scene is Z-up: camera fit uses `MODEL_CAMERA_FOV = 45`, `MODEL_UP = [0, 0, 1]`,
`MODEL_VIEW_DIRECTION = [1, -1, 0.8]`, the plate lies in XY at `bounds.min[2]` with
`max(size.x, size.y) * 1.5` and `MODEL_GRID_ROTATION_X = Math.PI / 2`, axes sit at a plate
corner at `grid.size * 0.2`, and the hemisphere light is `(0xffffff, 0x6b7280, 2.2)`.

`fitModelCamera`, `modelGroundGrid`, `formatModelDimensions` and the constants are exported
so callers and tests can assert the fit without WebGL.

## Build and test

```sh
npm run build
npm run typecheck
npm test -- --runInBand
```

`three` and `three/examples/jsm/...` are externalized. STL/3MF/OBJ loaders are imported
dynamically, so the positions-only path never loads loader classes and the package emits one
ES module.
