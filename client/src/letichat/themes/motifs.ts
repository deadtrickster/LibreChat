/**
 * Decorative pictures drawn in-house as small SVG, served as data URIs. Nothing here is a
 * brand: the race car is a generic toy car with a number, the flag a plain chequer.
 */

const svg = (viewBox: string, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}">${body}</svg>`;

export const dataUri = (markup: string) => `data:image/svg+xml,${encodeURIComponent(markup)}`;

/** A felt banana: lemon peel body, a darker seam, brown tips. */
export const banana = svg(
  '0 0 64 64',
  '<path d="M12 18c-2 18 10 34 32 36 5 .5 9-1 11-3-3-1-6-1-9-2-16-4-26-15-28-31z" fill="#ffd938" stroke="#c99a12" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M18 22c3 13 12 22 26 26" fill="none" stroke="#e8b81c" stroke-width="2.5" stroke-linecap="round"/>' +
    '<path d="M10 14l3-4 5 3-2 5z" fill="#6b4a12"/><circle cx="55.5" cy="51" r="2.2" fill="#6b4a12"/>',
);

/** A rounded leaf with a vein. */
export const leaf = svg(
  '0 0 64 64',
  '<path d="M8 52C10 24 30 8 56 8c0 26-18 46-48 44z" fill="#5c9a3a" stroke="#3d7a26" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M12 50C24 36 36 24 50 14" fill="none" stroke="#2f6220" stroke-width="2.5" stroke-linecap="round"/>',
);

/** A friendly long-necked dinosaur with back plates. */
export const dino = svg(
  '0 0 96 64',
  '<path d="M22 30l6-8 6 7 6-9 6 9 6-7 5 8z" fill="#f28c28"/>' +
    '<ellipse cx="44" cy="40" rx="26" ry="14" fill="#4f9d6b" stroke="#2f6b48" stroke-width="2"/>' +
    '<path d="M64 36c8-4 10-14 12-22" fill="none" stroke="#4f9d6b" stroke-width="9" stroke-linecap="round"/>' +
    '<ellipse cx="80" cy="12" rx="9" ry="7" fill="#4f9d6b" stroke="#2f6b48" stroke-width="2"/>' +
    '<circle cx="83" cy="10" r="1.8" fill="#163a2a"/>' +
    '<path d="M20 40c-8 0-14 4-18 10 6 0 12-2 18-4" fill="#4f9d6b" stroke="#2f6b48" stroke-width="2" stroke-linejoin="round"/>' +
    '<rect x="28" y="48" width="7" height="12" rx="3.5" fill="#3f8a5a"/><rect x="52" y="48" width="7" height="12" rx="3.5" fill="#3f8a5a"/>',
);

/** A three-toed footprint. */
export const footprint = svg(
  '0 0 32 32',
  '<ellipse cx="16" cy="21" rx="7" ry="8" fill="#2f6b48"/>' +
    '<ellipse cx="8" cy="9" rx="3" ry="4.5" fill="#2f6b48" transform="rotate(-20 8 9)"/>' +
    '<ellipse cx="16" cy="6" rx="3" ry="4.5" fill="#2f6b48"/>' +
    '<ellipse cx="24" cy="9" rx="3" ry="4.5" fill="#2f6b48" transform="rotate(20 24 9)"/>',
);

/** A toy race car with speed lines and a number roundel. */
export const raceCar = svg(
  '0 0 96 56',
  '<path d="M2 24h14M4 32h12M6 40h10" stroke="#ff6a13" stroke-width="3" stroke-linecap="round"/>' +
    '<path d="M20 38c0-8 6-12 14-13l10-9h20l10 10c8 1 14 5 14 12v4H20z" fill="#ff6a13" stroke="#9a330a" stroke-width="2" stroke-linejoin="round"/>' +
    '<path d="M47 19h15l7 7H41z" fill="#dbe8ff" stroke="#9a330a" stroke-width="1.5"/>' +
    '<path d="M22 33h66" stroke="#ffffff" stroke-width="3"/>' +
    '<circle cx="58" cy="33" r="6" fill="#ffffff" stroke="#9a330a" stroke-width="1.5"/>' +
    '<path d="M56.5 30.5l2-1v7" fill="none" stroke="#1d1d23" stroke-width="1.8" stroke-linecap="round"/>' +
    '<circle cx="34" cy="44" r="8" fill="#1d1d23"/><circle cx="34" cy="44" r="3.5" fill="#b4b4be"/>' +
    '<circle cx="76" cy="44" r="8" fill="#1d1d23"/><circle cx="76" cy="44" r="3.5" fill="#b4b4be"/>',
);

/** A chequered flag on a pole. */
export const flag = svg(
  '0 0 48 48',
  '<rect x="6" y="4" width="3" height="42" rx="1.5" fill="#4b4b55"/>' +
    '<rect x="9" y="6" width="32" height="20" fill="#ffffff" stroke="#1d1d23" stroke-width="1.5"/>' +
    Array.from({ length: 4 * 5 }, (_, i) => {
      const col = i % 4;
      const row = Math.floor(i / 4);
      return (col + row) % 2 === 0
        ? `<rect x="${9 + col * 8}" y="${6 + row * 4}" width="8" height="4" fill="#1d1d23"/>`
        : '';
    }).join(''),
);

/** Edge strips, one tile wide, repeated along the header's lower edge. */
export const strips = {
  bananas: svg(
    '0 0 24 8',
    '<path d="M0 5c4-4 8-4 12 0s8 4 12 0" fill="none" stroke="#5c9a3a" stroke-width="2"/><circle cx="12" cy="5" r="1.6" fill="#ffd938"/>',
  ),
  dinos: svg('0 0 16 8', '<path d="M0 8l4-6 4 6 4-6 4 6z" fill="#f28c28"/>'),
  raceCars: svg(
    '0 0 16 8',
    '<rect width="16" height="8" fill="#ffffff"/><rect width="4" height="4" fill="#1d1d23"/><rect x="8" width="4" height="4" fill="#1d1d23"/><rect x="4" y="4" width="4" height="4" fill="#1d1d23"/><rect x="12" y="4" width="4" height="4" fill="#1d1d23"/>',
  ),
} as const;
