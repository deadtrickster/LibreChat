//! The views are JS too, so they get run.
//!
//! A view file is written against the gamekit contract: `game`, `grid()`,
//! `ui`, `sfx`, `animate`. This test hands it a harness that speaks exactly
//! that - the opening state of the real template, one board per `grid()`
//! call, a `game.move` that records - and then drives it: the change
//! listeners, every tap on every board, every button. A view that does not
//! parse, that asks for a contract member that does not exist, or that
//! crashes in a handler fails here instead of inside a card.
//!
//! The view text is spliced into `load_view`, so a bare `game` in it
//! resolves to the rules object below, which carries the contract members
//! next to the ones the engine asks for.

use std::time::Duration;

use games::engine::{Call, Engine, SLOW_DEADLINE};
use games::rng::derive;
use serde_json::{json, Value};

mod templates_self_test;
use templates_self_test::{all, bot, run, setup};

/// Taps a view has to survive: a corner, a middle cell, and cells a smaller
/// board may not even have (those are skipped).
const TAPS: [[i64; 2]; 4] = [[0, 0], [1, 1], [4, 1], [7, 7]];

#[test]
fn every_view_loads_draws_and_answers_input() {
    for t in all() {
        let opening = setup(t.rules, t.seats, &json!({}));
        let after = next_state(t.slug, t.rules, &opening);
        let report = drive(t.slug, &opening, &after);

        assert_eq!(report["loads"], 1, "{}: the view file evaluated", t.slug);
        assert!(
            report["listeners"].as_i64().unwrap() >= 1,
            "{}: the view subscribed to changes",
            t.slug
        );
        assert!(
            report["boards"].as_i64().unwrap() >= 1,
            "{}: the view built at least one board",
            t.slug
        );
        assert!(
            report["drawn"].as_i64().unwrap() >= 2,
            "{}: the view drew the opening state and the one after it",
            t.slug
        );
        let status = report["status"].as_array().unwrap();
        assert!(
            status.len() >= 2,
            "{}: the view said what is happening: {status:?}",
            t.slug
        );
        assert_eq!(
            report["errors"],
            json!([]),
            "{}: nothing threw while the view was driven",
            t.slug
        );
        let moves = report["moves"].as_array().unwrap();
        assert!(
            !moves.is_empty(),
            "{}: driving the input asked the service for at least one move",
            t.slug
        );
        let known = meta_move_names(t.rules);
        for m in moves {
            let name = m["move"].as_str().unwrap_or("");
            assert!(
                known.contains(&name.to_owned()),
                "{}: the view asked for move \"{name}\", which the rules do not declare: {known:?}",
                t.slug
            );
        }
        println!(
            "{:<14} boards {} taps {} buttons {} moves {} toasts {} sounds {}",
            t.slug,
            report["boards"],
            report["taps"],
            report["buttons"],
            moves.len(),
            report["toasts"].as_array().map_or(0, |b| b.len()),
            report["sfx"].as_array().map_or(0, |b| b.len()),
        );
    }
}

/// The view's moves have to be moves the rules actually declare.
fn meta_move_names(rules: &str) -> Vec<String> {
    let m = Engine::new()
        .call(rules, derive(1, -1, "meta"), SLOW_DEADLINE, Call::Meta)
        .expect("meta");
    m["moves"]
        .as_object()
        .unwrap()
        .keys()
        .cloned()
        .collect()
}

/// One state further on, so the change handlers see a real delta.
fn next_state(slug: &str, rules: &'static str, opening: &Value) -> Value {
    match slug {
        "grid-turns" => run(
            rules,
            1,
            opening,
            "p0",
            "move",
            &json!({ "from": [5, 0], "to": [4, 1] }),
        ),
        "grid-push" => run(rules, 1, opening, "p0", "step", &json!({ "dir": "up" })),
        "realtime-maze" => run(rules, 1, opening, "p0", "move", &json!({ "dir": "down" })),
        _ => {
            let (mv, args) = bot(rules, 1, opening, "p0", 2).expect("the template ships a bot");
            run(rules, 1, opening, "p0", &mv, &args)
        }
    }
}

/// The views are baked in, so a missing file is a compile error.
fn view_source(slug: &str) -> &'static str {
    match slug {
        "grid-turns" => include_str!("../templates/grid-turns/view.js"),
        "hidden-grid" => include_str!("../templates/hidden-grid/view.js"),
        "chess" => include_str!("../templates/chess/view.js"),
        "grid-push" => include_str!("../templates/grid-push/view.js"),
        "realtime-maze" => include_str!("../templates/realtime-maze/view.js"),
        other => panic!("no view baked in for {other}"),
    }
}

/// The kit the view is written against, and the drive that pokes it.
const KIT: &str = r#"
function resolved(value) {
  return { then: function (f) { if (f) f(value); return this; } };
}

function cell(at, who) {
  if (!(at instanceof Array) || typeof at[0] !== 'number' || typeof at[1] !== 'number') {
    throw new Error(who + ' needs [row, col], got ' + JSON.stringify(at));
  }
}

function Board(opts) {
  this.cols = opts.cols;
  this.rows = opts.rows;
  this.taps = [];
  this.drags = [];
}
Board.prototype.clear = function () {};
Board.prototype.piece = function (at, look) {
  cell(at, 'board.piece');
  if (look === undefined || look === null) throw new Error('board.piece needs something to draw');
};
Board.prototype.mark = function (at, kind) {
  cell(at, 'board.mark');
  if (!kind) throw new Error('board.mark needs a kind');
};
Board.prototype.highlight = function (cells) {
  if (!(cells instanceof Array)) throw new Error('board.highlight needs a list of cells');
  for (var i = 0; i < cells.length; i++) cell(cells[i], 'board.highlight');
};
Board.prototype.slide = function (from, to, look) {
  cell(from, 'board.slide');
  cell(to, 'board.slide');
  if (!look) throw new Error('board.slide needs something to draw');
  return resolved(undefined);
};
Board.prototype.onTap = function (cb) { this.taps.push(cb); };
Board.prototype.onDrag = function (cb) { this.drags.push(cb); };

