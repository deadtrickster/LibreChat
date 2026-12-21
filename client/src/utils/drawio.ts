/**
 * draw.io diagrams in a chat: the XML a diagram is, the file types it arrives
 * in, and the two pages the vendored editor and viewer are framed from.
 *
 * The editor and viewer are vendored under client/public/drawio (see
 * client/scripts/vendor-drawio.sh) and served from the same origin as the app,
 * so nothing here reaches app.diagrams.net and the page's CSP holds.
 */

/** The artifact MIME type a draw.io diagram carries in the artifacts panel. */
export const DRAWIO_ARTIFACT_TYPE = 'application/vnd.drawio' as const;

/** The fence language a ```drawio block carries. */
export const DRAWIO_LANG = 'drawio';

/** Larger than any diagram a chat message holds, and small enough to parse on a phone. */
export const DRAWIO_MAX_CHARS = 2_000_000;

const VIEWER_PAGE = 'drawio/viewer.html';
const EDITOR_PAGE = 'drawio/index.html';

/** Paths are relative so a sub-directory deployment (a `<base href>`) keeps them. */
export function drawioViewerUrl(): string {
  return VIEWER_PAGE;
}

/**
 * The embed editor, offline, in the chat's own theme.
 *
 * embed=1&proto=json is drawio's embed protocol: the frame announces init, the
 * host answers load, the editor volunteers autosave and export. offline=1 keeps
 * every convenience (templates, shape search) from reaching for diagrams.net.
 * dark= is read from the url because it is the only seam this build honours.
 */
export function drawioEditorUrl(dark: boolean): string {
  const params = [
    'embed=1',
    'proto=json',
    'offline=1',
    'spin=0',
    'libraries=1',
    'noExitBtn=1',
    'noSaveBtn=1',
    'saveAndExit=0',
    'modified=unsavedChanges',
    `dark=${dark ? 1 : 0}`,
  ];
  return `${EDITOR_PAGE}?${params.join('&')}`;
}

/** The lowercased fence language, so ```` ```drawio ```` and `DRAWIO` both count. */
export function isDrawioLang(lang: string | null | undefined): boolean {
  return typeof lang === 'string' && lang.trim().toLowerCase() === DRAWIO_LANG;
}

/**
 * A file that is a draw.io diagram: `.drawio` (the XML itself), `.drawio.svg`
 * and `.drawio.png` (an SVG or PNG export carrying the XML inside it).
 */
export function isDrawioFilename(filename: string | null | undefined): boolean {
  if (typeof filename !== 'string') {
    return false;
  }
  const name = filename.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  return name.endsWith('.drawio') || name.endsWith('.drawio.svg') || name.endsWith('.drawio.png');
}

export type DrawioXmlFailure = 'empty' | 'too_large' | 'not_drawio' | 'malformed';

export type DrawioXmlCheck =
  | { ok: true; root: 'mxfile' | 'mxGraphModel' }
  | { ok: false; reason: DrawioXmlFailure; message: string };

const NOT_DRAWIO = 'not a draw.io diagram: expected an <mxfile> or <mxGraphModel> document';

/** The first line of a parser error, which is all a reader needs to see. */
function firstLine(text: string): string {
  const line = text
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  return (line ?? 'invalid XML').slice(0, 200);
}

/**
 * Whether `xml` is a draw.io document, and if not, why.
 *
 * The rule is narrow on purpose: a diagram is an `<mxfile>` with a `<diagram>`
 * in it, or a bare `<mxGraphModel>`. Anything else (an SVG, a mermaid fence, a
 * truncated paste) gets a reason a person can act on instead of an empty frame.
 */
