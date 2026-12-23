//! Every template against the engine: the shape `game_create` asks for, a
//! setup that returns a state, and a short scripted playout that shows the
//! rules actually advance. The detailed per-template tests are next to this
//! one; this is the gate that no template ships broken.

use std::time::Duration;

use games::engine::{Call, Engine, SLOW_DEADLINE};
use games::http::compile_game;
use games::rng::derive;
use serde_json::{json, Value};

pub const GRID_TURNS: &str = include_str!("../templates/grid-turns/rules.js");
pub const HIDDEN_GRID: &str = include_str!("../templates/hidden-grid/rules.js");
pub const CHESS: &str = include_str!("../templates/chess/rules.js");
pub const GRID_PUSH: &str = include_str!("../templates/grid-push/rules.js");
pub const REALTIME_MAZE: &str = include_str!("../templates/realtime-maze/rules.js");

pub struct Template {
    pub slug: &'static str,
    pub name: &'static str,
    pub seats: usize,
    pub rules: &'static str,
}

/// The five templates `game_create({template})` offers.
pub fn all() -> Vec<Template> {
    vec![
        Template {
            slug: "grid-turns",
            name: "Checkers",
            seats: 2,
            rules: GRID_TURNS,
        },
        Template {
            slug: "hidden-grid",
            name: "Sea battle",
            seats: 2,
            rules: HIDDEN_GRID,
        },
        Template {
            slug: "chess",
            name: "Chess",
            seats: 2,
            rules: CHESS,
        },
        Template {
            slug: "grid-push",
            name: "Grid push",
            seats: 1,
            rules: GRID_PUSH,
        },
        Template {
            slug: "realtime-maze",
            name: "Maze chase",
            seats: 1,
            rules: REALTIME_MAZE,
        },
    ]
}

pub fn players(n: usize) -> Vec<String> {
    (0..n).map(|i| format!("p{i}")).collect()
}

pub fn meta(rules: &str) -> Value {
    Engine::new()
        .call(rules, derive(1, -1, "meta"), SLOW_DEADLINE, Call::Meta)
        .unwrap_or_else(|e| panic!("meta for these rules: {}", e.action_message()))
}

pub fn setup(rules: &str, seats: usize, options: &Value) -> Value {
    Engine::new()
        .call(
            rules,
            derive(1, -1, "setup"),
            SLOW_DEADLINE,
            Call::Setup {
                players: &players(seats),
                options,
            },
        )
        .unwrap_or_else(|e| panic!("setup for these rules: {}", e.action_message()))
}

pub fn active(rules: &str, seq: i64, state: &Value) -> Vec<String> {
    let out = Engine::new()
        .call(
            rules,
            derive(1, seq, "active"),
            Duration::from_millis(200),
            Call::Active { state },
        )
        .expect("active answers");
    out.as_array()
        .expect("active returns a list")
        .iter()
        .map(|v| v.as_str().expect("a player id").to_owned())
        .collect()
}

pub fn run(rules: &str, seq: i64, state: &Value, player: &str, mv: &str, args: &Value) -> Value {
    attempt(rules, seq, state, player, mv, args)
        .unwrap_or_else(|sentence| panic!("{mv} at seq {seq}: {sentence}"))
}

/// The same call with the refusal sentence instead of a panic: the rules
/// saying no is a result a test has to read.
pub fn attempt(
    rules: &str,
    seq: i64,
    state: &Value,
    player: &str,
    mv: &str,
    args: &Value,
) -> Result<Value, String> {
    Engine::new()
        .call(
            rules,
            derive(1, seq, "run"),
            Duration::from_millis(200),
            Call::Run {
                state,
                player,
                move_name: mv,
                args,
                at: 0,
            },
        )
        .map_err(|e| e.action_message())
}

pub fn bot(
    rules: &str,
    seq: i64,
    state: &Value,
    player: &str,
    level: u32,
) -> Option<(String, Value)> {
    let out = Engine::new()
        .call(
            rules,
            derive(1, seq, &format!("bot:{player}")),
            SLOW_DEADLINE,
            Call::Bot {
                state,
                player,
                level,
            },
        )
        .expect("the bot answers");
    if out.is_null() {
        return None;
    }
    Some((
        out["move"].as_str().expect("a move name").to_owned(),
        out["args"].clone(),
    ))
}

/// What `validate_for_create` asks of a game file, plus the state shape.
#[test]
fn every_template_has_a_shape_and_a_setup() {
    for t in all() {
        let m = meta(t.rules);
        assert_eq!(m["name"], t.name, "{}: the name it declares", t.slug);
        assert_eq!(
            m["players"]["min"].as_i64().unwrap(),
            t.seats as i64,
            "{}: seats",
            t.slug
        );
        assert!(
            !m["moves"].as_object().unwrap().is_empty(),
            "{}: declares its moves",
            t.slug
        );
        for (name, mv) in m["moves"].as_object().unwrap() {
            assert!(
                mv["args"].is_object(),
                "{}: move {name} declares an args schema",
                t.slug
            );
        }
        let state = setup(t.rules, t.seats, &json!({}));
        assert!(
            state["public"].is_object(),
            "{}: setup returns a public state",
            t.slug
        );
        assert!(
            serde_json::to_string(&state).unwrap().len() < 256 * 1024,
            "{}: the opening state fits the cap",
            t.slug
        );
        let act = active(t.rules, 0, &state);
        assert!(
            !act.is_empty() && act.iter().all(|p| players(t.seats).contains(p)),
            "{}: active names its own seats: {act:?}",
            t.slug
        );
    }
}

