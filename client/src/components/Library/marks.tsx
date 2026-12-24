import React from 'react';

type Range = [number, number];

/** Text cut at every range edge; a piece inside a passage range is a strong mark, inside only a
 *  query-term range a light one. */
export function markedText(text: string, passage: Range[], terms: Range[] = []): React.ReactNode[] {
  const edges = new Set<number>([0, text.length]);
  for (const [a, b] of [...passage, ...terms]) {
    edges.add(Math.max(0, Math.min(a, text.length)));
    edges.add(Math.max(0, Math.min(b, text.length)));
  }
  const cuts = [...edges].sort((x, y) => x - y);
  const inside = (rs: Range[], a: number, b: number) => rs.some(([s, e]) => s <= a && b <= e);
  const out: React.ReactNode[] = [];
  let firstPassage = true;
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [a, b] = [cuts[i], cuts[i + 1]];
    if (a === b) {
      continue;
    }
    const piece = text.slice(a, b);
    if (inside(passage, a, b)) {
      out.push(
        <mark
          key={a}
          data-testid="library-passage"
          data-first={firstPassage ? 'true' : undefined}
          className="bg-status-warning-border/50 text-text-primary rounded-sm"
        >
          {piece}
        </mark>,
      );
      firstPassage = false;
    } else if (inside(terms, a, b)) {
      out.push(
        <mark
          key={a}
          className="decoration-status-warning-border bg-transparent text-inherit underline decoration-2"
        >
          {piece}
        </mark>,
      );
    } else {
      out.push(piece);
    }
  }
  return out;
}
