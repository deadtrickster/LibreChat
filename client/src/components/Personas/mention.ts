/**
 * The `@word` being typed at the caret, if any. An @ at the very start of the composer
 * stays with LibreChat's model switcher unless the caller owns that position too.
 */
export function findMentionQuery(
  text: string,
  caret: number,
  { allowAtStart = false }: { allowAtStart?: boolean } = {},
): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([\p{L}\p{N}_.-]*)$/u.exec(before);
  if (!match) {
    return null;
  }
  const start = before.length - match[2].length - 1;
  if (start === 0 && !allowAtStart) {
    return null;
  }
  return { start, query: match[2] };
}

/** Replaces the `@query` at `start` with `@name ` and returns the new text and caret. */
export function applyMention(
  text: string,
  start: number,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const inserted = `@${name} `;
  const after = text.slice(caret).replace(/^[\p{L}\p{N}_.-]*/u, '');
  return {
    text: text.slice(0, start) + inserted + after.replace(/^ /, ''),
    caret: start + inserted.length,
  };
}

export function matchPersonas<T extends { name: string }>(personas: T[], query: string): T[] {
  const q = query.toLowerCase();
  return personas
    .filter((p) => p.name.toLowerCase().includes(q))
    .sort(
      (a, b) =>
        Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)) ||
        a.name.localeCompare(b.name),
    );
}
