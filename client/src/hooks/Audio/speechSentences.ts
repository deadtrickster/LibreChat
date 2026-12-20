/** Short dotted words that do not end a sentence: "ст. л.", "z. B.", "Dr. Who". */
const ABBREVIATIONS = new Set(
  (
    'mr mrs ms dr st vs etc e.g i.e nr bzw usw ca z.b d.h u.a hr fr prof т.е т.д ' +
    'т.п г гг ст л ч мин см им др пр т д п н.э'
  ).split(' '),
);

/** Ends of sentences: punctuation, closing quotes or brackets, then whitespace. */
const BOUNDARY = /([.!?…]+)["'»”’)\]]*(\s+)/gu;

function endsSentence(text: string, punctuation: string, at: number, after: number): boolean {
  const next = text[after];
  if (next === undefined) {
    return false;
  }
  // A lowercase word after the stop means it was an abbreviation or an ellipsis mid-sentence.
  if (/\p{Ll}/u.test(next)) {
    return false;
  }
  if (!punctuation.startsWith('.')) {
    return true;
  }
  const word = /([\p{L}\p{N}.]+)$/u.exec(text.slice(0, at))?.[1] ?? '';
  if (/^\p{N}+$/u.test(word) || /^\p{N}/u.test(next)) {
    return false;
  }
  if (word.length === 1 || ABBREVIATIONS.has(word.toLowerCase())) {
    return false;
  }
  return true;
}

/**
 * Where a speakable piece of a growing text ends, from `from`. Streaming, it is the end of the
 * first whole sentence (`first`) or of the last whole sentence so far; a line break also ends
 * one. Once the text is done the rest is speakable. Returns `from` when nothing is yet.
 */
export function nextSpeechCut(text: string, from: number, done: boolean, first = false): number {
  if (done) {
    return text.length;
  }
  let cut = from;
  const body = text.slice(from);
  const lineBreaks = /\n\s*/g;
  let match: RegExpExecArray | null;
  BOUNDARY.lastIndex = 0;
  const cuts: number[] = [];
  while ((match = BOUNDARY.exec(body)) !== null) {
    const after = match.index + match[0].length;
    if (endsSentence(body, match[1], match.index, after)) {
      cuts.push(after);
    }
  }
  while ((match = lineBreaks.exec(body)) !== null) {
    const after = match.index + match[0].length;
    if (after < body.length && body.slice(0, match.index).trim()) {
      cuts.push(after);
    }
  }
  if (!cuts.length) {
    return from;
  }
  cuts.sort((a, b) => a - b);
  const pick = first ? cuts.find((c) => body.slice(0, c).trim().length > 0) : cuts[cuts.length - 1];
  if (pick !== undefined) {
    cut = from + pick;
  }
  return cut;
}
