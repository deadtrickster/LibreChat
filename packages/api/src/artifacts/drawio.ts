/**
 * draw.io diagrams in a stored message: which fenced blocks are diagrams, and
 * replacing one with the XML an edit produced.
 *
 * A diagram lives where the model put it - a ```drawio fence in the message's
 * text or in one of its text parts - so saving an edit is the same act as
 * LibreChat's artifact editor: rewrite that span and save the message, which
 * publishes it to the participants of a shared chat.
 */

export const DRAWIO_MAX_CHARS = 2_000_000;

export type DrawioFence = {
  /** Offset of the first character of the diagram body in the text. */
  start: number;
  /** Offset just past the last character of the body (before the closing fence). */
  end: number;
  /** The body as written, without the fence lines. */
  xml: string;
};

export type DrawioXmlCheck =
  | { ok: true; root: 'mxfile' | 'mxGraphModel' }
  | { ok: false; code: 'empty' | 'too_large' | 'not_drawio' | 'malformed'; message: string };

export type ReplaceDrawioResult =
  | { ok: true; text: string; xml: string }
  | { ok: false; code: 'no_fence' | 'not_found' | 'invalid_xml'; message: string };

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*drawio[ \t]*$/i;

type Line = { start: number; end: number; text: string };

function lines(text: string): Line[] {
  const out: Line[] = [];
  const push = (start: number, end: number) => {
    /* The carriage of a CRLF line end is not part of what the line says, and
     * a fence line that kept it would never match. */
    out.push({ start, end, text: text.slice(start, end).replace(/\r$/, '') });
  };
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      push(start, i);
      start = i + 1;
    }
  }
  push(start, text.length);
  return out;
}

/**
 * Every ```drawio fenced block in `text`, in order.
 *
 * The closing fence is the next line of the same marker at least as long as the
 * opener, as CommonMark closes it; a block that is never closed is not a
 * diagram yet - it is a reply still being written - and is left alone.
 */
