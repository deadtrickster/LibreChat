# WP1 — games service core: work in progress

Branch `canvas-wp1-games-core` off rc-30 `6129a0eaf6` in this worktree
(`~/librechat-fork-games`). Plan: `~/canvas-games-plan.md` (copy of
`~/letibot-build/design/canvas-games-plan.md` on the coordinator), sections
2 (architecture, Rules runtime), 3 (rules.js API), 4 (protocol +
enforcement order), 11 WP1, 12 + operator decisions. **Operator override:
the service is Rust, not Node.**

## Done (committed)

`services/games/` — own Cargo workspace (`[workspace]`), binary `gamesd`.

- `src/engine.rs` — QuickJS via rquickjs 0.15. One fresh runtime per call
  on a dedicated 4 MB-stack thread; `set_memory_limit(32 MB)`,
  `set_max_stack_size(512 KB)`, interrupt handler vs wall clock
  (`MOVE_DEADLINE` 200 ms for run/active, `SLOW_DEADLINE` 2 s for
  meta/setup/bot). No console/loader/host bindings. Prelude replaces
  `Math.random` with mulberry32 seeded per call; defines `invalid(msg)`
  (returns `{__invalid: msg}`) and `lib = {}`. Rules file declares
  `const game = {...}`; harness `__invoke(kind, payloadJson)` bridges one
  JSON in, one JSON out; rules eval named `rules.js` for stack frames.
  `classify()` maps QuickJS words: "interrupted"→Timeout,
  "out of memory"→Memory, "stack overflow"→Stack, else Parse/Crash.
  `EngineError::action_message()` is the model-actionable sentence.
- `src/rng.rs` — `derive(match_seed, seq, tag)` (SplitMix64): setup uses
  seq=-1, moves use their committed seq, bots add a `bot:<player>` tag.
  Move log + match seed replays every draw.
- `src/store.rs` — rusqlite (bundled) WAL, one mutex'd connection. Tables
  exactly as the plan: games, versions, matches(id, game_id, version,
  status, options, seed, seq, snapshot_json), seats(match_id, player,
  kind, user_id, level, name), moves(match_id, seq, player, move_name,
  args_json, at). `commit_move` = seq bump + snapshot + log row in one
  transaction, guarded by `WHERE seq = next-1`. `new_seed()`,
  `join_seat` with `JoinOutcome`. Two unit tests.
- `src/views.rs` — `view_for(snapshot, you, seq)` = {you, seq, public,
  secret: state.secret[you]}; `hidden` never serialized; spectator gets
  public only. `is_over`, `winner_of`, `seats_frame` (online = cpu or
  claimed; live presence is a later WP — noted deviation).
- `src/stream.rs` — per-match `broadcast<u64>` hub: carries seq bumps
  only, never state; each SSE connection recomputes its own view.
- `Cargo.lock` committed. Banned-string scan over the tree: 0.

## Not done yet

`src/lib.rs` already names these, so **the crate does not link yet**:

1. `src/http.rs` — axum 0.8 router + handlers. Routes (identity header
   `X-User-Id`, service is internal-network only): `GET /healthz`;
   `POST /games` (create: engine Meta → compile every move schema with
   jsonschema 0.67 `Validator::new` → Setup smoke test with p0..p(min) →
   checks list); `POST /games/{id}/versions`; `GET /games/{id}`;
   `POST /games/{id}/matches` (seats `[{kind: human|cpu, user_id?,
   level?, name?}]` → players p0..; auto-start when all human seats
   claimed); `POST /matches/{id}/join`; `GET /matches/{id}`;
   `POST /matches/{id}/moves {move, args, expect_seq?}`;
   `POST /matches/{id}/resign`; `GET /matches/{id}/log` (args hidden
   until over); `GET /matches/{id}/events` (SSE: `seats`, `view` per
   seat, `over` once then close; subscribe-before-read; lagged →
   recompute). Enforcement order, each refusal one actionable sentence:
   seat-of-caller → expect_seq (409 with current seq) → move name exists
   (list the moves) → args schema (jsonschema `iter_errors`, first
   error + instance_path) → caller in `active(state)` → engine Run
   (invalid = the game's sentence) → result has `public` object → state
   ≤ 256 KB (`STATE_LIMIT_BYTES`) → commit, bump seq, run bots, publish.
   Per-match std Mutex from a map in AppState, whole pipeline in
   `spawn_blocking`. Validator/meta cache keyed (game_id, version).
2. `src/bots.rs` — after each commit: while `active` contains a cpu
   seat, call `bot` (2 s, seed tag `bot:<player>`), feed `{move, args}`
   through checks 2/3 + Run + 6/7, commit each (own seq), cap 16 per
   trigger; a broken bot logs and stops, never fails the committed
   human move.
3. `src/main.rs` — args/env `--db` / `GAMES_DB`, `--addr` / `GAMES_ADDR`
   (default `127.0.0.1:9077`; print `listening on <addr>` for tests),
   SIGTERM shutdown.
4. Fixtures `tests/fixtures/tic_tac_toe.rules.js` and
   `tests/fixtures/sea_battle.rules.js` (8x8, five ships [4,3,3,2,2],
   phase place→battle, moves `place{ship,row,col,dir enum}` and
   `fire{row,col}`; sunk ship's cells become public **at** the sink
   only).
5. Tests: engine (deadline, memory cap, stack, no globals —
   `fetch/require/process/setTimeout/XMLHttpRequest` all undefined + no
   carry-over between calls — seeded replay), enforcement order (each
   refusal + 409), e2e tic-tac-toe and sea battle (two scripted
   clients), **wire leak test** (p1's raw SSE bytes up to the first sunk
   frame, minus its own `secret` subtree, contain none of p0's fleet
   cells; p1 fires nothing before the boundary), restart-resume (spawn
   `env!("CARGO_BIN_EXE_gamesd")`, play, kill, restart same db, same
   seq, keep playing).
6. `Dockerfile` (rust:1-bookworm multistage → bookworm-slim),
   `compose.snippet.yml` (internal network, no published ports),
   `README.md`.

## Build rules on this box

`nice -n 19 cargo -j 4`; sccache wrapper is in `~/.cargo/config.toml`;
host cargo 1.100 (no `/build`, `/data` here — target dir stays local,
deviation from the rust-builds skill). Run `cargo test -p games` — wait,
this is a standalone workspace: plain `cargo test` inside
`services/games`. Never `--workspace` from the repo root (no Rust
workspace there).

## Commits

As the operator's git identity set on this box (git config; name and
email are metadata only — never written in repo files), no trailers,
`-F <file>` in /tmp. Never push, never merge, never touch `~/librechat*`
other worktrees.
