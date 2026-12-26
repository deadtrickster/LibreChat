/**
 * The vendored three-cad-viewer files are pinned by sha256, and the frame's page carries them
 * with no network at all: CSP `connect-src 'none'`, inline module scripts only.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { buildCadFrameHtml, patchCadBundle } from '../cadFramePage';
import type { CadFrameAssets } from '../cadFramePage';
import {
  CAD_FRAME_CSP,
  THREE_CAD_VIEWER_CSS_SHA256,
  THREE_CAD_VIEWER_SHA256,
  THREE_CAD_VIEWER_VERSION,
} from '../pin';

const assetsDir = path.resolve(__dirname, '../../../../public/cad-viewer');
const read = (file: string) => fs.readFileSync(path.join(assetsDir, file));
const sha256 = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');

describe('the vendored three-cad-viewer build', () => {
  it('is the version and hashes the card pins', () => {
    expect(THREE_CAD_VIEWER_VERSION).toBe('4.3.9');
    expect(sha256(read('three-cad-viewer.esm.min.js'))).toBe(THREE_CAD_VIEWER_SHA256);
    expect(sha256(read('three-cad-viewer.css'))).toBe(THREE_CAD_VIEWER_CSS_SHA256);
    const vendored = fs.readFileSync(path.join(assetsDir, 'VENDORED.md'), 'utf8');
    expect(vendored).toContain(THREE_CAD_VIEWER_SHA256);
    expect(vendored).toContain(THREE_CAD_VIEWER_CSS_SHA256);
  });

  it('turns the trailing export list into window.__TCV__', () => {
    const patched = patchCadBundle(
      'var a=1;export{a as Viewer,b as Display};//# sourceMappingURL=x',
    );
    expect(patched).not.toContain('export{');
    expect(patched).toContain('window.__TCV__={"Viewer": a,"Display": b}');
    expect(patched).toContain('a=1');
    expect(() => patchCadBundle('var a = 1;')).toThrow(/export/);
  });

  it('builds a frame page that inlines everything and allows no connection', async () => {
    const assets: CadFrameAssets = {
      bundle: read('three-cad-viewer.esm.min.js').toString('utf8'),
      css: read('three-cad-viewer.css').toString('utf8'),
    };
    const html = buildCadFrameHtml(assets, 'dark');
    expect(CAD_FRAME_CSP).toContain("connect-src 'none'");
    expect(CAD_FRAME_CSP).toContain("default-src 'none'");
    expect(CAD_FRAME_CSP).toContain("script-src 'unsafe-inline'");
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${CAD_FRAME_CSP}" />`,
    );
    expect(html).toContain('window.__TCV__=');
    expect(html).toContain('data-theme="dark"');
    expect(html.match(/<script type="module">/g)).toHaveLength(2);
    expect(html).not.toMatch(/<script[^>]+src=/i);
    expect(html).not.toMatch(/<link[^>]+href=/i);
    expect(html).not.toMatch(/@import\s/i);
  });
});
