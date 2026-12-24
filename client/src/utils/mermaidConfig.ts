/**
 * One source of truth for mermaid's initialize config, theme, flowchart settings and page CSS.
 *
 * Imported by the LibreChat client (`hooks/Mermaid/useMermaid.ts` and `utils/mermaid.ts`) AND by
 * the standalone mermaid render service (`services/mermaid-render`) that draws the same diagrams
 * for letibot's TUI. The mermaid package itself is declared once, in `client/package.json`; the
 * service resolves the installed copy from the same workspace, so its version and this config
 * cannot drift from the browser's.
 *
 * Nothing here touches the DOM, `window` or mermaid itself: the render service runs this module in
 * plain Node (type stripping) and embeds the config it returns into the headless-browser page.
 */

export type MermaidTheme = 'dark' | 'light';
export type MermaidRenderMode = 'inline' | 'artifact';

/** The theme mermaid renders with for a colour scheme, before any contrast override. */
export const mermaidThemeName = (theme: MermaidTheme): 'dark' | 'neutral' =>
  theme === 'dark' ? 'dark' : 'neutral';

/** The page/diagram background for a colour scheme - the client's canvas and the service's PNG. */
export const mermaidBackground = (theme: MermaidTheme): string =>
  theme === 'dark' ? '#212121' : '#FFFFFF';

/** The colour an error line is drawn in on that background. */
export const mermaidErrorText = (theme: MermaidTheme): string =>
  theme === 'dark' ? '#D1D5DB' : '#374151';

/** The layout half of mermaid's flowchart config, shared by both renderers. */
export const baseFlowchartConfig = {
  curve: 'basis' as const,
  nodeSpacing: 50,
  rankSpacing: 50,
  diagramPadding: 8,
  useMaxWidth: true,
  padding: 15,
  wrappingWidth: 200,
  /** Mermaid's default 0/0 draws the cluster title on the cluster's own top border.
   *  Symmetric: the label lands `top` inside the border, the box grows by `bottom`. */
  subGraphTitleMargin: { top: 12, bottom: 12 },
};

/** Artifact renderer injects SVG directly into the DOM where foreignObject works. */
export const artifactFlowchartConfig = {
  ...baseFlowchartConfig,
  htmlLabels: true,
};

/** Inline renderer converts SVG to a blob URL `<img>`; browsers block foreignObject in that context. */
export const inlineFlowchartConfig = {
  ...baseFlowchartConfig,
  htmlLabels: false,
};

/** Breathing room added around an edge label's background, in SVG units. */
export const EDGE_LABEL_PAD = { x: 8, y: 3 } as const;

/** Mermaid draws a label's backing at half opacity, so a label sitting on its edge reads as
 *  struck through; the backing is made solid (the html label's own box is already opaque).
 *  Mermaid measures an html edge label's box to the glyphs alone, so the text sits against
 *  the edge line it names. The SVG label box is measured in mermaid's own code instead and is
 *  widened by `EDGE_LABEL_PAD` in the client's `processMermaidSvg` and in the render page. */
export const mermaidEdgeLabelCss = `
.edgeLabel {
  display: inline-block;
  padding: 4px 10px;
}
.edgeLabel rect {
  opacity: 1;
}
.labelBkg {
  background-color: transparent;
}
`;

/** The security and size bounds every renderer applies. */
export const MERMAID_LIMITS = {
  maxTextSize: 50000,
  maxEdges: 500,
} as const;

export interface MermaidInitializeOptions {
  /** The colour scheme the diagram is drawn for. */
  theme: MermaidTheme;
  /** `inline` (chat block, blob `<img>`, no foreignObject) or `artifact` (direct DOM injection). */
  mode?: MermaidRenderMode;
  /** A caller's own mermaid theme; outranked by contrast `themeVariables`. */
  customTheme?: string;
  /** Contrast palette; mermaid honours it only under `base`, so it also sets the theme. */
  themeVariables?: Record<string, string>;
  /** Caller overrides, as `useMermaid`'s `config` parameter. */
  overrides?: Record<string, unknown>;
}