/// A template that never mentions lib does not need the bundle; one that
/// does must reach it from setup, from a move and from the bot alike.
#[test]
fn the_templates_that_use_lib_reach_it() {
    let chess = meta(CHESS);
    assert!(chess["has_bot"].as_bool().unwrap(), "chess ships a bot");

    let state = setup(CHESS, 2, &json!({}));
    assert_eq!(state["public"]["turn"], "w");
    // Which level the cap is, tests/chess_bot_latency.rs decides by
    // measuring; what matters here is that the highest offered one answers.
    let cap = state["public"]["bot_levels"].as_u64().unwrap() as u32;
    assert!((1..=5).contains(&cap), "the library has five levels");

    let (mv, args) = bot(CHESS, 1, &state, "p0", cap).expect("the chess bot answers");
    assert_eq!(mv, "move");
    let after = run(CHESS, 1, &state, "p0", "move", &args);
    assert_eq!(after["public"]["turn"], "b");
    assert_eq!(after["public"]["san"].as_array().unwrap().len(), 1);
}

/// Each template's own moves carry it at least one step forward, and the
/// state after that step still reads as a state.
#[test]
fn every_template_advances_one_move() {
    let first: Vec<(&str, &str, Value)> = vec![
        (
            "grid-turns",
            "move",
            json!({ "from": [5, 0], "to": [4, 1] }),
        ),
        ("grid-push", "step", json!({ "dir": "up" })),
        ("realtime-maze", "move", json!({ "dir": "down" })),
    ];
    for t in all() {
        let state = setup(t.rules, t.seats, &json!({}));
        let before = state.to_string();
        let step = first.iter().find(|(slug, _, _)| *slug == t.slug);
        let (mv, args): (String, Value) = match step {
            Some((_, mv, args)) => (mv.to_string(), args.clone()),
            // The rest open with a bot move: their first move needs the
            // game's own legality to pick.
            None => bot(t.rules, 1, &state, "p0", 2).expect("the template ships a bot"),
        };
        let after = run(t.rules, 1, &state, "p0", &mv, &args);
        assert!(after["public"].is_object(), "{}: still a state", t.slug);
        assert_ne!(
            after.to_string(),
            before,
            "{}: the move changed the state",
            t.slug
        );
    }
}

/// One set of args per move of every template. Each of these is what the
/// rules themselves accept somewhere in a real game; the tests beside this
/// directory are where that is shown.
fn accepted() -> Vec<(&'static str, &'static str, Value)> {
    vec![
        (
            "grid-turns",
            "move",
            json!({ "from": [5, 0], "to": [4, 1] }),
        ),
        ("grid-turns", "resign", json!({})),
        (
            "hidden-grid",
            "place",
            json!({ "ship": 0, "row": 0, "col": 0, "dir": "h" }),
        ),
        ("hidden-grid", "fire", json!({ "row": 0, "col": 0 })),
        ("chess", "move", json!({ "from": "e2", "to": "e4" })),
        ("chess", "resign", json!({})),
        ("grid-push", "step", json!({ "dir": "up" })),
        ("grid-push", "undo", json!({})),
        ("grid-push", "restart", json!({})),
        ("grid-push", "next", json!({})),
        ("realtime-maze", "move", json!({ "dir": "down" })),
        ("realtime-maze", "quit", json!({})),
    ]
}

/// The arg schema is a gate in front of the rules, so a schema narrower than
/// the game makes the template unplayable over HTTP while every rules-level
/// test stays green. A schema assembled from a constant declared below
/// `const game` is exactly that: the constant is still undefined when the
/// object literal is built, JSON drops the undefined, and `properties` ships
/// empty.
#[test]
fn every_move_schema_accepts_what_the_rules_accept() {
    let engine = Engine::new();
    let samples = accepted();
    for t in all() {
        let cg = compile_game(&engine, t.rules)
            .unwrap_or_else(|e| panic!("{}: the service compiles it: {}", t.slug, e));
        for name in cg.meta.moves.keys() {
            assert!(
                samples
                    .iter()
                    .any(|(slug, mv, _)| *slug == t.slug && mv == name),
                "{}: move {name} has no sample args in accepted(), so its schema is unchecked",
                t.slug
            );
        }
        for (slug, name, args) in &samples {
            if *slug != t.slug {
                continue;
            }
            let validator = cg
                .validators
                .get(*name)
                .unwrap_or_else(|| panic!("{}: no validator for {name}", t.slug));
            validator.validate(args).unwrap_or_else(|e| {
                panic!("{}: its own schema refuses {name} {args}: {e}", t.slug)
            });
            // Still a gate: a key the game never declared is refused before
            // the rules are asked.
            let mut extra = args.as_object().expect("args are an object").clone();
            extra.insert("everywhere".to_owned(), json!(1));
            assert!(
                validator.validate(&Value::Object(extra)).is_err(),
                "{}: {name} accepts a key no game declared: {args}",
                t.slug
            );
        }
    }
}
