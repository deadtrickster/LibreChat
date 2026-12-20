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

/** Matches on name, username, handle or an alias, case-insensitively, prefix matches first. */
export function matchMentions<
  T extends { name: string; username?: string; handle?: string; aliases?: string[] },
>(items: T[], query: string): T[] {
  const q = query.toLocaleLowerCase();
  const hit = (value: string | undefined) => (value ?? '').toLocaleLowerCase().includes(q);
  const primary = (item: T) => item.handle ?? item.name;
  return items
    .filter(
      (item) =>
        hit(item.name) ||
        hit(item.username) ||
        hit(item.handle) ||
        (item.aliases ?? []).some((alias) => hit(alias)),
    )
    .sort(
      (a, b) =>
        Number(!primary(a).toLocaleLowerCase().startsWith(q)) -
          Number(!primary(b).toLocaleLowerCase().startsWith(q)) ||
        primary(a).localeCompare(primary(b)),
    );
}

export const matchPersonas = <T extends { name: string; handle?: string; aliases?: string[] }>(
  personas: T[],
  query: string,
): T[] => matchMentions(personas, query);