/**
 * The object handed to `mermaid.initialize`. The contrast variables and security settings MUST
 * come after the caller's overrides: an accessibility palette outranks a preference, and nothing
 * a caller passes may turn the security level down.
 */
export const mermaidInitializeConfig = (
  options: MermaidInitializeOptions,
): Record<string, unknown> => {
  const { theme, mode = 'inline', customTheme, themeVariables, overrides = {} } = options;
  const ov = overrides as {
    flowchart?: Record<string, unknown>;
    maxTextSize?: number;
    maxEdges?: number;
    themeCSS?: string;
    [key: string]: unknown;
  };
  const flowchart = mode === 'artifact' ? artifactFlowchartConfig : inlineFlowchartConfig;
  return {
    startOnLoad: false,
    theme: customTheme || mermaidThemeName(theme),
    ...overrides,
    flowchart: { ...flowchart, ...ov.flowchart, htmlLabels: mode === 'artifact' },
    themeCSS: ov.themeCSS ?? mermaidEdgeLabelCss,
    ...(themeVariables ? { theme: 'base', themeVariables } : {}),
    securityLevel: 'strict',
    maxTextSize: ov.maxTextSize ?? MERMAID_LIMITS.maxTextSize,
    maxEdges: ov.maxEdges ?? MERMAID_LIMITS.maxEdges,
  };
};

/** The page CSS for a colour scheme: the canvas the diagram sits on and the error colour. */
export const mermaidCss = (theme: MermaidTheme): string => `
body {
  background-color: ${mermaidBackground(theme)};
}
.mermaid-error {
  color: ${mermaidErrorText(theme)};
}
`;

/** JSON safe to embed inside a `<script>` element (no `</script>` breakout, no raw U+2028). */
const inlineJson = (value: unknown): string =>
  JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');

/**
 * The page the headless browser opens to render one diagram. The mermaid bundle is inlined - the
 * service serves the installed package's `mermaid.min.js` - and the config it initializes with is
 * `mermaidInitializeConfig` above, so the browser and the service cannot disagree.
 *
 * The page writes its answer into `<pre id="result">` as base64 of JSON:
 * `{ ok: true, svg, width, height }` or `{ ok: false, kind: 'parse' | 'render', message }`.
 */
