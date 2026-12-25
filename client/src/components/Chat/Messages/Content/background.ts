/**
 * Background turns in a session's reply: harness notes (room lines, monitor findings, daemon
 * lines) and the model's no-op answers to them ("Nothing pending."). A run of them is one block,
 * so a reply full of them reads as one folded line instead of a column of chips and filler.
 */

/** What one segment of a reply is, for the run finder. */
export type BackgroundKind = 'note' | 'reply' | 'blank' | 'other';

/** The answer a model gives a note that asks nothing of it. Longer or other prose is a reply. */
const NOOP =
  /^(?:nothing (?:pending|new|to do|for me|further|else)|standing by|no action|noted|acknowledged|ack|ok|okay|waiting|idle|no change|no-op|still (?:idle|waiting|standing by)|all quiet|nothing on my side)\b[^\n]*$/i;

/** The longest no-op answer; anything longer says something. */
const NOOP_CHARS = 80;

export function isNoopReply(text: string): boolean {
  const value = text.trim();
  return value !== '' && value.length <= NOOP_CHARS && NOOP.test(value);
}

export function textKind(text: string): BackgroundKind {
  if (text.trim() === '') {
    return 'blank';
  }
  return isNoopReply(text) ? 'reply' : 'other';
}

export type BackgroundRun = { start: number; end: number };

/**
 * The runs to fold, as inclusive index ranges. A run opens on a note and takes the notes, no-op
 * replies and blanks after it; anything else ends it. A run with one note and nothing else is
 * left alone: one line needs no fold.
 */
export function backgroundRuns(kinds: readonly BackgroundKind[]): BackgroundRun[] {
  const runs: BackgroundRun[] = [];
  let i = 0;
  while (i < kinds.length) {
    if (kinds[i] !== 'note') {
      i += 1;
      continue;
    }
    let end = i;
    let shown = 0;
    let j = i;
    while (j < kinds.length && kinds[j] !== 'other') {
      if (kinds[j] !== 'blank') {
        shown += 1;
        end = j;
      }
      j += 1;
    }
    if (shown >= 2) {
      runs.push({ start: i, end });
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
