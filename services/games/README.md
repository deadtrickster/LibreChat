# games — the authoritative games service

One container, one SQLite file, no network of its own. It owns games,
their versions, matches, seats, the move log and the snapshots, and it is
the only place game rules run. The LibreChat api is a thin proxy in front
of it; a browser never talks to this service.

`cargo test` here is the whole gate for the crate. It is its own Cargo
workspace (`[workspace]` in `Cargo.toml`) so the JS build never touches
it. The binary is `gamesd`.

## Modules

| file | what it guarantees |
|---|---|
| `engine.rs` | QuickJS (rquickjs) sandbox. One fresh runtime per call on a 4 MB thread: 32 MB heap, 512 KB stack, 200 ms for `run`/`active`, 2 s for `meta`/`setup`/`bot`. No console, no loader, no host bindings; `Math.random` is replaced by a mulberry32 seeded per call. `invalid(msg)` is the game's own refusal, not a crash. A rules file that names `lib` gets the curated bundle evaluated in front of it. |
| `rng.rs` | `derive(match_seed, seq, tag)`. Setup uses `seq = -1`, a committed move uses its own `seq`, a bot adds `bot:<player>`. The move log plus the match seed replays every draw. |
| `store.rs` | rusqlite (bundled), WAL, one mutex'd connection. A move commit is one transaction: `seq` bump + snapshot + log row, guarded by `WHERE seq = next-1`, so a stale commit is refused rather than applied twice. |
| `views.rs` | The only serializer a client ever sees: `public` plus the reader's own `secret`. `hidden` never leaves the process; a spectator gets `public` alone. |
| `stream.rs` | Per-match `broadcast<u64>`. It carries sequence numbers, never state — each SSE connection recomputes its own seat's view, so no broadcast can hand one seat another's secret. |
| `http.rs` | axum router, identity, the enforcement order, SSE frames, the meta/schema cache keyed by (game, version). |
| `bots.rs` | The cpu seats. Each bot answer goes through the same gates as a human move; a broken bot logs and passes, it never fails the move that woke it. 16 bot moves per trigger (`MAX_BOT_MOVES_PER_TRIGGER`), and a match whose remaining seats are all cpu keeps going in batches of its own until it ends. |

## rules.js

A game declares one object; the engine calls into it and nothing else:

```js
const game = {
  name: 'Sea battle',
  players: { min: 2, max: 2 },
  options: { /* JSON Schema for match options, optional */ },
  setup: ({ players, options, random }) => ({ public: {}, secret: {}, hidden: {} }),
  active: (state) => ['p0'],            // who may move; [] ends the match
  moves: { fire: { args: {/* JSON Schema */}, run: (state, ctx) => state } },
  bot: (state, player, random, level) => ({ move: 'fire', args: {} })  // optional
};
```

`run` returns the whole state, or `invalid('one sentence the player reads')`.
A state is `{ public, secret?, hidden? }`: `public` reaches everyone,
`secret[player]` reaches that player only, `hidden` reaches nobody. State
over 256 KB serialized is refused.

A rules file may read `lib`: the curated bundle of `libs/`, with
`lib.Chess`, `lib.chessAI`, `lib.grid` and `lib.versions`. Nothing else is
importable, and a file that never names `lib` does not pay for parsing
it. See `libs/README.md`.

Five games ship in `templates/` and are what a lobby hands out: see
`templates/README.md` for their slugs, the habits that bite a template's
author, and which test drives which half.

## The chess bot, and why the cap is level 4

`templates/chess` searches with js-chess-engine on a 0.5 MB transposition
table (the sandbox heap is 32 MB, so the table is sized rather than
taken). Twenty middle-game positions, one sandbox call each, debug
profile - the numbers that picked the cap:

| level | p50 | p95 | max |
|---|---|---|---|
| 1 | 36 ms | 39 ms | 40 ms |
| 2 | 56 ms | 71 ms | 83 ms |
| 3 | 128 ms | 196 ms | 200 ms |
| 4 | 454 ms | 660 ms | 878 ms |
| 5 | 1802 ms | 1962 ms | 1962 ms, 17 of 20 over the 2 s deadline |

So `BOT_LEVEL_MAX = 4`: the highest level whose p95 fits under the 2 s
`bot` deadline with nothing over it. `tests/chess_bot_latency.rs` measures
this again and fails if the declared cap and the measured one drift apart,
in either direction.

## HTTP

Identity is the `X-User-Id` header the LibreChat api sets after it checks
the session; the service is internal-network only, so a browser cannot
forge it.

