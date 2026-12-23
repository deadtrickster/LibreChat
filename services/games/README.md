# games — the authoritative games service

One container, one SQLite file, no network of its own. It owns games,
their versions, matches, seats, the move log and the snapshots, and it is
the only place game rules run. The LibreChat api is a thin proxy in front
of it; a browser never talks to this service.

`cargo test` here is the whole gate for the crate. It is its own Cargo
workspace (`[workspace]` in `Cargo.toml`) so the JS build never touches
it. The binary is `gamesd`.

## Two doors, one set of checks

| door | who uses it | what it can do |
|---|---|---|
| REST (`/games`, `/matches`) | the LibreChat api, and a phone through it | the whole surface, including SSE |
| MCP (`POST /mcp`) | a model in a chat, and the App frame beside its reply | author, test, and open a match to play |

Both run the same pipeline, in the same order, with the same sentences:
the MCP tools call the functions behind the endpoints
(`validate_for_create`, `try_start`, `move_under_queue`, `match_summary`)
rather than a second copy of the rules. A refusal cannot mean one thing
to a phone and another to a model.

## MCP

The surface is a streamable-HTTP MCP server: one endpoint, JSON-RPC 2.0,
one request or an array of them per `POST`, `202` for a notification.
`GET /mcp` answers `405` with one sentence - the fork's client treats a
missing SSE stream as "this server replies in JSON", which is what
happens.

The protocol layer is hand-written (`src/mcp.rs`) rather than pulled in
as `rmcp`: the current release drags 58 crates (cap-std, oauth2,
jsonwebtoken, jiff, hyper) into a service whose whole dependency list is
eight, and the protocol surface actually needed is `initialize`, `ping`,
`tools/list`, `tools/call`, `resources/list`, `resources/read` and the
two `list` calls that answer empty. Every method a client may send is
answered, including the ones that answer "that method does not exist
here, here is what does", because a wrong method name is a model asking
a question and the answer is what makes the next call right.

### Identity

The MCP surface is **closed until a token file is configured**
(`--mcp-token-file`, or `GAMES_MCP_TOKEN_FILE` pointing at one). An
empty or missing file is a startup failure rather than a silent default,
and with no file at all `POST /mcp` answers `404` with the name of the
setting that opens it.

A request then carries:

| header | what it is |
|---|---|
| `Authorization` | the service token, with or without the `Bearer ` prefix; compared in constant time, never logged, never repeated in an error |
| `X-User-Id` | who the game belongs to. The LibreChat api fills it from the session; a tool call without it is refused with the macro that fills it |

The token is not a user. It says "this is the LibreChat api";
`X-User-Id` says whose game this is, and every ownership check downstream
runs on that.

### Tools

| tool | who may call it | what it does |
|---|---|---|
| `game_create` | the model | start from a template, or write `rules_js`; returns the id, the version and the `:::game{id version}` marker for the chat |
| `game_update` | the model | a new version of your own game; rules, view or both |
| `game_test` | the model | setup plus a list of moves, in a scratch state, never a match; every seat's view after every step, stopping at the first refusal and keeping the steps that ran |
| `game_get` | the model | your game, its rules and view, its versions and the moves its rules declare |
| `game_play` | the model | open a match as the user and start it; the first seat is always the caller's |
| `game_move` | the App frame only | one tap: a move with the `seq` the frame drew |
| `game_state` | the App frame only | this seat's own view, for a frame that opened after the call |

`game_move` and `game_state` carry `_meta.ui.visibility: ["app"]`, so the
host never offers them to the model: a model that can move a piece has no
business moving it while a person is deciding.

`tools/list` for `game_create` answers, abbreviated:

```json
{
  "name": "game_create",
  "title": "Create a game",
  "description": "Create a game and return its id and version. Start from a template: ... \n\n<the rules.js reference>",
  "inputSchema": {
    "type": "object",
    "properties": {
      "title": {"type": "string", "description": "the game's short name, shown to the player"},
      "template": {"type": "string", "enum": ["grid-turns", "hidden-grid", "chess", "grid-push", "realtime-maze"]},
      "rules_js": {"type": "string", "description": "the whole rules file; required when template is not given"},
      "view_js": {"type": "string", "description": "the gamekit view for a browser frame"}
    },
    "required": ["title"],
    "additionalProperties": false
  }
}
```

There is no `_meta` on this one: a tool that opens no view and hides nothing
says nothing there.

