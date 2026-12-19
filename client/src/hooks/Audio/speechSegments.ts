/** A short first segment starts playback while the rest of a long reply is still synthesized. */
export const FIRST_SEGMENT_CHARS = 160;
export const NEXT_SEGMENT_CHARS = 320;

/** Splits spoken text into ordered batches of whole sentences: the first batch is short so
 *  audio starts sooner, later batches are larger so a long reply stays a few TTS requests. */
export function splitSpeechSegments(
  text: string,
  first = FIRST_SEGMENT_CHARS,
  next = NEXT_SEGMENT_CHARS,
): string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return [];
  }

  const segments: string[] = [];
  let limit = first;
  let current = '';
  const flush = () => {
    const trimmed = current.trim();
    if (trimmed) {
      segments.push(trimmed);
    }
    current = '';
    limit = next;
  };

  for (const sentence of splitSentences(normalized)) {
    for (const piece of breakLongPiece(sentence, limit)) {
      if (current && current.length + 1 + piece.length > limit) {
        flush();
      }
      current = current ? `${current} ${piece}` : piece;
      if (current.length >= limit) {
        flush();
      }
    }
  }
  flush();
  return segments;
}

/** Keeps each sentence's closing punctuation and whitespace with the sentence it ends. */
function splitSentences(text: string): string[] {
  const sentences: string[] = [];
  const boundary = /[.!?…。！？]+["'”’)\]]*(?:\s+|$)/g;
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = boundary.exec(text)) !== null) {
    if (match[0].length === 0) {
      boundary.lastIndex++;
      continue;
    }
    const end = match.index + match[0].length;
    const sentence = text.slice(start, end).trim();
    if (sentence) {
      sentences.push(sentence);
    }
    start = end;
  }
  const rest = text.slice(start).trim();
  if (rest) {
    sentences.push(rest);
  }
  return sentences;
}

/** Cuts a sentence longer than the limit at punctuation or whitespace, never mid-word when avoidable. */
function breakLongPiece(piece: string, max: number): string[] {
  const parts: string[] = [];
  let rest = piece.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = -1;
    for (const separator of [', ', '; ', ': ', ' ']) {
      cut = Math.max(cut, window.lastIndexOf(separator));
    }
    cut = cut > 0 ? cut + 1 : max;
    const head = rest.slice(0, cut).trim();
    if (head) {
      parts.push(head);
    }
    rest = rest.slice(cut).trim();
  }
  if (rest) {
    parts.push(rest);
  }
  return parts;
}
