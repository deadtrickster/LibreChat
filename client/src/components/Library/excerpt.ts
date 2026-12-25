/** Words of a query worth marking: three letters or more, any script. */
export function queryWords(query: string): string[] {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  return Array.from(new Set(words));
}

export type ExcerptPart = { text: string; hit: boolean };

const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * About `size` characters of a hit around its first query word, cut at word edges, with every
 * query word marked. A chunk opens with its "Title > Section" heading line; that is dropped,
 * since the row already says it.
 */
export function excerpt(text: string, query: string, title = '', size = 280): ExcerptPart[] {
  let body = text;
  const nl = body.indexOf('\n');
  const head = nl > 0 ? body.slice(0, nl).trim() : '';
  if (title && (head === title || head.startsWith(`${title} > `))) {
    body = body.slice(nl + 1);
  }
  body = body.replace(/^#+ /gm, '');
  body = body.replace(/\s+/g, ' ').trim();
  const words = queryWords(query);
  const lower = body.toLowerCase();
  const first = words
    .map((w) => lower.indexOf(w))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b)[0];
  let start = 0;
  if (first != null && first > size / 3) {
    start = body.lastIndexOf(' ', first - Math.floor(size / 3));
    start = start < 0 ? 0 : start + 1;
  }
  let end = Math.min(body.length, start + size);
  if (end < body.length) {
    const cut = body.lastIndexOf(' ', end);
    end = cut > start ? cut : end;
  }
  const piece = `${start > 0 ? '… ' : ''}${body.slice(start, end)}${end < body.length ? ' …' : ''}`;
  if (words.length === 0) {
    return [{ text: piece, hit: false }];
  }
  const re = new RegExp(`(${words.map(escape).join('|')})`, 'giu');
  return piece
    .split(re)
    .filter((t) => t !== '')
    .map((t) => ({ text: t, hit: words.includes(t.toLowerCase()) }));
}

/** "about 350 pages" from a character count; a page is taken as 1800 characters. */
export const pagesOf = (chars?: number) =>
  chars != null && chars > 0 ? Math.max(1, Math.round(chars / 1800)) : null;
