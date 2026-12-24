import { buildCadFrameHtml } from './cadFramePage';
import type { CadFrameAssets } from './cadFramePage';

/** The vendored viewer as served from the app's own origin (client/public/cad-viewer). */
const BUNDLE_URL = '/cad-viewer/three-cad-viewer.esm.min.js';
const CSS_URL = '/cad-viewer/three-cad-viewer.css';

let pending: Promise<CadFrameAssets> | null = null;

/** Fetched once per page load, and only once a CAD card is in view. */
export function loadCadAssets(): Promise<CadFrameAssets> {
  if (!pending) {
    pending = (async () => {
      const [js, css] = await Promise.all([fetch(BUNDLE_URL), fetch(CSS_URL)]);
      if (!js.ok || !css.ok) {
        throw new Error(`cad viewer assets: ${js.status}/${css.status}`);
      }
      return { bundle: await js.text(), css: await css.text() };
    })().catch((error) => {
      pending = null;
      throw error;
    });
  }
  return pending;
}

const documents = new Map<string, string>();

/** The frame's `srcdoc`, built once per theme. */
export function cadFrameDocument(assets: CadFrameAssets, theme: 'light' | 'dark'): string {
  const key = `${theme}:${assets.bundle.length}:${assets.css.length}`;
  let html = documents.get(key);
  if (!html) {
    html = buildCadFrameHtml(assets, theme);
    documents.set(key, html);
  }
  return html;
}

/** Test seam: forget fetched assets and built documents. */
export function resetCadAssetsForTests(): void {
  pending = null;
  documents.clear();
}