and `tools/call` with `{"name": "game_create", "arguments": {"title": "Sea battle", "template": "hidden-grid"}}`
answers:

```json
{
  "content": [{"type": "text", "text": "created Sea battle version 1 as game_id 0f0d... from template hidden-grid: 2 to 2 seats, moves fire, place. Check it with game_test before you play it, then game_play puts the board on screen. :::game{0f0d... 1}"}],
  "structuredContent": {
    "game_id": "0f0d...", "version": 1, "title": "Sea battle",
    "template": "hidden-grid", "view_kind": "hidden-grid",
    "checks": ["parses", "meta ok", "move schemas compile", "setup returns a state with public"],
    "game_name": "Sea battle", "players": {"min": 2, "max": 2},
    "moves": ["fire", "place"],
    "options_schema": {"type": "object", "properties": {"size": {"type": "integer", "minimum": 6, "maximum": 12}, "ships": {"type": "array", "items": {"type": "integer"}}}},
    "has_bot": true,
    "marker": ":::game{0f0d... 1}"
  },
  "isError": false
}
```

A variant is a lobby, not a rewrite. A template's board size, fleet and
speed are match options: `game_create` and `game_get` answer with the
`options_schema`, and `game_play` takes them - so "a 10x10 sea battle" is
`{"game_id": "...", "options": {"size": 10}}`, and the same game still
opens at its own default for the next person. The instructions the server
sends at `initialize` say this, because a model that does not know it
rewrites the rules file to change a board.

A tool's own answer is a result, not a protocol error, including when it
refuses: `isError: true`, the sentence in `content[0].text`, and the
rest of the body in `structuredContent` - which is how a stale move's
`seq` reaches the frame that sent it. Protocol errors are reserved for
protocol faults: `-32700`, `-32600`, `-32601`, `-32602`, `-32002`, each
one sentence.

### The App view

The host binds a view to a **tool declaration** (`_meta.ui.resourceUri`
on the tool from `tools/list`), caches it, and reads that resource once.
It cannot be told, per result, "draw this one differently".

So there is one document, `ui://games/board`, served by `resources/read`
as `text/html;profile=mcp-app`, and it picks its renderer from the
`view_kind` the tool result carries. `view_kind` is a column on the
version row: a game built from a template gets the template's renderer, a
game written from scratch gets `plain`, and a match carries the kind of
the version it started on. The per-template renderers stay separate files
under `app/`:

| `view_kind` | file | what it draws |
|---|---|---|
| `hidden-grid` | `app/view-hidden-grid.js` | sea battle: your own fleet on one board, your shots on the other |
| `grid-turns` | `app/view-grid-turns.js` | checkers, including the forced-capture chain |
| `chess` | `app/view-chess.js` | the board from the FEN, tap-tap moves, a promotion choice |
| `grid-push` | `app/view-grid-push.js` | Sokoban in 3D: a dinosaur pushes eggs into nests; flat when the frame has no WebGL |
| `realtime-maze` | `app/view-maze-and-plain.js` | the maze, a neighbour tap, an arrow pad |
| `plain` | `app/view-maze-and-plain.js` | the fallback for a game written from scratch: the seat's own state, and a refresh |

The `grid-push` board is three.js, inlined into the document as the
subset `app/vendor/build.sh` bundles from the pinned tarball in
`app/vendor/SOURCES` (the frame has no origin to load a script from).
It keeps its scene and WebGL context across redraws and animates only
what moved. Orbit and chase cameras; arrows, a swipe or the keyboard
walk the dino relative to where the camera looks. An empty nest pulses
amber, a covered one turns its tile green with twinkles over the egg.
Two tiers: a phone (coarse pointer, short screen) gets pixel ratio
capped at 2, no shadows, fewer segments and 30 fps; anything else gets
shadows, full pixel ratio and 60 fps. A tap still asks the host to run
the move, and the board changes when the answer arrives.

What the document guarantees, and what `tests/mcp_app_view.rs` pins:

- the handshake the bridge waits for (`ui/initialize`, then `initialized`
  and `size-changed`), and the theme the host names in `hostContext`:
  `context.theme === 'dark'` sets `color-scheme`, so the frame is dark in
  a dark chat;
- moves go out as `tools/call` with the **raw** tool name
  (`game_move`, `game_state`) - that is what the host validates against
  the server's own tool list, and why no tool here is named `games_*`;
- no network of any kind: the frame is served with `connect-src 'none'`,
  so a `fetch` would only fail in staging, and the seat's state arrives
  in the tool result anyway;
