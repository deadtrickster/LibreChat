# libs — the curated sandbox bundle

One file, `games-lib.bundle.js`, evaluated in front of every rules
file that names `lib`. A game never imports: the service hands it the
libraries, so the sandbox stays closed and one bundle is the whole surface.

```js
lib.Chess      // chess.js: move generation, FEN, SAN, PGN
lib.chessAI    // js-chess-engine: { Game, ai, moves, status, getFen }
lib.grid       // grid helpers: coordinates, seeded picks, paths (our own)
lib.versions   // what the bundle was built from
```

The engine skips the bundle for a rules file that never mentions `lib`, so
a tic-tac-toe move does not pay for the chess parse. A cold call that does
use it pays about 10 ms in release (27 ms measured in the debug profile).

## Rebuilding

```
./build.sh            # writes games-lib.bundle.js
./build.sh --check    # rebuilds and fails if the committed file differs
```

`build.sh` downloads the tarballs pinned in `SOURCES` by version and
sha256, unpacks them into a scratch directory (`$GAMES_LIB_BUILD_DIR`,
default `$TMPDIR/games-lib-build`), bundles `entry.js` with the pinned
esbuild, and copies each library's `LICENSE` into `licences/`. Nothing is
written outside the scratch directory, the bundle and `licences/`.

The bundle is not in a `dist/` directory on purpose: the repo's
`.gitignore` excludes any `dist/`, and this file has to be in the tree.

The built bundle is committed on purpose: `cargo build` and the Dockerfile
need no JS toolchain and no network. `--check` is what proves the committed
file is what `SOURCES` builds. esbuild output depends only on the pinned
inputs, so a rebuild is byte-for-byte identical.

## What is in the bundle

| library | version | licence | used for |
|---|---|---|---|
| [chess.js](https://github.com/jhlywa/chess.js) | 1.4.0 | BSD-2-Clause (`licences/chess.js.BSD-2-Clause.txt`) | chess rules: legal moves, FEN, SAN, check and mate |
| [js-chess-engine](https://github.com/josefjadrny/js-chess-engine) | 2.4.6 | MIT (`licences/js-chess-engine.MIT.txt`) | the chess bot: alpha-beta search with levels 1-5 |
| grid helpers (`grid.js`) | this repo | same as the crate | tile games: coordinates, seeded shuffle and picks, BFS paths, level art |

Neither upstream file is patched: the bundle is their published `dist`
output, concatenated and minified by esbuild. Nothing in the bundle is
exposed to a browser; it runs only inside the QuickJS sandbox.

Two things to know about the chess halves:

- js-chess-engine's public move form is `{"E2": "E4"}` and **drops the
  promotion piece**. `templates/chess` picks the promotion itself and lets
  chess.js validate it.
- The engine's transposition table is sized by level (8 MB at level 4 in
  browser mode). The sandbox heap is 32 MB, so a bot passes `ttSizeMB`
  explicitly rather than taking the default.
