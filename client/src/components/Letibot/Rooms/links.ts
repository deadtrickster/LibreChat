/**
 * The links in a room line. A line is plain text said by a seat, so nothing in it is markup: the
 * only thing that becomes interactive is an `http` or `https` address, and a `javascript:` address
 * written in a line stays the text it is.
 */
export type RoomTextPart = { kind: 'text'; value: string } | { kind: 'link'; value: string };

const ADDRESS = /https?:\/\/[^\s<>"'`]+/g;

/** Punctuation that ends a sentence rather than an address. */
const TRAILING = /[.,;:!?]+$/;

/**
 * A closing bracket belongs to the address only when the address opened one: a line that ends
 * `(see https://example.test/a)` keeps its own paren, one that ends in `/Foo_(bar)` keeps its own.
 */
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

function trimAddress(value: string): string {
  let address = value;
  for (;;) {
    const last = address.slice(-1);
    if (TRAILING.test(last)) {
      address = address.slice(0, -1);
      continue;
    }
    const opener = CLOSERS[last];
    if (opener != null && !address.includes(opener)) {
      address = address.slice(0, -1);
      continue;
    }
    return address;
  }
}

/** The line as parts: text between the addresses, and the addresses themselves. */
export function splitRoomText(text: string): RoomTextPart[] {
  const parts: RoomTextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const start = match.index ?? 0;
    const address = trimAddress(match[0]);
    if (address === '') {
      continue;
    }
    if (start > cursor) {
      parts.push({ kind: 'text', value: text.slice(cursor, start) });
    }
    parts.push({ kind: 'link', value: address });
    // What the trim took off the end is text again, and the next search starts after it.
    cursor = start + address.length;
  }
  if (cursor < text.length) {
    parts.push({ kind: 'text', value: text.slice(cursor) });
  }
  return parts;
}