```
GET  /healthz
POST /games                          {title, rules_js, view_js} -> {game_id, version, checks}
GET  /games/{id}?version=
POST /games/{id}/versions            {rules_js?, view_js?, note}
POST /games/{id}/matches             {version?, seats: [{kind: human|cpu, user_id?, level?, name?}], options?}
POST /matches/{id}/join              {seat, name?}
GET  /matches/{id}
POST /matches/{id}/moves             {move, args, expect_seq?} -> {ok, seq}
POST /matches/{id}/resign
GET  /matches/{id}/log               args stay hidden until the match is over
GET  /matches/{id}/events            SSE: seats, view per seq, over once
```

Every move runs one pipeline, under the match's own queue, in this order;
each refusal is one sentence that names what to do next:

1. the caller holds a seat (`403`, names `/join`)
2. `expect_seq` is current (`409` with the live `seq`)
3. the move exists (`400`, lists the game's moves)
4. the args match the move's JSON Schema (`400`, with the instance path)
5. the caller is in `active(state)` (`403`, names whose turn it is; an
   empty `active` settles the match)
6. `run` returned state, not `invalid` (`400`, the game's own sentence)
7. the result has a `public` object and is under 256 KB (`400`)
8. commit, bump `seq`, run the bots, publish

A move that leaves only cpu seats holding the match does not wait for the
next request: the match is handed to the continuation driver, which runs
further batches of 16 until the game ends (32 batches, then it stops and
waits for a person).

## Running it

```
cargo run --release --bin gamesd -- --db /var/lib/games/games.db --addr 127.0.0.1:9077
```

`--db` / `GAMES_DB`, `--addr` / `GAMES_ADDR`. The address may ask for port
`0`; the bound address is printed as `listening on <addr>` and that is
what the tests read. SIGTERM and SIGINT both shut it down cleanly.

In compose it is a service on an internal network with no published
ports — see `compose.snippet.yml`. The image builds from this directory:
`docker build -t librechat-games:local services/games`.

## Tests

```
cargo test            # unit + engine + HTTP, all against the real binary
```

| file | what it proves |
|---|---|
| `tests/engine_sandbox.rs` | the three caps, no host bindings, no carry-over between calls, a seeded run replays, `invalid` is verbatim, a crash names its line. |
| `tests/curated_libs.rs` | the bundle reaches a rules file: `lib.Chess`, `lib.chessAI`, `lib.grid`, and what a game pays for it. |
| `tests/api_enforcement.rs` | every refusal above, once, with its sentence and status; a refused move never changes the match. |
| `tests/tic_tac_toe_e2e.rs` | two clients to a win, a human against the bundled bot, a draw, and the stream's frame sequence to `over`. |
| `tests/sea_battle_e2e.rs` | ten placements and fourteen shots to the end against the shipped template, the game's placement and shooting sentences, and the wire leak test: Sam's raw frames, minus Sam's own `secret`, never name a cell of Alex's fleet that is not yet sunk. |
| `tests/checkers_e2e.rs` | a whole checkers game ply by ply over HTTP: the forced-capture and jump-chain refusals at the plies where they arise, the promotion, the win sentence, the log, and two searching cpu seats playing themselves to the end. |
| `tests/templates_self_test.rs` | every template: shape, setup, one move, and every move's args schema against the same validators the service compiles. |
| `tests/template_views.rs` | every `view.js` in the sandbox: loads, draws the opening and a real delta, survives every tap and button, and never asks for a move the rules do not declare. |
| `tests/grid_push_solves.rs` | all five Sokoban levels solved through the rules, the pushes that are not allowed, and undo, restart and next. |
| `tests/chess_bot_latency.rs` | the level table above, measured, and the cap that follows from it. |
| `tests/chess_bot_vs_bot_e2e.rs` | two cpu seats to checkmate over HTTP, with every logged move replayed through the rules to the position the match ended on. |
| `tests/restart_resume.rs` | a killed process comes back on the same file at the same `seq`, and the match is still playable. |

## Where this differs from the plan

- Rust, not Node, on the operator's instruction of 2026-12-22.
- Seat kinds are `human` and `cpu`. `agent` seats arrive with the
  persona work (WP8); until then an agent plays through a human seat.
- A seat's `online` flag means "claimed", not "a browser is open": live
  presence is not tracked yet.
- `lib` is the curated bundle in `libs/`, committed as built: the sandbox
  is still closed - a game imports nothing, and one file is the whole
  surface.
- The plan's `game_create({template})` is not built yet. The templates
  exist as files and every one of them is played by a test; the tool that
  hands them out arrives with the MCP work.
