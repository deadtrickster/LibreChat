//! The curated libraries: what `lib` holds inside the sandbox, what it
//! costs to load, and the two chess halves working together.

use std::time::{Duration, Instant};

use games::engine::{Call, Engine, SLOW_DEADLINE};
use serde_json::{json, Value};

fn setup(rules: &str, options: Value) -> Value {
    Engine::new()
        .call(
            rules,
            1234,
            SLOW_DEADLINE,
            Call::Setup {
                players: &["p0".to_owned(), "p1".to_owned()],
                options: &options,
            },
        )
        .expect("the rules file runs")
}

/// A rules file reports what it found in `lib` through its own state.
fn lib_probe(extra: &str) -> String {
    format!(
        r#"
const game = {{
  name: 'Lib probe',
  players: {{ min: 2, max: 2 }},
  setup: function () {{
    var found = {{
      chess: typeof lib.Chess,
      ai: typeof lib.chessAI,
      aiMove: typeof lib.chessAI.ai,
      grid: typeof lib.grid,
      versions: lib.versions,
      keys: Object.keys(lib).sort()
    }};
    {extra}
    return {{ public: {{ found: found }} }};
  }},
  active: function () {{ return []; }},
  moves: {{ noop: {{ args: {{}}, run: function (s) {{ return s; }} }} }}
}};
"#
    )
}

#[test]
fn lib_holds_the_chess_bundle_and_the_grid_helpers() {
    let state = setup(&lib_probe(""), json!({}));
    let found = &state["public"]["found"];
    assert_eq!(
        found["chess"], "function",
        "lib.Chess is the chess.js class"
    );
    assert_eq!(found["ai"], "object", "lib.chessAI is the AI namespace");
    assert_eq!(found["aiMove"], "function", "lib.chessAI.ai is callable");
    assert_eq!(found["grid"], "object", "lib.grid is the helper set");
    assert_eq!(
        found["keys"],
        json!(["Chess", "chessAI", "grid", "versions"]),
        "lib names nothing else"
    );
}

/// The bundle reports the versions it was built from, which is what
/// libs/SOURCES pins. A stale committed bundle reads as a wrong version.
#[test]
fn the_bundle_reports_what_it_was_built_from() {
    let state = setup(&lib_probe(""), json!({}));
    assert_eq!(
        state["public"]["found"]["versions"],
        json!({ "chess.js": "1.4.0", "js-chess-engine": "2.4.6" })
    );
}

#[test]
fn chess_rules_run_on_chess_js() {
    let rules = r#"
const game = {
  name: 'Chess through lib',
  players: { min: 2, max: 2 },
  setup: function () {
    var c = new lib.Chess();
    return { public: { fen: c.fen(), moves: c.moves().length, turn: c.turn() } };
  },
  active: function () { return []; },
  moves: {
    e4: {
      args: {},
      run: function (state) {
        var c = new lib.Chess(state.public.fen);
        c.move('e4');
        state.public.fen = c.fen();
        state.public.turn = c.turn();
        state.public.san = c.history()[0];
        return state;
      }
    }
  }
};
"#;
    let state = setup(rules, json!({}));
    assert_eq!(state["public"]["turn"], "w");
    assert_eq!(state["public"]["moves"], 20, "the opening has 20 moves");

    let after = Engine::new()
        .call(
            rules,
            7,
            SLOW_DEADLINE,
            Call::Run {
                state: &state,
                player: "p0",
                move_name: "e4",
                args: &json!({}),
                at: 0,
            },
        )
        .expect("the move runs");
    assert_eq!(after["public"]["san"], "e4");
    assert_eq!(after["public"]["turn"], "b");
}

#[test]
fn the_ai_answers_with_a_legal_move() {
    let rules = r#"
const game = {
  name: 'AI through lib',
  players: { min: 2, max: 2 },
  setup: function () { return { public: { fen: new lib.Chess().fen() } }; },
  active: function (state) {
    return [new lib.Chess(state.public.fen).turn() === 'w' ? 'p0' : 'p1'];
  },
  moves: { noop: { args: {}, run: function (s) { return s; } } },
  bot: function (state, player, random, level) {
    var out = lib.chessAI.ai(state.public.fen, { level: level, play: false, ttSizeMB: 0.25 });
    var from = Object.keys(out.move)[0];
    return { move: 'noop', args: {}, hint: { from: from, to: out.move[from] } };
  }
};
"#;
    let state = setup(rules, json!({}));
    let answer = Engine::new()
        .call(
            rules,
            99,
            SLOW_DEADLINE,
            Call::Bot {
                state: &state,
                player: "p0",
                level: 2,
            },
        )
        .expect("the bot answers");
    let from = answer["hint"]["from"].as_str().unwrap().to_lowercase();
    let to = answer["hint"]["to"].as_str().unwrap().to_lowercase();
    let c = js_chess_legal(state["public"]["fen"].as_str().unwrap(), &from, &to);
    assert!(c, "the AI's {from}{to} is not legal in chess.js");
}

/// Ask the sandbox to play `from`-`to` in chess.js and report whether it
/// accepts it, so the AI is checked against the rules library and not
/// against this test's own idea of chess.
fn js_chess_legal(fen: &str, from: &str, to: &str) -> bool {
    let rules = format!(
        r#"
const game = {{
  name: 'Legality',
  players: {{ min: 2, max: 2 }},
  setup: function () {{
    var c = new lib.Chess({fen:?});
    var legal = c.moves({{ square: {from:?}, verbose: true }}).some(function (m) {{
      return m.to === {to:?};
    }});
    return {{ public: {{ legal: legal }} }};
  }},
  active: function () {{ return []; }},
  moves: {{ noop: {{ args: {{}}, run: function (s) {{ return s; }} }} }}
}};
"#
    );
    let state = setup(&rules, json!({}));
    state["public"]["legal"].as_bool().unwrap_or(false)
}

/// The cost a game pays for the bundle is the parse, once per call: the
/// engine only loads it for a rules file that names `lib`.
#[test]
fn loading_the_bundle_costs_milliseconds_not_seconds() {
    let plain = r#"
const game = {
  name: 'Plain',
  players: { min: 2, max: 2 },
  setup: function () { return { public: { n: 1 } }; },
  active: function () { return []; },
  moves: { noop: { args: {}, run: function (s) { return s; } } }
};
"#;
    let with_lib = lib_probe("");

    let cold = time_call(&with_lib);
    let without = time_call(plain);
    eprintln!(
        "bundle cost on a cold call: {} ms (rules alone {} ms)",
        ms(cold),
        ms(without)
    );
    assert!(
        cold - without < Duration::from_millis(60),
        "the bundle costs {} ms to load; a 200 ms move budget cannot carry that",
        ms(cold - without)
    );
}

fn ms(d: Duration) -> u128 {
    d.as_millis()
}

fn time_call(rules: &str) -> Duration {
    let engine = Engine::new();
    let started = Instant::now();
    engine
        .call(
            rules,
            5,
            Duration::from_secs(5),
            Call::Setup {
                players: &["p0".to_owned()],
                options: &json!({}),
            },
        )
        .expect("setup runs");
    started.elapsed()
}