export const mermaidRenderPage = (options: {
  source: string;
  theme: MermaidTheme;
  width: number;
  /** The text of mermaid's browser bundle (`mermaid.min.js`). */
  bundle: string;
  /** The colour scheme's initialize config; defaults to `mermaidInitializeConfig({ theme })`. */
  config?: Record<string, unknown>;
}): string => {
  const { source, theme, width, bundle, config } = options;
  const initialize = config ?? mermaidInitializeConfig({ theme });
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
${mermaidCss(theme)}
html, body { margin: 0; padding: 0; }
</style>
</head>
<body>
<div id="root"></div>
<pre id="result"></pre>
<script>${bundle}</script>
<script>
(async () => {
  const result = document.getElementById('result');
  const finish = (value) => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    result.textContent = btoa(binary);
  };
  const messageOf = (error) => (error && error.message ? String(error.message) : String(error)).trim();
  try {
    mermaid.initialize(${inlineJson(initialize)});
  } catch (error) {
    finish({ ok: false, kind: 'render', message: messageOf(error) });
    return;
  }
  try {
    await mermaid.parse(${inlineJson(source)});
  } catch (error) {
    finish({ ok: false, kind: 'parse', message: messageOf(error) });
    return;
  }
  try {
    const { svg } = await mermaid.render('mermaid-render', ${inlineJson(source)});
    const host = document.getElementById('root');
    host.innerHTML = svg;
    /** The SVG label box is measured to the glyphs plus 2px, so widen it here too: the
     *  render service's picture has to match the in-chat diagram, and the client does the
     *  same through padEdgeLabelRects after its own render. */
    const pad = ${inlineJson(EDGE_LABEL_PAD)};
    for (const rect of host.querySelectorAll('g.edgeLabel rect.background')) {
      const rx = parseFloat(rect.getAttribute('x'));
      const ry = parseFloat(rect.getAttribute('y'));
      const rw = parseFloat(rect.getAttribute('width'));
      const rh = parseFloat(rect.getAttribute('height'));
      if (!Number.isFinite(rx) || !Number.isFinite(ry) || !(rw > 0) || !(rh > 0)) continue;
      rect.setAttribute('x', String(rx - pad.x));
      rect.setAttribute('y', String(ry - pad.y));
      rect.setAttribute('width', String(rw + 2 * pad.x));
      rect.setAttribute('height', String(rh + 2 * pad.y));
    }
    const el = host.querySelector('svg');
    /** The padded DOM is what the service answers: the string mermaid.render returned still
     *  carries the label boxes measured to the glyphs. Serialize before the width and height
     *  files are set on the element, so the svg keeps mermaid's own sizing. */
    const rendered = el ? new XMLSerializer().serializeToString(el) : svg;
    const box = el ? el.getBoundingClientRect() : { width: ${Math.max(1, Math.floor(width))}, height: 1 };
    const view = el ? el.viewBox && el.viewBox.baseVal : null;
    const naturalW = (view && view.width) || box.width || ${Math.max(1, Math.round(width))};
    const naturalH = (view && view.height) || box.height || 1;
    /** The caller's pixel width is the picture's width: the height keeps the diagram's shape,
     *  bounded so a very tall diagram cannot ask chromium for a window it cannot allocate. */
    let w = ${Math.max(1, Math.round(width))};
    let h = Math.max(1, Math.ceil((naturalH * w) / Math.max(1, naturalW)));
    if (h > 4096) {
      h = 4096;
      w = Math.max(1, Math.ceil((naturalW * h) / Math.max(1, naturalH)));
    }
    el && el.setAttribute('width', String(w));
    el && el.setAttribute('height', String(h));
    finish({ ok: true, svg: rendered, width: w, height: h });
  } catch (error) {
    finish({ ok: false, kind: 'render', message: messageOf(error) });
  }
})();
</script>
</body>
</html>`;
};

/**
 * The page chromium screenshots for a PNG: the SVG scaled to the requested pixel width, the
 * theme's canvas behind it, and nothing else - no padding, no scrollbars.
 */
export const mermaidImagePage = (options: {
  svg: string;
  theme: MermaidTheme;
  width: number;
  height: number;
}): string => {
  const { svg, theme, width, height } = options;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
html, body { margin: 0; padding: 0; background-color: ${mermaidBackground(theme)}; }
svg { display: block; width: ${Math.max(1, Math.ceil(width))}px; height: ${Math.max(1, Math.ceil(height))}px; }
</style>
</head>
<body>${svg}</body>
</html>`;
};

/** Decode the base64 JSON a render page wrote into `<pre id="result">`. */
export type MermaidPageResult =
  | { ok: true; svg: string; width: number; height: number }
  | { ok: false; kind: 'parse' | 'render'; message: string };

export const parseMermaidPageResult = (dom: string): MermaidPageResult => {
  const match = dom.match(/<pre[^>]*id=["']result["'][^>]*>([A-Za-z0-9+/=]*)<\/pre>/);
  if (!match || !match[1]) {
    return { ok: false, kind: 'render', message: 'the render page produced no result' };
  }
  try {
    const text = Buffer.from(match[1], 'base64').toString('utf8');
    return JSON.parse(text) as MermaidPageResult;
  } catch (error) {
    return {
      ok: false,
      kind: 'render',
      message: `the render page's result could not be read: ${String(error)}`,
    };
  }
};
