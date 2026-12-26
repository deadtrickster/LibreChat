/**
 * The vendored three-cad-viewer build and the policy the sandboxed CAD frame runs under.
 * `__tests__/pin.test.ts` checks the two hashes against `client/public/cad-viewer/`.
 */
export const THREE_CAD_VIEWER_VERSION = '4.3.9';
export const THREE_CAD_VIEWER_SHA256 =
  '40ef6dce61a11f3d93fb3443941f45187f0ecf3e78e2c76a1763dcc937d3ea5a';
export const THREE_CAD_VIEWER_CSS_SHA256 =
  '93de7b6eac0517a7d35f623007dcb96a93d6b5afd7bbab73fb791ffc8b1109bc';

/** The frame is opaque-origin (`sandbox="allow-scripts"`): inline bundle only, no network at all. */
export const CAD_FRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'";
