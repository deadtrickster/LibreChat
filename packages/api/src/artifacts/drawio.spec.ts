import {
  findDrawioFences,
  replaceDrawioFence,
  replaceDrawioInMessage,
  validateDrawioXml,
} from './drawio';

const MXFILE = `<mxfile host="app.diagrams.net"><diagram id="d1" name="Page-1"><mxGraphModel><root><mxCell id="0" /><mxCell id="1" parent="0" /></root></mxGraphModel></diagram></mxfile>`;

const MXGRAPH = `<mxGraphModel><root><mxCell id="0" /></root></mxGraphModel>`;

const fence = (xml: string, lang = 'drawio') => '```' + lang + '\n' + xml + '\n```';

describe('findDrawioFences', () => {
  it('finds a drawio fence and its body', () => {
    const text = `before\n\n${fence(MXFILE)}\n\nafter`;
    const fences = findDrawioFences(text);
    expect(fences).toHaveLength(1);
    expect(fences[0].xml.trim()).toBe(MXFILE);
    expect(text.slice(fences[0].start, fences[0].end).trim()).toBe(MXFILE);
  });

  it('finds several, in order, and skips other languages', () => {
    const text = [
      fence('graph TD;A-->B', 'mermaid'),
      fence(MXFILE),
      fence('print(1)', 'python'),
      fence(MXGRAPH),
    ].join('\n');
    const fences = findDrawioFences(text);
    expect(fences.map((f) => f.xml.trim())).toEqual([MXFILE, MXGRAPH]);
  });

  it('accepts tildes and longer fences', () => {
    const text = '````drawio\n' + MXFILE + '\n````';
    expect(findDrawioFences(text)).toHaveLength(1);
    const tilde = '~~~drawio\n' + MXFILE + '\n~~~';
    expect(findDrawioFences(tilde)).toHaveLength(1);
  });

  it('leaves a fence the reply has not closed yet alone', () => {
    expect(findDrawioFences('```drawio\n' + MXFILE.slice(0, 40))).toEqual([]);
  });

  it('does not close a fence on a shorter run', () => {
    const text = '````drawio\n```\n' + MXFILE + '\n````';
    const fences = findDrawioFences(text);
    expect(fences).toHaveLength(1);
    expect(fences[0].xml).toContain('```');
  });

  it('finds nothing in text without one', () => {
    expect(findDrawioFences('')).toEqual([]);
    expect(findDrawioFences('just words')).toEqual([]);
  });
});

describe('validateDrawioXml', () => {
  it('accepts both drawio roots', () => {
    expect(validateDrawioXml(MXFILE)).toEqual({ ok: true, root: 'mxfile' });
    expect(validateDrawioXml(MXGRAPH)).toEqual({ ok: true, root: 'mxGraphModel' });
    expect(validateDrawioXml(`<?xml version="1.0"?>\n<!-- a note -->\n${MXFILE}`)).toEqual({
      ok: true,
      root: 'mxfile',
    });
  });

  it('refuses what is not a drawio document', () => {
    expect(validateDrawioXml('')).toMatchObject({ ok: false, code: 'empty' });
    expect(validateDrawioXml(42)).toMatchObject({ ok: false, code: 'empty' });
    expect(validateDrawioXml('<svg><g/></svg>')).toMatchObject({ ok: false, code: 'not_drawio' });
    expect(validateDrawioXml('graph TD;A-->B')).toMatchObject({ ok: false, code: 'not_drawio' });
  });

  it('refuses a document that is not closed', () => {
    expect(validateDrawioXml(MXFILE.slice(0, 60))).toMatchObject({ ok: false, code: 'malformed' });
  });

  it('refuses one over the size a message may hold', () => {
    const huge = `<mxfile><diagram>${'x'.repeat(2_000_100)}</diagram></mxfile>`;
    expect(validateDrawioXml(huge)).toMatchObject({ ok: false, code: 'too_large' });
  });
});

