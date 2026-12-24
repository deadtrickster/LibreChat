/**
 * The page inside the CAD card's sandboxed iframe. `buildCadFrameHtml` inlines three-cad-viewer's
 * minified ESM and CSS (fetched by the parent from `/cad-viewer/`) into one `srcdoc`; nothing in
 * the frame touches the network. `cadFrameMain` is serialised with `toString()`, so it runs in
 * the frame's own window and holds no closure references.
 */
import { CAD_FRAME_CSP } from './pin';

/** The bundle's trailing `export{local as Name,...}` becomes `window.__TCV__ = {Name: local,...}`. */
export function patchCadBundle(bundle: string): string {
  const match = /export\s*\{([^}]*)\}\s*;?/g;
  let last: RegExpExecArray | null = null;
  let found: RegExpExecArray | null;
  while ((found = match.exec(bundle)) != null) {
    last = found;
  }
  if (!last) {
    throw new Error('three-cad-viewer bundle has no export list to patch');
  }
  const entries = last[1]
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const parts = entry.split(/\s+as\s+/);
      const local = parts[0].trim();
      const exported = (parts[1] ?? parts[0]).trim();
      return `${JSON.stringify(exported)}: ${local}`;
    });
  const before = bundle.slice(0, last.index);
  const after = bundle.slice(last.index + last[0].length);
  return `${before};window.__TCV__={${entries.join(',')}};${after}`;
}

/** The CSS that makes the viewer fill the frame with the canvas alone (the card owns the chrome). */
export const CAD_FRAME_CSS = `
html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: transparent; }
#app { position: absolute; inset: 0; width: 100%; height: 100%; }
#app .tcv_cad_viewer { width: 100% !important; height: 100% !important; border: none !important; background: transparent !important; }
#app .tcv_cad_navigation, #app .tcv_cad_toolbar, #app .tcv_cad_info_wrapper, #app .tcv_cad_help,
#app .tcv_cad_animation, #app .tcv_panel, #app .tcv_warning_banner, #app .tcv_mat_editor { display: none !important; }
#app .tcv_cad_body { width: 100% !important; height: 100% !important; display: block !important; }
#app .tcv_cad_view { width: 100% !important; height: 100% !important; }
#app canvas { display: block; width: 100% !important; height: 100% !important; }
`;

export interface CadFrameAssets {
  /** `three-cad-viewer.esm.min.js`, as vendored. */
  bundle: string;
  /** `three-cad-viewer.css`, as vendored. */
  css: string;
}

/** The frame's `srcdoc`: CSP, the vendored CSS, the patched bundle, our page script. */
export function buildCadFrameHtml(
  assets: CadFrameAssets,
  theme: 'light' | 'dark' = 'light',
): string {
  const patched = patchCadBundle(assets.bundle);
  const main = `(${cadFrameMain.toString()})();`;
  return `<!DOCTYPE html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${CAD_FRAME_CSP}" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
<style>${assets.css}</style>
<style>${CAD_FRAME_CSS}</style>
<script type="module">${patched}</script>
</head>
<body>
<div id="app"></div>
<script type="module">${main}</script>
</body>
</html>`;
}

/**
 * Runs inside the frame. Everything here is plain ES2019 without spread or destructuring so a
 * compiled `toString()` stays self-contained (no helper references) in the frame.
 */