export function validateDrawioXml(xml: string): DrawioXmlCheck {
  const text = typeof xml === 'string' ? xml.trim() : '';
  if (text.length === 0) {
    return { ok: false, reason: 'empty', message: 'the diagram is empty' };
  }
  if (text.length > DRAWIO_MAX_CHARS) {
    return { ok: false, reason: 'too_large', message: 'the diagram is too large to open here' };
  }
  if (!text.startsWith('<')) {
    return { ok: false, reason: 'not_drawio', message: NOT_DRAWIO };
  }

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(text, 'application/xml');
  } catch (error) {
    return {
      ok: false,
      reason: 'malformed',
      message: error instanceof Error ? firstLine(error.message) : 'invalid XML',
    };
  }
  const failure = doc.getElementsByTagName('parsererror')[0];
  if (failure != null) {
    return { ok: false, reason: 'malformed', message: firstLine(failure.textContent ?? '') };
  }
  const root = doc.documentElement;
  if (root == null) {
    return { ok: false, reason: 'empty', message: 'the diagram is empty' };
  }
  const name = root.localName ?? root.nodeName;
  if (name === 'mxGraphModel') {
    return { ok: true, root: 'mxGraphModel' };
  }
  if (name === 'mxfile') {
    const diagram = root.getElementsByTagName('diagram')[0];
    if (diagram == null) {
      return { ok: false, reason: 'not_drawio', message: 'the <mxfile> holds no <diagram>' };
    }
    return { ok: true, root: 'mxfile' };
  }
  return { ok: false, reason: 'not_drawio', message: NOT_DRAWIO };
}

/**
 * Whether an invalid document is one that is still arriving.
 *
 * A reply being streamed carries the start of the XML and none of its end, so
 * calling it broken would flash an error on every diagram a model draws. A
 * document that ends with its own closing tag and still does not parse is
 * broken.
 */
export function looksLikeDrawioStream(xml: string): boolean {
  const text = typeof xml === 'string' ? xml.trim() : '';
  if (text.length === 0) {
    return true;
  }
  if (!text.startsWith('<')) {
    return false;
  }
  return !/<\/(mxfile|mxGraphModel)\s*>$/.test(text);
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function unescapeXml(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (whole, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return String.fromCodePoint(parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith('#')) {
      return String.fromCodePoint(parseInt(entity.slice(1), 10));
    }
    return ENTITIES[entity] ?? whole;
  });
}

/**
 * The XML drawio embeds in an SVG export: the `content` attribute of the
 * `<svg>` root, as drawio's own `getEmbeddedSvg` writes it.
 */
export function drawioXmlFromSvg(svg: string): string | null {
  if (typeof svg !== 'string' || svg.length === 0) {
    return null;
  }
  /* Read the attribute as the file writes it: an XML parser normalizes the
   * newlines inside an attribute value away, and the diagram would come back
   * as one run-on line. */
  const match = /<svg\b[^>]*\scontent="([\s\S]*?)"/i.exec(svg);
  if (match == null) {
    return null;
  }
  const content = unescapeXml(match[1]);
  return content.trim().length > 0 ? content : null;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/**
 * The XML drawio embeds in a PNG export: a `tEXt` chunk whose keyword is
 * `mxfile` and whose text is `encodeURIComponent(xml)`.
 */
export function drawioXmlFromPng(bytes: Uint8Array): string | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 8) {
    return null;
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return null;
    }
  }
  const decoder = new TextDecoder('utf-8');
  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length =
      ((bytes[offset] << 24) >>> 0) +
      (bytes[offset + 1] << 16) +
      (bytes[offset + 2] << 8) +
      bytes[offset + 3];
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7],
    );
    const start = offset + 8;
    const end = start + length;
    if (end > bytes.length) {
      return null;
    }
    if (type === 'tEXt') {
      const data = bytes.subarray(start, end);
      const nul = data.indexOf(0);
      if (nul > 0) {
        const keyword = decoder.decode(data.subarray(0, nul));
        if (keyword === 'mxfile') {
          const raw = decoder.decode(data.subarray(nul + 1));
          const text = /%3C/i.test(raw) ? decodeURIComponent(raw) : raw;
          return text.trim().length > 0 ? text : null;
        }
      }
    }
    if (type === 'IEND') {
      break;
    }
    offset = end + 4;
  }
  return null;
}

export function isUtf8TextFile(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.endsWith('.drawio') || lower.endsWith('.drawio.svg');
}

/**
 * The XML a file of a known drawio name holds, given its bytes as text, or null
 * when the file carries no diagram (a `.drawio.png` needs
 * `drawioXmlFromPng`, and an SVG with no `content` attribute has none).
 */
export function drawioXmlFromText(filename: string, text: string): string | null {
  const name = filename.toLowerCase();
  if (name.endsWith('.drawio.svg')) {
    return drawioXmlFromSvg(text);
  }
  if (name.endsWith('.drawio.png')) {
    return null;
  }
  const trimmed = text.trim();
  if (!trimmed.includes('<mxfile') && !trimmed.includes('<mxGraphModel')) {
    return null;
  }
  return text;
}