describe('replaceDrawioFence', () => {
  it('replaces the body and leaves the fence and the rest of the message', () => {
    const text = `hello\n\n${fence(MXFILE)}\n\nbye`;
    const result = replaceDrawioFence(text, MXGRAPH, MXFILE);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.text).toBe(`hello\n\n${fence(MXGRAPH)}\n\nbye`);
  });

  it('picks the diagram whose previous xml was named, not the first', () => {
    const text = [fence(MXFILE), fence(MXGRAPH)].join('\n');
    const next = `<mxGraphModel><root><mxCell id="9" /></root></mxGraphModel>`;
    const result = replaceDrawioFence(text, next, MXGRAPH);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.text).toContain(MXFILE);
    expect(result.text).toContain(next);
    expect(result.text).not.toContain(MXGRAPH);
  });

  it('takes the only diagram when the previous xml cannot be found', () => {
    const text = fence(MXFILE);
    const result = replaceDrawioFence(text, MXGRAPH, '<mxfile>stale</mxfile>');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toContain(MXGRAPH);
    }
  });

  it('names no diagram when several exist and none matches', () => {
    const text = [fence(MXFILE), fence(MXGRAPH)].join('\n');
    const result = replaceDrawioFence(
      text,
      '<mxfile><diagram/></mxfile>',
      '<mxfile>stale</mxfile>',
    );
    expect(result).toMatchObject({ ok: false, code: 'not_found' });
  });

  it('refuses text that holds no diagram', () => {
    expect(replaceDrawioFence('just words', MXGRAPH)).toMatchObject({
      ok: false,
      code: 'no_fence',
    });
  });

  it('refuses to write something that is not a diagram', () => {
    expect(replaceDrawioFence(fence(MXFILE), 'not xml', MXFILE)).toMatchObject({
      ok: false,
      code: 'invalid_xml',
    });
  });

  it('keeps CRLF endings', () => {
    const text = `a\r\n\r\n\`\`\`drawio\r\n${MXFILE}\r\n\`\`\`\r\n`;
    const result = replaceDrawioFence(text, MXGRAPH, MXFILE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toBe(`a\r\n\r\n\`\`\`drawio\r\n${MXGRAPH}\r\n\`\`\`\r\n`);
    }
  });
});

describe('replaceDrawioInMessage', () => {
  it('rewrites the fence in the content part that holds it', () => {
    const message = {
      text: `intro\n\n${fence(MXFILE)}`,
      content: [{ type: 'text', text: `intro\n\n${fence(MXFILE)}` }],
    };
    const result = replaceDrawioInMessage(message, MXGRAPH, MXFILE);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.content?.[0].text).toBe(`intro\n\n${fence(MXGRAPH)}`);
    expect(result.text).toBe(`intro\n\n${fence(MXGRAPH)}`);
  });

  it('leaves a text body that had a different copy alone', () => {
    const message = {
      text: `intro\n\n${fence(MXGRAPH)}`,
      content: [{ type: 'text' as const, text: `intro\n\n${fence(MXFILE)}` }],
    };
    const result = replaceDrawioInMessage(message, MXGRAPH, MXFILE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.content?.[0].text).toBe(`intro\n\n${fence(MXGRAPH)}`);
    }
  });

  it('rewrites message text when there are no content parts', () => {
    const message = { text: `draw\n\n${fence(MXFILE)}` };
    const result = replaceDrawioInMessage(message, MXGRAPH, MXFILE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toBe(`draw\n\n${fence(MXGRAPH)}`);
    }
  });

  it('finds the diagram in a later content part', () => {
    const message = {
      content: [
        { type: 'think', text: 'thinking' },
        { type: 'text', text: fence(MXFILE) },
      ],
    };
    const result = replaceDrawioInMessage(message, MXGRAPH, MXFILE);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.content?.[0].text).toBe('thinking');
      expect(result.content?.[1].text).toBe(fence(MXGRAPH));
    }
  });

  it('says so when the message holds no diagram', () => {
    expect(replaceDrawioInMessage({ text: 'hi', content: [] }, MXGRAPH)).toMatchObject({
      ok: false,
      code: 'no_fence',
    });
  });
});