var report = {
  loads: 0, listeners: 0, boards: 0, drawn: 0, taps: 0, buttons: 0,
  status: [], toasts: [], sfx: [], moves: [], errors: []
};
var listeners = [];
var boards = [];
var buttons = [];

function grid(opts) {
  if (!opts || !opts.cols || !opts.rows) throw new Error('grid() needs cols and rows');
  var b = new Board(opts);
  boards.push(b);
  report.boards++;
  return b;
}

var ui = {
  status: function (text) {
    if (typeof text !== 'string') throw new Error('ui.status needs one line of text');
    report.status.push(text);
  },
  button: function (label, onTap) {
    if (typeof label !== 'string' || typeof onTap !== 'function') {
      throw new Error('ui.button needs a label and a handler');
    }
    buttons.push({ label: label, cb: onTap });
    return function () {};
  },
  choose: function (prompt, options) {
    if (typeof prompt !== 'string' || !(options instanceof Array)) {
      throw new Error('ui.choose needs a prompt and a list');
    }
    return resolved(0);
  },
  toast: function (text) {
    if (typeof text !== 'string') throw new Error('ui.toast needs one line of text');
    report.toasts.push(text);
  }
};

function sfx(name) {
  var known = ['move', 'capture', 'hit', 'miss', 'win', 'lose', 'error'];
  if (known.indexOf(name) < 0) throw new Error('sfx("' + name + '") is not a known sound');
  report.sfx.push(name);
}

function animate(onFrame) {
  if (typeof onFrame !== 'function') throw new Error('animate needs a frame function');
  return function () {};
}

function view_for(state, who) {
  return {
    you: who,
    seq: 0,
    public: state.public,
    secret: state.secret ? state.secret[who] || null : null
  };
}

function guard(what, fn) {
  try {
    fn();
  } catch (e) {
    report.errors.push(what + ': ' + (e && e.message ? e.message : String(e)));
  }
}

function tap(board, k, at) {
  guard('onTap ' + JSON.stringify(at), function () { board.taps[k]([at[0], at[1]]); });
  report.taps++;
}

function listen(cb) {
  if (typeof cb !== 'function') throw new Error('game.onChange needs a function');
  listeners.push(cb);
  report.listeners++;
}

function record(name, args) {
  if (typeof name !== 'string') throw new Error('game.move needs a move name');
  report.moves.push({ move: name, args: args === undefined ? {} : args });
  return resolved({ ok: true });
}

function drive_states(opening_state, after_state) {
  var opening = view_for(opening_state, 'p0');
  var after = view_for(after_state, 'p0');
  // The opening view on its own, then the one after it with a real previous
  // state, so the delta branches run too.
  game.view = opening;
  for (var i = 0; i < listeners.length; i++) {
    guard('onChange (no previous)', function () { listeners[i](opening, null); report.drawn++; });
  }
  game.view = after;
  for (var j = 0; j < listeners.length; j++) {
    guard('onChange (with previous)', function () { listeners[j](after, opening); report.drawn++; });
  }
  for (var b = 0; b < boards.length; b++) {
    var board = boards[b];
    for (var t = 0; t < TAPS.length; t++) {
      var at = TAPS[t];
      if (at[0] >= board.rows || at[1] >= board.cols) continue;
      for (var k = 0; k < board.taps.length; k++) tap(board, k, at);
    }
  }
  report.buttons = buttons.length;
  for (var n = 0; n < buttons.length; n++) {
    guard('button "' + buttons[n].label + '"', buttons[n].cb);
  }
  return report;
}
"#;

fn drive(slug: &str, opening: &Value, after: &Value) -> Value {
    let source = format!(
        "var OPENING = {opening};\nvar AFTER = {after};\nvar TAPS = {taps};\n\
         {kit}\n\
         function load_view() {{\n{view}\n}}\n\
         \n\
         const game = {{\n\
         \x20 name: 'View harness',\n\
         \x20 players: {{ min: 1, max: 1 }},\n\
         \x20 local: true,\n\
         \x20 seats: [\n\
         \x20   {{ id: 'p0', name: 'Alex', kind: 'human', online: true }},\n\
         \x20   {{ id: 'p1', name: 'Sam', kind: 'cpu', online: true }}\n\
         \x20 ],\n\
         \x20 view: null,\n\
         \x20 onChange: function (cb) {{ listen(cb); }},\n\
         \x20 move: function (name, args) {{ return record(name, args); }},\n\
         \x20 setup: function () {{\n\
         \x20   load_view();\n\
         \x20   report.loads++;\n\
         \x20   return {{ public: drive_states(OPENING, AFTER) }};\n\
         \x20 }},\n\
         \x20 active: function () {{ return []; }},\n\
         \x20 moves: {{ noop: {{ args: {{}}, run: function (s) {{ return s; }} }} }}\n\
         }};\n",
        opening = opening,
        after = after,
        taps = json!(TAPS),
        kit = KIT,
        view = view_source(slug),
    );

    let state = Engine::new()
        .call(
            &source,
            derive(1, -1, "view"),
            Duration::from_secs(5),
            Call::Setup {
                players: &["p0".to_owned()],
                options: &json!({}),
            },
        )
        .unwrap_or_else(|e| panic!("{slug}: the view harness ran: {}", e.action_message()));
    state["public"].clone()
}
