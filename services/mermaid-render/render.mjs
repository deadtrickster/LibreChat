/**
 * The headless-browser half of the mermaid render service: one HTML page from the shared config
 * module, opened in chromium, and its answer turned into an SVG or a PNG.
 *
 * The page, its mermaid initialize config and its CSS are `client/src/utils/mermaidConfig.ts`'s -
 * the same module the LibreChat client imports - so a fix to the in-chat diagram's look lands
 * here without a second configuration to edit.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  mermaidImagePage,
  mermaidRenderPage,
  parseMermaidPageResult,
} from '../../client/src/utils/mermaidConfig.ts';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');

/** Mermaid could not parse the source: the service answers 422 with this message. */
export class MermaidParseError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MermaidParseError';
    this.kind = 'parse';
  }
}

/** Mermaid or the browser could not draw it: the service answers 502 with this message. */
export class MermaidRenderError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MermaidRenderError';
    this.kind = 'render';
  }
}

/**
 * Mermaid's browser bundle from the workspace's installed package: the same `mermaid` the client
 * bundles (declared once in `client/package.json`). The Docker image installs that exact range
 * into `/app/node_modules`, which the second candidate resolves.
 */
export const mermaidBundlePath = () => {
  const require = createRequire(import.meta.url);
  for (const candidate of [
    () => require.resolve('mermaid/dist/mermaid.min.js'),
    () => path.join(REPO_ROOT, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'),
  ]) {
    try {
      return candidate();
    } catch {
      // try the next place the workspace may have hoisted it to
    }
  }
  throw new Error('mermaid/dist/mermaid.min.js is not installed: run npm ci in the workspace');
};

/** The installed mermaid version, read beside the bundle - what `/health` reports. */
export const mermaidVersion = (bundlePath = mermaidBundlePath()) => {
  try {
    const pkg = JSON.parse(
      readFileSync(path.join(path.dirname(bundlePath), '..', 'package.json'), 'utf8'),
    );
    return String(pkg.version ?? 'unknown');
  } catch {
    return 'unknown';
  }
};

const CHROMIUM_ARGS = [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--hide-scrollbars',
  '--mute-audio',
  '--disable-extensions',
];

const browserError = (error) => {
  if (error && error.code === 'ENOENT') {
    return new MermaidRenderError(
      `no chromium at ${error.path}: set CHROMIUM to the browser binary`,
    );
  }
  if (error && (error.killed || error.signal === 'SIGTERM')) {
    return new MermaidRenderError('the headless browser timed out');
  }
  const stderr = String((error && error.stderr) || '')
    .trim()
    .split('\n')
    .slice(-2)
    .join(' ');
  const detail = stderr || (error && error.message) || '';
  return new MermaidRenderError(`the headless browser failed${detail ? `: ${detail}` : ''}`);
};

/**
 * The production renderer: chromium draws the shared page (`mermaidRenderPage`) and reports its
 * SVG; for a PNG the SVG is then opened alone (`mermaidImagePage`) at the requested pixel width
 * and screenshotted. No puppeteer or playwright: two `chromium` invocations need no dependency
 * beyond the browser the image installs.
 */
export const createBrowserRenderer = ({
  chromium = process.env.CHROMIUM || 'chromium',
  timeoutMs = Number(process.env.MERMAID_RENDER_TIMEOUT_MS || 20000),
  bundlePath,
} = {}) => {
  const render = async ({ source, theme = 'dark', width = 800, format = 'png' }) => {
    const bundle = readFileSync(bundlePath ?? mermaidBundlePath(), 'utf8');
    const dir = mkdtempSync(path.join(tmpdir(), 'mermaid-render-'));
    try {
      const pageFile = path.join(dir, 'render.html');
      writeFileSync(pageFile, mermaidRenderPage({ source, theme, width, bundle }));
      let dom;
      try {
        ({ stdout: dom } = await execFileAsync(
          chromium,
          [...CHROMIUM_ARGS, '--virtual-time-budget=10000', '--dump-dom', `file://${pageFile}`],
          { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 },
        ));
      } catch (error) {
        throw browserError(error);
      }
      const result = parseMermaidPageResult(dom);
      if (!result.ok) {
        throw result.kind === 'parse'
          ? new MermaidParseError(result.message)
          : new MermaidRenderError(result.message);
      }
      if (format === 'svg') {
        return { svg: result.svg, width: result.width, height: result.height };
      }
      const imageFile = path.join(dir, 'image.html');
      const pngFile = path.join(dir, 'out.png');
      writeFileSync(
        imageFile,
        mermaidImagePage({
          svg: result.svg,
          theme,
          width: Math.max(1, result.width),
          height: Math.max(1, result.height),
        }),
      );
      try {
        await execFileAsync(
          chromium,
          [
            ...CHROMIUM_ARGS,
            `--window-size=${Math.max(1, result.width)},${Math.max(1, result.height)}`,
            `--screenshot=${pngFile}`,
            `file://${imageFile}`,
          ],
          { timeout: timeoutMs, maxBuffer: 1 * 1024 * 1024 },
        );
      } catch (error) {
        throw browserError(error);
      }
      return {
        png: readFileSync(pngFile),
        width: result.width,
        height: result.height,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  return render;
};
