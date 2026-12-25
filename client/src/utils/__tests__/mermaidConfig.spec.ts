import fs from 'fs';
import path from 'path';
import {
  EDGE_LABEL_PAD,
  artifactFlowchartConfig,
  baseFlowchartConfig,
  inlineFlowchartConfig,
  mermaidBackground,
  mermaidCss,
  mermaidErrorText,
  mermaidImagePage,
  mermaidInitializeConfig,
  mermaidRenderPage,
  mermaidThemeName,
  parseMermaidPageResult,
} from '~/utils/mermaidConfig';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

describe('mermaidConfig: the one render config the client and the service share', () => {
  it('keeps the inline/artifact flowchart invariant', () => {
    expect(inlineFlowchartConfig.htmlLabels).toBe(false);
    expect(artifactFlowchartConfig.htmlLabels).toBe(true);
    expect(inlineFlowchartConfig.curve).toBe(artifactFlowchartConfig.curve);
    expect(inlineFlowchartConfig.nodeSpacing).toBe(artifactFlowchartConfig.nodeSpacing);
    expect(inlineFlowchartConfig.rankSpacing).toBe(artifactFlowchartConfig.rankSpacing);
    expect(inlineFlowchartConfig.padding).toBe(artifactFlowchartConfig.padding);
    expect(inlineFlowchartConfig.diagramPadding).toBe(baseFlowchartConfig.diagramPadding);
  });

  it('draws an edge label on a solid backing, so its own edge does not strike it through', () => {
    const css = String(mermaidInitializeConfig({ theme: 'dark' }).themeCSS);
    expect(css).toMatch(/\.edgeLabel rect \{\s*opacity: 1;/);
    expect(css).toMatch(/\.labelBkg \{\s*background-color: transparent;/);
  });

  it('names the theme and the canvas for a colour scheme', () => {
    expect(mermaidThemeName('dark')).toBe('dark');
    expect(mermaidThemeName('light')).toBe('neutral');
    expect(mermaidBackground('dark')).toBe('#212121');
    expect(mermaidBackground('light')).toBe('#FFFFFF');
    expect(mermaidErrorText('dark')).toBe('#D1D5DB');
    expect(mermaidCss('dark')).toContain('#212121');
    expect(mermaidCss('light')).toContain('#FFFFFF');
  });

  it('builds the inline initialize config with the security floor intact', () => {
    const config = mermaidInitializeConfig({ theme: 'dark' }) as Record<string, any>;
    expect(config.startOnLoad).toBe(false);
    expect(config.theme).toBe('dark');
    expect(config.securityLevel).toBe('strict');
    expect(config.flowchart.htmlLabels).toBe(false);
    expect(config.maxTextSize).toBe(50000);
    expect(config.maxEdges).toBe(500);
    expect(config.themeVariables).toBeUndefined();

    const light = mermaidInitializeConfig({ theme: 'light' }) as Record<string, any>;
    expect(light.theme).toBe('neutral');

    // A caller's theme, flowchart and limits are honoured - except htmlLabels on an inline
    // diagram and the security level.
    const shaped = mermaidInitializeConfig({
      theme: 'light',
      customTheme: 'forest',
      overrides: {
        securityLevel: 'loose',
        maxTextSize: 1234,
        flowchart: { nodeSpacing: 7, htmlLabels: true },
      },
    }) as Record<string, any>;
    expect(shaped.theme).toBe('forest');
    expect(shaped.securityLevel).toBe('strict');
    expect(shaped.maxTextSize).toBe(1234);
    expect(shaped.flowchart.nodeSpacing).toBe(7);
    expect(shaped.flowchart.htmlLabels).toBe(false);
  });

  it('lets contrast themeVariables outrank a caller theme under base', () => {
    const config = mermaidInitializeConfig({
      theme: 'dark',
      customTheme: 'forest',
      themeVariables: { primaryColor: '#000000' },
    }) as Record<string, any>;
    expect(config.theme).toBe('base');
    expect(config.themeVariables).toEqual({ primaryColor: '#000000' });
  });

  it('renders the artifact mode with htmlLabels on', () => {
    const config = mermaidInitializeConfig({ theme: 'dark', mode: 'artifact' }) as Record<
      string,
      any
    >;
    expect(config.flowchart.htmlLabels).toBe(true);
  });

  it('builds a render page that embeds the shared initialize config and the mermaid bundle', () => {
    const config = mermaidInitializeConfig({ theme: 'dark' });
    const page = mermaidRenderPage({
      source: 'graph TD;A-->B',
      theme: 'dark',
      width: 640,
      bundle: '/* bundle marker */',
    });
    expect(page).toContain('/* bundle marker */');
    // `>` is escaped as `\u003e` so a diagram cannot close the script element early.
    expect(page).toContain('graph TD;A--\\u003eB');
    expect(page).toContain(`mermaid.initialize(${JSON.stringify(config)})`);
    expect(page).toContain('#212121');
    expect(page).not.toContain('</script><script>alert');
  });

  /** The service draws the picture letibot puts in its transcript, so the edge label box
   *  has to be widened there too - the client does it in `padEdgeLabelRects`. */
  it('pads the edge label boxes of the rendered svg like the client does', () => {
    const page = mermaidRenderPage({
      source: 'graph TD;A-->B',
      theme: 'dark',
      width: 640,
      bundle: '/* bundle */',
    });
    expect(page).toContain('g.edgeLabel rect.background');
    expect(page).toContain(`const pad = ${JSON.stringify(EDGE_LABEL_PAD)}`);
    expect(page).toContain('rw + 2 * pad.x');
  });

  it('builds the PNG image page at the requested size and canvas', () => {
    const page = mermaidImagePage({
      svg: '<svg viewBox="0 0 10 10"></svg>',
      theme: 'light',
      width: 400,
      height: 250,
    });
    expect(page).toContain('#FFFFFF');
    expect(page).toContain('width: 400px');
    expect(page).toContain('height: 250px');
    expect(page).toContain('<svg viewBox="0 0 10 10"></svg>');
  });

  it('reads the base64 result the page writes', () => {
    const ok = { ok: true, svg: '<svg/>', width: 10, height: 20 };
    const okDom = `<pre id="result">${Buffer.from(JSON.stringify(ok)).toString('base64')}</pre>`;
    expect(parseMermaidPageResult(okDom)).toEqual(ok);

    const bad = { ok: false, kind: 'parse', message: 'Parse error on line 2' };
    const badDom = `<pre id="result">${Buffer.from(JSON.stringify(bad)).toString('base64')}</pre>`;
    expect(parseMermaidPageResult(badDom)).toEqual(bad);

    expect(parseMermaidPageResult('<pre id="result"></pre>').ok).toBe(false);
  });

  it('is imported by both the client and the render service', () => {
    const useMermaid = read('client/src/hooks/Mermaid/useMermaid.ts');
    expect(useMermaid).toContain("from '~/utils/mermaidConfig'");
    expect(useMermaid).toContain('mermaidInitializeConfig(');

    const clientMermaid = read('client/src/utils/mermaid.ts');
    expect(clientMermaid).toContain("from '~/utils/mermaidConfig'");
    expect(clientMermaid).not.toContain('const baseFlowchartConfig');

    const renderer = read('services/mermaid-render/render.mjs');
    expect(renderer).toContain("from '../../client/src/utils/mermaidConfig.ts'");
    expect(renderer).toContain('mermaidRenderPage(');
    expect(renderer).toContain('mermaidImagePage(');
    expect(renderer).toContain('parseMermaidPageResult(');
  });

  it('declares the mermaid version in one place: the client package the service installs from', () => {
    const clientPkg = JSON.parse(read('client/package.json')) as {
      dependencies: Record<string, string>;
    };
    expect(clientPkg.dependencies.mermaid).toBe('^11.17.2');
    const rootPkg = JSON.parse(read('package.json')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(rootPkg.dependencies?.mermaid).toBeUndefined();
    expect(rootPkg.devDependencies?.mermaid).toBeUndefined();
    expect(fs.existsSync(path.join(REPO_ROOT, 'services/mermaid-render/package.json'))).toBe(false);
  });
});
