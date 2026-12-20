import {
  DRAWIO_ARTIFACT_TYPE,
  drawioEditorUrl,
  drawioXmlFromPng,
  drawioXmlFromSvg,
  drawioXmlFromText,
  isDrawioFilename,
  isDrawioLang,
  looksLikeDrawioStream,
  validateDrawioXml,
} from '../drawio';

const MXFILE = `<?xml version="1.0" encoding="UTF-8"?>
<mxfile host="app.diagrams.net">
  <diagram id="d1" name="Page-1">
    <mxGraphModel dx="800" dy="600" grid="0" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="2" value="Start" style="rounded=1;" vertex="1" parent="1">
          <mxGeometry x="40" y="40" width="120" height="60" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>`;

const MXGRAPH = `<mxGraphModel><root><mxCell id="0" /><mxCell id="1" parent="0" /></root></mxGraphModel>`;

const toBytes = (text: string): Uint8Array => {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
};

/** A PNG with one tEXt chunk, the way drawio writes its own diagram into an image. */
const pngWithText = (keyword: string, value: string): Uint8Array => {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  const u32 = (n: number) => [(n >> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  const crc = [0, 0, 0, 0];
  const ihdr = [...u32(13), ...toBytes('IHDR'), ...u32(1), ...u32(1), 8, 6, 0, 0, 0, ...crc];
  const text = [...toBytes(keyword), 0, ...toBytes(value)];
  const textChunk = [...u32(text.length), ...toBytes('tEXt'), ...text, ...crc];
  const idat = [...u32(0), ...toBytes('IDAT'), ...crc];
  return new Uint8Array([...signature, ...ihdr, ...textChunk, ...idat]);
};

describe('drawio fence detection', () => {
  it('recognizes the drawio fence language and nothing else', () => {
    expect(isDrawioLang('drawio')).toBe(true);
    expect(isDrawioLang('DRAWIO')).toBe(true);
    expect(isDrawioLang('mermaid')).toBe(false);
    expect(isDrawioLang(undefined)).toBe(false);
    expect(isDrawioLang('drawio-svg')).toBe(false);
  });

  it('recognizes drawio, drawio.svg and drawio.png filenames', () => {
    expect(isDrawioFilename('flow.drawio')).toBe(true);
    expect(isDrawioFilename('flow.DRAWIO')).toBe(true);
    expect(isDrawioFilename('flow.drawio.svg')).toBe(true);
    expect(isDrawioFilename('flow.drawio.png')).toBe(true);
    expect(isDrawioFilename('files/abc-flow.drawio')).toBe(true);
    expect(isDrawioFilename('flow.svg')).toBe(false);
    expect(isDrawioFilename('flow.png')).toBe(false);
    expect(isDrawioFilename('drawio')).toBe(false);
    expect(isDrawioFilename(undefined)).toBe(false);
  });

  it('carries its own artifact MIME type', () => {
    expect(DRAWIO_ARTIFACT_TYPE).toBe('application/vnd.drawio');
  });
});

describe('drawio XML validation', () => {
  it('accepts an mxfile document and reports its root', () => {
    expect(validateDrawioXml(MXFILE)).toEqual({ ok: true, root: 'mxfile' });
  });

  it('accepts a bare mxGraphModel document', () => {
    expect(validateDrawioXml(MXGRAPH)).toEqual({ ok: true, root: 'mxGraphModel' });
  });

  it('refuses empty input', () => {
    expect(validateDrawioXml('   \n')).toMatchObject({ ok: false, reason: 'empty' });
  });

  it('refuses XML that is not a diagram', () => {
    expect(validateDrawioXml('<svg><rect/></svg>')).toMatchObject({
      ok: false,
      reason: 'not_drawio',
    });
    expect(validateDrawioXml('<mxfile></mxfile>')).toMatchObject({
      ok: false,
      reason: 'not_drawio',
    });
  });

  it('refuses XML that does not parse, and says why', () => {
    const result = validateDrawioXml('<mxfile><diagram><mxGraphModel></diagram></mxfile>');
    expect(result).toMatchObject({ ok: false, reason: 'malformed' });
    if (!result.ok) {
      expect(result.message.length).toBeGreaterThan(0);
    }
  });

  it('tells a diagram still arriving from one that is broken', () => {
    expect(looksLikeDrawioStream(MXFILE.slice(0, 120))).toBe(true);
    expect(looksLikeDrawioStream(MXFILE)).toBe(false);
    expect(looksLikeDrawioStream('<mxfile></mxfile>')).toBe(false);
  });
});

describe('drawio XML out of a file', () => {
  it('reads the content attribute out of a .drawio.svg', () => {
    const escaped = MXFILE.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" content="${escaped.replace(/"/g, '&quot;')}"><g/></svg>`;
    expect(drawioXmlFromSvg(svg)).toBe(MXFILE);
  });

  it('returns null for an SVG with no diagram in it', () => {
    expect(drawioXmlFromSvg('<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>')).toBeNull();
  });

  it('reads the mxfile tEXt chunk out of a .drawio.png', () => {
    const png = pngWithText('mxfile', encodeURIComponent(MXFILE));
    expect(drawioXmlFromPng(png)).toBe(MXFILE);
  });

  it('ignores an unrelated PNG', () => {
    const png = pngWithText('Software', 'something else');
    expect(drawioXmlFromPng(png)).toBeNull();
  });

  it('reads a plain .drawio file and picks the xml out of a drawio svg', () => {
    expect(drawioXmlFromText('flow.drawio', MXFILE)).toBe(MXFILE);
    expect(drawioXmlFromText('flow.drawio', `<svg><g/></svg>`)).toBeNull();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" content="${MXFILE.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}"/>`;
    expect(drawioXmlFromText('flow.drawio.svg', svg)).toBe(MXFILE);
  });
});

describe('drawio editor url', () => {
  it('is the vendored embed editor, offline, in the requested theme', () => {
    const dark = drawioEditorUrl(true);
    expect(dark.startsWith('drawio/index.html?')).toBe(true);
    expect(dark).toContain('embed=1');
    expect(dark).toContain('proto=json');
    expect(dark).toContain('offline=1');
    expect(dark).toContain('dark=1');
    expect(drawioEditorUrl(false)).toContain('dark=0');
  });
});