export function cadFrameMain(): void {
  const parentWindow = window.parent;
  const post = (message: unknown, transfer?: Transferable[]): void => {
    parentWindow.postMessage(message, '*', transfer || []);
  };

  interface GroupLike {
    highlight(flag: boolean): void;
    isSelected?: boolean;
  }
  interface ViewerLike {
    ready?: boolean;
    bb_max?: number;
    rendered?: {
      scene: { children: unknown[] };
      camera: { getCamera(): unknown };
      nestedGroup: { groups: Record<string, GroupLike> };
    };
    renderer: { domElement: HTMLCanvasElement; setPixelRatio(ratio: number): void };
    state: { get(key: string): unknown };
    render(shapes: unknown, renderOptions: unknown, viewerOptions: unknown): void;
    /* Split every solid into face, edge and vertex groups, the ids a pick maps back to a path. */
    toggleGroup(expanded: boolean): void;
    clear(): void;
    resizeCadView(width: number, treeWidth: number, height: number, glass: boolean): void;
    presetCamera(dir: string, zoom?: number | null, notify?: boolean): void;
    update(marker: boolean, notify?: boolean): void;
    dispose(): void;
  }
  interface DisplayLike {
    setTheme(theme: string): unknown;
  }
  interface PartLike {
    name: string;
    body: string;
    color: string;
    alpha: number;
    state: number[];
    arrays: Record<string, ArrayLike<number>>;
  }

  const state = {
    display: null as DisplayLike | null,
    viewer: null as ViewerLike | null,
    modelId: '',
    version: 0,
    parts: [] as PartLike[],
    objects: new Map<string, GroupLike[]>(),
    filter: 'face',
    selectMode: false,
    selected: [] as string[],
    changed: [] as string[],
    theme: document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light',
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    rendered: false,
    attached: false,
  };

  post({ type: 'cad:ready' });

  const normalizeFilter = (value: unknown): string => {
    const word = String(value || 'face');
    return word === 'edge' || word === 'body' || word === 'vertex' || word === 'none'
      ? word
      : 'face';
  };

  const appSize = (): { width: number; height: number } => {
    const root = document.getElementById('app');
    const rect = (root || document.body).getBoundingClientRect();
    return {
      width: Math.max(80, Math.round(rect.width || window.innerWidth || 320)),
      height: Math.max(80, Math.round(rect.height || window.innerHeight || 240)),
    };
  };

  const decodeView = (buffer: ArrayBuffer): { header: { counts?: unknown }; parts: PartLike[] } => {
    const bytes = new Uint8Array(buffer);
    const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (magic !== 'TCV3') {
      throw new Error('not a cad-mcp view.bin');
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const headerLen = dv.getUint32(4, true);
    const headerText = new TextDecoder('utf-8').decode(bytes.subarray(8, 8 + headerLen));
    const header = JSON.parse(headerText) as {
      counts?: unknown;
      parts?: {
        body?: string;
        name?: string;
        color?: string;
        alpha?: number;
        state?: number[];
        arrays?: { name: string; dtype: string; count: number }[];
      }[];
    };
    let pos = 8 + headerLen;
    const parts: PartLike[] = [];
    const entries = header.parts || [];
    for (let p = 0; p < entries.length; p++) {
      const entry = entries[p];
      const arrays: Record<string, ArrayLike<number>> = {};
      const specs = entry.arrays || [];
      for (let a = 0; a < specs.length; a++) {
        const spec = specs[a];
        const count = Number(spec.count) || 0;
        const size = count * 4;
        const chunk = bytes.subarray(pos, pos + size);
        pos += size;
        const out = spec.dtype === 'float32' ? new Float32Array(count) : new Uint32Array(count);
        new Uint8Array(out.buffer).set(chunk);
        arrays[spec.name] = out;
      }
      parts.push({
        body: entry.body || 'body/' + (entry.name || ''),
        name: entry.name || '',
        color: entry.color || '#5b9bd5',
        alpha: Number(entry.alpha) || 1,
        state: Array.isArray(entry.state) ? entry.state : [1, 1],
        arrays,
      });
    }
    return { header, parts };
  };

  const cadPathFromViewerId = (id: string): string | null => {
    const match = /^\/[^/]+\/([^/]+)\/(faces|edges|vertices)\/(?:faces|edges|vertices)_(\d+)$/.exec(
      id,
    );
    if (!match) {
      return null;
    }
    const kind = match[2] === 'faces' ? 'face' : match[2] === 'edges' ? 'edge' : 'vertex';
    return 'body/' + match[1] + '/' + kind + '/' + match[3];
  };

  const buildShapes = (modelId: string, parts: PartLike[]): unknown => {
    const entries = parts.map((part) => ({
      version: 3,
      name: part.name,
      id: '/' + modelId + '/' + part.name,
      type: 'shapes',
      subtype: 'solid',
      color: part.color,
      alpha: part.alpha,
      state: part.state,
      loc: [
        [0, 0, 0],
        [0, 0, 0, 1],
      ],
      bb: null,
      shape: {
        vertices: part.arrays.vertices,
        normals: part.arrays.normals,
        triangles: part.arrays.triangles,
        triangles_per_face: part.arrays.triangles_per_face,
        edges: part.arrays.edges,
        segments_per_edge: part.arrays.segments_per_edge,
        obj_vertices: part.arrays.obj_vertices,
        face_types: part.arrays.face_types,
        edge_types: part.arrays.edge_types,
      },
    }));
    return {
      version: 3,
      name: modelId,
      id: '/' + modelId,
      loc: [
        [0, 0, 0],
        [0, 0, 0, 1],
      ],
      parts: entries,
    };
  };

  const ensureViewer = (): void => {
    if (state.viewer) {
      return;
    }
    const tcv = (window as unknown as { __TCV__?: { Display: unknown; Viewer: unknown } }).__TCV__;
    if (!tcv) {
      throw new Error('the viewer bundle did not load');
    }
    const root = document.getElementById('app') as HTMLElement;
    root.innerHTML = '';
    const size = appSize();
    const base = {
      cadWidth: size.width,
      height: size.height,
      treeWidth: 0,
      treeHeight: 0,
      theme: state.theme,
      tools: false,
      pinning: false,
      glass: false,
      measureTools: false,
      measurementDebug: false,
      selectTool: false,
      explodeTool: false,
      zscaleTool: false,
      zebraTool: false,
      studioTool: false,
    };
    const DisplayCtor = tcv.Display as new (el: HTMLElement, options: unknown) => DisplayLike;
    const ViewerCtor = tcv.Viewer as new (
      display: DisplayLike,
      options: unknown,
      notify: (() => void) | null,
    ) => ViewerLike;
    const display = new DisplayCtor(root, base);
    const viewerOptions = {
      ...base,
      up: 'Z',
      ortho: true,
      control: 'orbit',
      axes: false,
      axes0: false,
      grid: [false, false, false],
      transparent: false,
      blackEdges: false,
      collapse: 0,
    };
    const viewer = new ViewerCtor(display, viewerOptions, () => undefined);
    viewer.renderer.setPixelRatio(state.pixelRatio);
    state.display = display;
    state.viewer = viewer;
  };

  const applyHighlights = (): void => {
    const viewer = state.viewer;
    if (!viewer || !viewer.rendered) {
      return;
    }
    const selected = state.selected.slice();
    const changed = state.changed.slice();
    const onPath = (path: string): boolean => {
      if (selected.indexOf(path) >= 0 || changed.indexOf(path) >= 0) {
        return true;
      }
      /* A selected body outlines every face it holds. */
      for (let i = 0; i < selected.length; i++) {
        const one = selected[i];
        if (one.indexOf('/') === one.lastIndexOf('/') && one.indexOf('body/') === 0) {
          if (path.indexOf(one + '/') === 0) {
            return true;
          }
        }
      }
      return false;
    };
    state.objects.forEach((groups, path) => {
      const on = onPath(path);
      for (let i = 0; i < groups.length; i++) {
        const group = groups[i];
        if (on) {
          group.highlight(true);
        } else {
          group.isSelected = false;
          group.highlight(false);
        }
      }
    });
    viewer.update(true, false);
  };

  const preset = (view: string): void => {
    const names: Record<string, string> = {
      iso: 'iso',
      top: 'top',
      front: 'front',
      right: 'right',
      back: 'rear',
      rear: 'rear',
      left: 'left',
      bottom: 'bottom',
    };
    const viewer = state.viewer;
    if (!viewer || !viewer.rendered) {
      return;
    }
    viewer.presetCamera(names[view] || 'iso', null, false);
    viewer.update(true, false);
  };

  const mapObjects = (viewer: ViewerLike): Map<string, GroupLike[]> => {
    const map = new Map<string, GroupLike[]>();
    if (!viewer.rendered) {
      return map;
    }
    const groups = viewer.rendered.nestedGroup.groups || {};
    const ids = Object.keys(groups);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const path = cadPathFromViewerId(id);
      if (!path) {
        continue;
      }
      const list = map.get(path) || [];
      list.push(groups[id]);
      map.set(path, list);
    }
    return map;
  };

  const resize = (): void => {
    const viewer = state.viewer;
    if (!viewer || !viewer.rendered) {
      return;
    }
    const size = appSize();
    viewer.resizeCadView(size.width, 0, size.height, false);
  };

  const renderModel = (message: { modelId: string; version: number; view: ArrayBuffer }): void => {
    const decoded = decodeView(message.view);
    state.modelId = message.modelId;
    state.version = message.version;
    state.parts = decoded.parts;
    ensureViewer();
    const viewer = state.viewer as ViewerLike;
    const display = state.display as DisplayLike;
    if (state.rendered) {
      viewer.clear();
      state.rendered = false;
    }
    display.setTheme(state.theme);
    viewer.renderer.setPixelRatio(state.pixelRatio);
    const size = appSize();
    const shapes = buildShapes(message.modelId, state.parts);
    viewer.render(
      shapes,
      {
        edgeColor: 0x707070,
        defaultOpacity: 0.5,
        metalness: 0.3,
        roughness: 0.65,
        ambientIntensity: 1,
        directIntensity: 1.1,
      },
      {
        theme: state.theme,
        cadWidth: size.width,
        height: size.height,
        treeWidth: 0,
        tools: false,
        pinning: false,
        glass: false,
        measureTools: false,
        selectTool: false,
        explodeTool: false,
        zscaleTool: false,
        zebraTool: false,
        studioTool: false,
        up: 'Z',
        ortho: true,
        control: 'orbit',
        axes: false,
        axes0: false,
        grid: [false, false, false],
        transparent: false,
        blackEdges: false,
        collapse: 0,
      },
    );
    viewer.toggleGroup(true);
    state.objects = mapObjects(viewer);
    state.rendered = true;
    resize();
    applyHighlights();
    post({
      type: 'cad:rendered',
      modelId: message.modelId,
      version: message.version,
      counts: decoded.header.counts || null,
    });
  };

  const pick = (clientX: number, clientY: number, shift: boolean): void => {
    const viewer = state.viewer;
    if (!viewer || !viewer.rendered || state.filter === 'none') {
      return;
    }
    const three = (window as unknown as { THREE?: any }).THREE;
    if (!three) {
      return;
    }
    const canvas = viewer.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return;
    }
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) {
      return;
    }
    const camera = viewer.rendered.camera.getCamera();
    const rc = new three.Raycaster();
    rc.camera = camera;
    rc.setFromCamera({ x: (x / rect.width) * 2 - 1, y: -(y / rect.height) * 2 + 1 }, camera);
    const filter = state.filter;
    /* FAT lines measure their threshold in screen pixels (linewidth + threshold)/2. */
    rc.params.Line2 = { threshold: filter === 'edge' ? 24 : 4 };
    rc.params.Points = { threshold: Math.max(0.5, (viewer.bb_max || 20) / 30) };
    const root = viewer.rendered.scene.children[0];
    const hits = rc.intersectObjects([root], true) as {
      object: any;
      distance: number;
      point?: any;
      pointOnLine?: any;
    }[];
    const paths: string[] = [];
    const pushPath = (path: string | null): void => {
      if (path && paths.indexOf(path) < 0) {
        paths.push(path);
      }
    };
    const pathOf = (obj: any): string | null => {
      const group = obj && obj.parent;
      if (!group || !group.name) {
        return null;
      }
      const id = String(group.name).replace(/\|/g, '/');
      return cadPathFromViewerId(id);
    };
    if (filter === 'edge') {
      const scored: { path: string; d2: number }[] = [];
      for (let i = 0; i < hits.length; i++) {
        const hit = hits[i];
        const group = hit.object && hit.object.parent;
        if (!group || !group.shapeInfo || group.shapeInfo.topo !== 'edge') {
          continue;
        }
        const path = pathOf(hit.object);
        if (!path) {
          continue;
        }
        const anchor = hit.pointOnLine || hit.point;
        let d2 = i;
        if (anchor && typeof anchor.clone === 'function') {
          const ndc = anchor.clone().project(camera);
          const sx = (ndc.x * 0.5 + 0.5) * rect.width;
          const sy = (-ndc.y * 0.5 + 0.5) * rect.height;
          d2 = (sx - x) * (sx - x) + (sy - y) * (sy - y);
        }
        scored.push({ path, d2 });
      }
      scored.sort((a, b) => a.d2 - b.d2);
      for (let i = 0; i < scored.length; i++) {
        pushPath(scored[i].path);
      }
    } else {
      for (let i = 0; i < hits.length; i++) {
        const hit = hits[i];
        const group = hit.object && hit.object.parent;
        if (!group || !group.shapeInfo) {
          continue;
        }
        if (filter === 'vertex') {
          if (group.shapeInfo.topo !== 'vertex') {
            continue;
          }
        } else if (group.shapeInfo.topo !== 'face') {
          continue;
        }
        const path = pathOf(hit.object);
        if (!path) {
          continue;
        }
        if (filter === 'body') {
          const bodyPath = path.split('/').slice(0, 2).join('/');
          pushPath(bodyPath);
          break;
        }
        pushPath(path);
        break;
      }
    }
    post({ type: 'cad:pick', paths, shift, x, y });
  };

  let pointerDown: { x: number; y: number; t: number; id: number } | null = null;
  const attachPointer = (canvas: HTMLCanvasElement): void => {
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        pointerDown = { x: event.clientX, y: event.clientY, t: Date.now(), id: event.pointerId };
      },
      true,
    );
    canvas.addEventListener(
      'pointerup',
      (event) => {
        if (!pointerDown || pointerDown.id !== event.pointerId) {
          pointerDown = null;
          return;
        }
        const down = pointerDown;
        pointerDown = null;
        if (!state.selectMode) {
          return;
        }
        const moved = Math.sqrt(
          (event.clientX - down.x) * (event.clientX - down.x) +
            (event.clientY - down.y) * (event.clientY - down.y),
        );
        if (moved > 6 || Date.now() - down.t > 700) {
          return;
        }
        /* OrbitControls listens for pointerup on the document; stopping it leaves a drag live. */
        event.preventDefault();
        pick(event.clientX, event.clientY, event.shiftKey);
      },
      true,
    );
  };

  const attachResize = (): void => {
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', resize);
      return;
    }
    let scheduled = false;
    const root = document.getElementById('app') as HTMLElement;
    const observer = new ResizeObserver(() => {
      if (scheduled) {
        return;
      }
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        resize();
      });
    });
    observer.observe(root);
  };

  window.addEventListener('message', (event: MessageEvent) => {
    const data = event.data as Record<string, any> | null;
    if (!data || typeof data !== 'object') {
      return;
    }
    try {
      switch (data.type) {
        case 'cad:render': {
          renderModel({
            modelId: String(data.modelId),
            version: Number(data.version) || 1,
            view: data.view as ArrayBuffer,
          });
          const canvas = state.viewer!.renderer.domElement;
          if (!state.attached) {
            state.attached = true;
            attachPointer(canvas);
            attachResize();
          }
          break;
        }
        case 'cad:filter':
          state.filter = normalizeFilter(data.filter);
          break;
        case 'cad:select-mode':
          state.selectMode = !!data.on;
          break;
        case 'cad:highlight':
          state.selected = Array.isArray(data.selected) ? data.selected.map(String) : [];
          state.changed = Array.isArray(data.changed) ? data.changed.map(String) : [];
          applyHighlights();
          break;
        case 'cad:view':
          preset(String(data.view || 'iso'));
          break;
        case 'cad:project': {
          const viewer = state.viewer;
          const three = (window as unknown as { THREE?: any }).THREE;
          const point = Array.isArray(data.point) ? data.point.map(Number) : null;
          if (!viewer || !viewer.rendered || !three || !point || point.length !== 3) {
            post({
              type: 'cad:projected',
              id: data.id ?? null,
              point,
              x: null,
              y: null,
              visible: false,
              width: 0,
              height: 0,
            });
            break;
          }
          const camera = viewer.rendered.camera.getCamera();
          const rect = viewer.renderer.domElement.getBoundingClientRect();
          const v = new three.Vector3(point[0], point[1], point[2]).project(camera as any);
          const x = (v.x * 0.5 + 0.5) * rect.width;
          const y = (-v.y * 0.5 + 0.5) * rect.height;
          const visible =
            v.z >= -1 && v.z <= 1 && x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
          post({
            type: 'cad:projected',
            id: data.id ?? null,
            point,
            x,
            y,
            visible,
            width: rect.width,
            height: rect.height,
          });
          break;
        }
        case 'cad:theme':
          state.theme = data.theme === 'dark' ? 'dark' : 'light';
          document.documentElement.setAttribute('data-theme', state.theme);
          if (state.display) {
            state.display.setTheme(state.theme);
            if (state.viewer) {
              state.viewer.update(true, false);
            }
          }
          break;
        case 'cad:dispose':
          if (state.viewer) {
            state.viewer.dispose();
            state.viewer = null;
            state.display = null;
            state.rendered = false;
          }
          break;
        default:
          break;
      }
    } catch (error) {
      post({
        type: 'cad:error',
        message: String((error && (error as Error).message) || error || 'cad frame error'),
      });
    }
  });
}
