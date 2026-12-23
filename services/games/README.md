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
| `engine.rs` | QuickJS (rquickjs) sandbox. One fresh runtime per call on a 4 MB thread: 32 MB heap, 512 KB stack, 200 ms for `run`/`active`, 2 s for `meta`/`setup`/`bot`. No console, loader or host bindings; `Math.random` is replaced by a mulberry32 seeded per call. `invalid(msg)` is the game's own refusal, not a crash. |
| `rng.rs` | `derive(match_seed, seq, tag)`. Setup uses `seq = -1`, a committed move uses its own `seq`, a bot adds `bot:<player>`. The move log plus the match seed replays every draw. |
| `store.rs` | rusqlite (bundled), WAL, one mutex'd connection. A move commit is one transaction: `seq` bump + snapshot + log row, guarded by `WHERE seq = next-1`, so a stale commit is refused rather than applied twice. |
| `views.rs` | The only serializer a client ever sees: `public` plus the reader's own `secret`. `hidden` never leaves the process; a spectator gets `public` alone. |
| `stream.rs` | Per-match `broadcast<u64>`. It carries sequence numbers, never state — each SSE connection recomputes its own seat's view, so no broadcast can hand one seat another's secret. |
| `http.rs` | axum router, identity, the enforcement order, SSE frames, the meta/schema cache keyed by (game, version). |
| `bots.rs` | The cpu seats. Each bot answer goes through the same gates as a human move; a broken bot logs and passes, it never fails the move that woke it. Cap 16 bot moves per trigger. |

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
| `tests/api_enforcement.rs` | every refusal above, once, with its sentence and status; a refused move never changes the match. |
| `tests/tic_tac_toe_e2e.rs` | two clients to a win, a human against the bundled bot, a draw, and the stream's frame sequence to `over`. |
| `tests/sea_battle_e2e.rs` | ten placements and fourteen shots to the end, the game's placement and shooting sentences, and the wire leak test: Sam's raw frames, minus Sam's own `secret`, never name a cell of Alex's fleet that is not yet sunk. |
| `tests/restart_resume.rs` | a killed process comes back on the same file at the same `seq`, and the match is still playable. |

## Where this differs from the plan

- Rust, not Node, on the operator's instruction of 2026-12-22.
- Seat kinds are `human` and `cpu`. `agent` seats arrive with the
  persona work (WP8); until then an agent plays through a human seat.
- A seat's `online` flag means "claimed", not "a browser is open": live
  presence is not tracked yet.
- `lib` is an empty object. The curated bundles (chess, grid helpers) are
  WP2; nothing is importable from inside the sandbox on purpose.