export function findDrawioFences(text: string): DrawioFence[] {
  const fences: DrawioFence[] = [];
  if (typeof text !== 'string' || text.length === 0) {
    return fences;
  }
  const all = lines(text);
  for (let i = 0; i < all.length; i++) {
    const open = FENCE_OPEN.exec(all[i].text);
    if (open == null) {
      continue;
    }
    const marker = open[1][0];
    const length = open[1].length;
    const closes = /^( {0,3})([`~]+)[ \t]*$/;
    for (let j = i + 1; j < all.length; j++) {
      const close = closes.exec(all[j].text);
      if (close == null || close[2][0] !== marker || close[2].length < length) {
        continue;
      }
      const start = all[i].end + 1;
      const end = j > i + 1 ? all[j - 1].end + 1 : start;
      fences.push({
        start,
        end: Math.min(end, text.length),
        xml: text.slice(start, Math.min(end, text.length)),
      });
      i = j;
      break;
    }
  }
  return fences;
}

/**
 * Whether `xml` is a draw.io document.
 *
 * The client parses the document before it sends it, so this is the boundary
 * check a second caller has to pass: the root is one of the two draw.io
 * elements, it is closed, and it is not larger than a message may hold.
 */
export function validateDrawioXml(xml: unknown): DrawioXmlCheck {
  if (typeof xml !== 'string') {
    return { ok: false, code: 'empty', message: 'the diagram is empty' };
  }
  const text = xml.trim();
  if (text.length === 0) {
    return { ok: false, code: 'empty', message: 'the diagram is empty' };
  }
  if (text.length > DRAWIO_MAX_CHARS) {
    return { ok: false, code: 'too_large', message: 'the diagram is too large to store' };
  }
  const root =
    /^(?:<\?xml[^>]*\?>\s*(?:<!--[\s\S]*?-->\s*)*)?<(mxfile|mxGraphModel)(?:[\s>]|$)/.exec(text);
  if (root == null) {
    return {
      ok: false,
      code: 'not_drawio',
      message: 'not a draw.io diagram: expected an <mxfile> or <mxGraphModel> document',
    };
  }
  const name = root[1] as 'mxfile' | 'mxGraphModel';
  if (!new RegExp(`</${name}\\s*>\\s*(?:<!--[\\s\\S]*?-->\\s*)*$`).test(text)) {
    return {
      ok: false,
      code: 'malformed',
      message: `the <${name}> is not closed: the document is incomplete`,
    };
  }
  return { ok: true, root: name };
}

/** Replace one diagram in `text` with `xml`.
 *
 * `previous` names which one: a message may hold several diagrams, and the
 * editor only knows the XML it opened with. When no fence matches it, the call
 * still succeeds if the message holds exactly one diagram - the diagram was
 * changed under the editor's feet and there is nothing else it could mean.
 */
export function replaceDrawioFence(
  text: string,
  xml: string,
  previous?: string | null,
): ReplaceDrawioResult {
  const check = validateDrawioXml(xml);
  if (!check.ok) {
    return { ok: false, code: 'invalid_xml', message: check.message };
  }
  const fences = findDrawioFences(text);
  if (fences.length === 0) {
    return { ok: false, code: 'no_fence', message: 'this message holds no draw.io diagram' };
  }
  const wanted = typeof previous === 'string' ? previous.trim() : '';
  let target: DrawioFence | undefined;
  if (wanted.length > 0) {
    target = fences.find((fence) => fence.xml.trim() === wanted);
  }
  if (target == null && (wanted.length === 0 || fences.length === 1)) {
    target = fences[0];
  }
  if (target == null) {
    return {
      ok: false,
      code: 'not_found',
      message: 'the diagram being replaced is no longer in this message',
    };
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const body = `${xml.trim()}${eol}`;
  return {
    ok: true,
    text: text.slice(0, target.start) + body + text.slice(target.end),
    xml: target.xml,
  };
}

type TextPart = { type?: string; text?: string };

export type DrawioMessage = {
  text?: string;
  content?: TextPart[];
};

export type DrawioUpdate =
  | { ok: true; text?: string; content?: TextPart[]; changed: boolean }
  | { ok: false; code: 'no_fence' | 'not_found' | 'invalid_xml'; message: string };

/**
 * The message with the diagram replaced, wherever the message keeps it: the
 * first text part that holds a diagram, else `text`. `text` is kept in step
 * when both carried the same diagram, so a message never holds two versions.
 */
export function replaceDrawioInMessage(
  message: DrawioMessage,
  xml: string,
  previous?: string | null,
): DrawioUpdate {
  const content = Array.isArray(message.content) ? message.content : undefined;
  const partIndex = content?.findIndex(
    (part) =>
      part?.type === 'text' &&
      typeof part.text === 'string' &&
      findDrawioFences(part.text).length > 0,
  );

  if (content != null && partIndex != null && partIndex >= 0) {
    const part = content[partIndex];
    const result = replaceDrawioFence(part.text ?? '', xml, previous);
    if (!result.ok) {
      return result;
    }
    const nextContent = content.map((entry, index) =>
      index === partIndex ? { ...entry, text: result.text } : entry,
    );
    let text = message.text;
    if (typeof text === 'string' && typeof previous === 'string' && previous.trim().length > 0) {
      const mirrored = replaceDrawioFence(text, xml, previous);
      if (mirrored.ok) {
        text = mirrored.text;
      }
    }
    return { ok: true, content: nextContent, text, changed: true };
  }

  if (typeof message.text === 'string') {
    const result = replaceDrawioFence(message.text, xml, previous);
    if (!result.ok) {
      return result;
    }
    return { ok: true, text: result.text, content, changed: true };
  }

  return { ok: false, code: 'no_fence', message: 'this message holds no draw.io diagram' };
}
