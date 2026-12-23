# templates — the five games a lobby hands out

One directory per template: `rules.js`, which the sandbox runs, and
`view.js`, which the browser frame runs. The directory name is the slug
`game_create` takes, so a match is built from these files and both halves
are tested here rather than only in a browser.

| slug | name | seats | what it is |
|---|---|---|---|
| `grid-turns` | Checkers | 2 | English draughts on 8x8: forced captures, jump chains, kings |
| `hidden-grid` | Sea battle | 2 | two fleets, each visible only to its own seat; board size and fleet are lobby options |
| `chess` | Chess | 2 | chess.js for the rules, js-chess-engine for the bot; opens on any FEN |
| `grid-push` | Grid push | 1 | Sokoban: five levels, undo, restart, next, and a seam for the 3D view |
| `realtime-maze` | Maze chase | 1-4 | the maze, the seats and the collisions of a realtime game; the tick itself is WP9 |

## rules.js

The contract is the engine's (`../README.md`). Three things are specific
to writing a template.

**Anything read while `const game` is built must be declared above it.**
The file is evaluated as written. A `var` below `game` is hoisted but
still `undefined` when the `args` schemas inside it are assembled, and
`JSON.stringify` drops undefined, so the service is handed a schema with
empty `properties` and `additionalProperties: false` and refuses every
move before the rules are asked - while every test that calls the rules
directly stays green.
`tests/templates_self_test.rs::every_move_schema_accepts_what_the_rules_accept`
compiles each template the way the service does and feeds every move the
args the rules accept, so it cannot come back.

**The sandbox has no loader and no network.** A rules file imports
nothing and reaches no socket. What it is handed is `lib`: `lib.Chess`,
`lib.chessAI`, `lib.grid`, `lib.versions` (`../libs/README.md`). Standard
JS stays standard - `Function` is reachable - and the caps that matter
(heap, stack, deadline) hold whatever the file builds with.

**A refusal is one sentence the player reads**, and it names the next
action: `a capture is on from row 5, col 4 to row 3, col 6: jumps are
forced in this game (option force_capture)`. The tests assert these
sentences, so rewording one is a change someone has to mean.

## view.js

Written against the gamekit contract: `game.view`, `game.seats`,
`game.onChange`, `game.move`, `game.local`, `grid()`, `ui`, `sfx`,
`animate`. It imports nothing and asks for nothing else - the frame is an
iframe with no tokens in it, and the view never sees a secret it could
leak.

Two habits the tests lean on:

- **Build the board once, at the size the state actually has.**
  `grid({ cols, rows })` is called the first time there is a level to
  draw, not at load with a number copied off the default; a template whose
  levels differ in size then still taps correctly.
- **Every move name comes from the rules.** `tests/template_views.rs`
  drives every tap and every button and fails on a name the rules do not
  declare.

`grid-push/view.js` keeps its drawing behind `renderers`:
`renderers.grid2d` is what exists today, and the 3D dino view plugs in as
`renderers.scene` reading the same public state. The choice of pixels
never touches the rules, the levels or the log.

## How they are tested

| file | what it drives |
|---|---|
| `tests/templates_self_test.rs` | every template: shape, setup, one move, and every args schema against the service's own validators |
| `tests/template_views.rs` | every `view.js` inside the sandbox: loads it, runs both `onChange` paths, taps every board, presses every button |
| `tests/checkers_e2e.rs` | a whole checkers game over HTTP, both refusals at the ply where they arise, the promotion, the win, and two searching cpu seats |
| `tests/sea_battle_e2e.rs` | this template over HTTP: placements, shots, and the leak test on the wire |
| `tests/grid_push_solves.rs` | all five levels solved through the rules, plus the pushes that are not allowed |
| `tests/chess_bot_latency.rs` | the bot's level cap, measured (table in `../README.md`) |
