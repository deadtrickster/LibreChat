/**
 * Background turns in a session's reply: harness notes (room lines, monitor findings, daemon
 * lines). A run of them is one block, so a reply full of them reads as one folded line. The model's
 * words are never a note: a run folds them only when the whole message is a wake turn.
 */

/** What one segment of a reply is, for the run finder: a note, the model's words, or else. */
export type BackgroundKind = 'note' | 'reply' | 'blank' | 'other';

/** Text is the model's own reply, whatever it says; only an empty part is nothing. */
export function textKind(text: string): BackgroundKind {
  return text.trim() === '' ? 'blank' : 'reply';
}

export type BackgroundRun = { start: number; end: number };

/** The run from the first shown segment to the last, when it shows at least two. */
function shownRun(
  kinds: readonly BackgroundKind[],
  from: number,
  to: number,
): BackgroundRun | null {
  let start = -1;
  let end = -1;
  let shown = 0;
  for (let i = from; i < to; i++) {
    if (kinds[i] !== 'blank') {
      start = start < 0 ? i : start;
      end = i;
      shown += 1;
    }
  }
  return shown >= 2 ? { start, end } : null;
}

/**
 * The runs to fold, as inclusive index ranges. A run is notes and the blanks between them; the
 * model's words and anything else end it, and one note alone is left as it is. A wake turn (the
 * session answering a delivery with no prompt) folds whole, its replies with its notes, when it
 * holds nothing but those.
 */
export function backgroundRuns(
  kinds: readonly BackgroundKind[],
  wakeTurn = false,
): BackgroundRun[] {
  if (wakeTurn && kinds.includes('note') && kinds.every((kind) => kind !== 'other')) {
    const whole = shownRun(kinds, 0, kinds.length);
    if (whole) {
      return [whole];
    }
  }
  const runs: BackgroundRun[] = [];
  let i = 0;
  while (i < kinds.length) {
    if (kinds[i] !== 'note') {
      i += 1;
      continue;
    }
    let j = i;
    while (j < kinds.length && (kinds[j] === 'note' || kinds[j] === 'blank')) {
      j += 1;
    }
    const run = shownRun(kinds, i, j);
    if (run) {
      runs.push(run);
    }
    i = j;
  }
  return runs;
}

/** A note as the block counts and compares it. */
export type BackgroundNote = { kind?: string; label?: string; text: string };

/** The word a note is counted under: its daemon tag, else its kind. */
export function noteWord(note: BackgroundNote): string {
  if (note.kind === 'daemon' && note.label) {
    return note.label;
  }
  return note.kind ?? 'note';
}

export function sameNote(a: BackgroundNote, b: BackgroundNote): boolean {
  return a.kind === b.kind && a.label === b.label && a.text.trim() === b.text.trim();
}

/** Counts per word, in first-seen order. */
export function noteCounts(notes: readonly BackgroundNote[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const note of notes) {
    const word = noteWord(note);
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()];
}

/** Rows of a block with identical consecutive notes merged into one row and a count. */
export type BackgroundRow<N> =
  | { type: 'note'; note: N; times: number }
  | { type: 'reply'; text: string };

/** One item of a block before rows are merged. */
export type BackgroundItem<N> = { type: 'note'; note: N } | { type: 'reply'; text: string };

export function backgroundRows<N extends BackgroundNote>(
  items: readonly BackgroundItem<N>[],
): BackgroundRow<N>[] {
  const rows: BackgroundRow<N>[] = [];
  for (const item of items) {
    const last = rows[rows.length - 1];
    if (item.type === 'note' && last?.type === 'note' && sameNote(last.note, item.note)) {
      last.times += 1;
      continue;
    }
    rows.push(item.type === 'note' ? { type: 'note', note: item.note, times: 1 } : item);
  }
  return rows;
}