- every button is a move the rules declare. The test reads the moves out
  of `game_create` for each template and fails a renderer that offers a
  move the rules never declared - a dead control on someone's screen.

### librechat.yaml

```yaml
mcpServers:
  games:
    type: streamable-http
    url: http://games:9077/mcp
    timeout: 15000
    initTimeout: 8000
    # The service is closed until this token exists; the same value goes
    # into the container as the file GAMES_MCP_TOKEN_FILE points at.
    headers:
      Authorization: 'Bearer ${GAMES_MCP_TOKEN}'
      X-User-Id: '{{LIBRECHAT_USER_ID}}'
    # The tool list is long and the instructions matter: keep the whole
    # list rather than a server-side pick.
    serverFilter: []

mcpSettings:
  apps: true

# The sandbox document the frames load. Without it the tool card renders
# and the board does not.
mcpAppSandbox:
  url: 'http://librechat:3080/mcp-app-sandbox/index.html'
```

`{{LIBRECHAT_USER_ID}}` is the macro that makes an authored game belong
to the person who asked for it. Without it every game in the deployment
belongs to one user id and the ownership checks refuse their own work.

## Modules

| file | what it guarantees |
|---|---|
| `engine.rs` | QuickJS (rquickjs) sandbox. One fresh runtime per call on a 4 MB thread: 32 MB heap, 512 KB stack, 200 ms for `run`/`active`, 2 s for `meta`/`setup`/`bot`. No console, no loader, no host bindings; `Math.random` is replaced by a mulberry32 seeded per call. `invalid(msg)` is the game's own refusal, not a crash. A rules file that names `lib` gets the curated bundle evaluated in front of it. |
| `rng.rs` | `derive(match_seed, seq, tag)`. Setup uses `seq = -1`, a committed move uses its own `seq`, a bot adds `bot:<player>`. The move log plus the match seed replays every draw. |
| `store.rs` | rusqlite (bundled), WAL, one mutex'd connection. A move commit is one transaction: `seq` bump + snapshot + log row, guarded by `WHERE seq = next-1`, so a stale commit is refused rather than applied twice. |
| `views.rs` | The only serializer a client ever sees: `public` plus the reader's own `secret`. `hidden` never leaves the process; a spectator gets `public` alone. |
| `stream.rs` | Per-match `broadcast<u64>`. It carries sequence numbers, never state - each SSE connection recomputes its own seat's view, so no broadcast can hand one seat another's secret. |
| `http.rs` | axum router, identity, the enforcement order, SSE frames, the meta/schema cache keyed by (game, version). |
| `bots.rs` | The cpu seats. Each bot answer goes through the same gates as a human move; a broken bot logs and passes, it never fails the move that woke it. 16 bot moves per trigger (`MAX_BOT_MOVES_PER_TRIGGER`), and a match whose remaining seats are all cpu keeps going in batches of its own until it ends. |
| `templates.rs` | The five shipped templates, embedded: slug, name, blurb, `rules_js`, `view_js`, and the `view_kind` their renderer answers to. This is what `game_create {template}` hands out. |
| `mcp.rs` | The protocol layer: the token gate, JSON-RPC dispatch, the tool table with the schemas the model is held to, and the App binding. |
| `authoring.rs` | The seven tools, each one calling the same functions the endpoints call. |
| `app_view.rs` | The App document: the shell, three.js and the renderers, composed at read time. |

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
`ctx` is `{ player, args, random, at }`: `at` is the service's clock for
the move in ms, since the sandbox has no clock of its own.
A state is `{ public, secret?, hidden? }`: `public` reaches everyone,
`secret[player]` reaches that player only, `hidden` reaches nobody. State
over 256 KB serialized is refused.

A rules file may read `lib`: the curated bundle of `libs/`, with
`lib.Chess`, `lib.chessAI`, `lib.grid` and `lib.versions`. Nothing else is
importable, and a file that never names `lib` does not pay for parsing
it. See `libs/README.md`.

