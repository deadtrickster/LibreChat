# three-cad-viewer 4.3.9 (vendored)

The CAD card inlines these two files into the `srcdoc` of a sandboxed iframe
(`sandbox="allow-scripts"`, opaque origin), so the frame makes no network request.

- Source: npm `three-cad-viewer@4.3.9` (`dist/three-cad-viewer.esm.min.js`, `dist/three-cad-viewer.css`)
- License: MIT, copy in `LICENSE`
- sha256:
  - `three-cad-viewer.esm.min.js` `40ef6dce61a11f3d93fb3443941f45187f0ecf3e78e2c76a1763dcc937d3ea5a`
  - `three-cad-viewer.css` `93de7b6eac0517a7d35f623007dcb96a93d6b5afd7bbab73fb791ffc8b1109bc`

The hashes are pinned in `client/src/components/Cad/pin.ts` and checked by
`client/src/components/Cad/__tests__/pin.test.ts`. Replace the files and the pins together.