Five games ship in `templates/` and are what a lobby hands out: see
`templates/README.md` for their slugs, the habits that bite a template's
author, and which test drives which half. `game_create {template}` hands
the same five to a model, and `game_create` with no template is the way
to write a sixth.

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
POST /mcp                            JSON-RPC: initialize, ping, tools/*, resources/*
```

Every move runs one pipeline, under the match's own queue, in this order;
each refusal is one sentence that names what to do next:

1. the caller holds a seat (`403`, names `/join` and `game_play`)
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

`--db` / `GAMES_DB`, `--addr` / `GAMES_ADDR`,
`--mcp-token-file` / `GAMES_MCP_TOKEN_FILE`. The address may ask for port
`0`; the bound address is printed as `listening on <addr>` and that is
what the tests read. The token file's contents are never printed. SIGTERM
and SIGINT both shut it down cleanly.

In compose it is a service on an internal network with no published
ports - see `compose.snippet.yml`. The image builds from this directory:
`docker build -t librechat-games:local services/games`.

## Tests

```
cargo test            # unit + engine + HTTP + MCP, all against the real binary
app/check/run-sokoban-3d.sh <shots dir>   # the 3D board in headless Chromium
```

The same document played by a person is `e2e/specs/staging/43-games-app.spec.ts`: a real
LibreChat staging stack whose compose file carries this service, the seeded `Game maker`
agent asked for a game, and the match played inside the App frame, where every tap is a
`tools/call` the user approves and this service answers. `e2e/staging/up.sh` brings that
stack up; `GAMES_BUILD=1` rebuilds this image with it.

The browser check reads the board document from a real `gamesd`, frames
it the way the fork does (`allow-scripts allow-forms`, no same-origin)
behind a fake host whose server is the template's own `rules.js`, and at
a phone and a tablet size, light and dark: bumps a rock, pushes an egg
into its nest, undoes it, swipes it back in, switches to the chase
camera, and writes screenshots. It needs docker and a built `gamesd`.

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
| `tests/grid_push_solves.rs` | all five Sokoban levels solved through the rules, the pushes that are not allowed, undo, restart and next, and the solve time taken from the service clock. |
| `tests/chess_bot_latency.rs` | the level table above, measured, and the cap that follows from it. |
| `tests/chess_bot_vs_bot_e2e.rs` | two cpu seats to checkmate over HTTP, with every logged move replayed through the rules to the position the match ended on. |
| `tests/restart_resume.rs` | a killed process comes back on the same file at the same `seq`, and the match is still playable. |
| `tests/mcp_round_trip.rs` | `initialize`, `tools/list` with its App binding, then a model's whole session over one socket: create from a template, play-test it, open a match, read the board document, move from it, read the state. Also a notification's `202`, a batch, and `GET /mcp` answering `405`. |
| `tests/mcp_errors.rs` | every way this door says no, each one one actionable sentence: closed surface, missing and wrong token, missing user, unparsable body, unknown method, unknown tool, arguments that do not match the schema the model was handed, a template that does not exist, rules that do not compile, someone else's game, a play-test that stops mid-way with the steps that ran kept, a stranger in a match, a stale `expect_seq`, a move after the match is over. |
| `tests/mcp_app_view.rs` | the App document over the wire: one resource, a renderer for every template and the `plain` fallback, the bridge's handshake and theme, the raw tool names, `expect_seq`, no network call, no renderer offering a move its template's rules do not declare, three.js inlined for the 3D board, and a level solved through `game_move` recording moves and time. |
| `tests/mcp_model_transcript.rs` | the acceptance transcript: a real model, given only these tools, builds a 10x10 five-ship sea battle variant and opens a match in at most three calls. Model-backed: it skips with a printed reason when `GAMES_MODEL_BASE_URL` and `GAMES_MODEL` are not set, and a skip is not a pass. |

## Where this differs from the plan

- Rust, not Node, on the operator's instruction of 2026-12-22.
- Seat kinds are `human` and `cpu`. `agent` seats arrive with the
  persona work (WP8); until then an agent plays through a human seat.
- A seat's `online` flag means "claimed", not "a browser is open": live
  presence is not tracked yet.
- `lib` is the curated bundle in `libs/`, committed as built: the sandbox
  is still closed - a game imports nothing, and one file is the whole
  surface.
- The MCP layer is hand-written JSON-RPC rather than `rmcp`, for the
  dependency weight and because every answer here has to be one
  sentence. The protocol surface it implements is the one the fork's
  client exercises.
- One App resource for every board (`ui://games/board`), where the plan
  pictures one view per game. The host binds a view to a tool
  declaration and caches it, so a per-game URI is not something the
  protocol offers; the renderer is chosen from the `view_kind` in the
  result instead, which keeps the per-template views as separate files.
- The 3D board replaced the 2D `grid-push` renderer under the same
  `view_kind` rather than adding one, so games already made from the
  template get it too.

