//! The sandbox's own promises: one fresh runtime per call, the three caps,
//! no host bindings, a seeded `Math.random`, and `invalid` as a sentence.

use std::time::Duration;

use games::engine::{Call, Engine, MEMORY_LIMIT, MOVE_DEADLINE};
use games::EngineError;
use serde_json::{json, Value};

fn probe(run_body: &str) -> String {
    format!(
        "const game = {{
           name: 'probe',
           players: {{ min: 1, max: 2 }},
           setup: function () {{ return {{ public: {{}} }}; }},
           active: function () {{ return ['p0']; }},
           moves: {{ go: {{ args: {{}}, run: {run_body} }} }}
         }};"
    )
}

fn run(rules: &str, seed: u32, deadline: Duration) -> Result<Value, EngineError> {
    Engine::new().call(
        rules,
        seed,
        deadline,
        Call::Run {
            state: &json!({ "public": {} }),
            player: "p0",
            move_name: "go",
            args: &json!({}),
            at: 0,
        },
    )
}

#[test]
fn a_runaway_loop_hits_the_deadline() {
    let err = run(
        &probe("function () { while (true) {} }"),
        7,
        Duration::from_millis(150),
    )
    .expect_err("an endless loop must not return");
    assert!(
        matches!(err, EngineError::Timeout { limit_ms: 150 }),
        "expected the deadline, got {err:?}"
    );
    // The sentence names the limit and the fix.
    assert!(err.action_message().contains("150 ms"));
    assert!(err.action_message().contains("make the rules do less work"));
}

#[test]
fn a_greedy_allocation_hits_the_memory_cap() {
    // One allocation past the cap: QuickJS refuses it, it does not swap.
    let rules = probe(&format!(
        "function () {{ var a = new ArrayBuffer({}); return {{ public: {{ bytes: a.byteLength }} }}; }}",
        MEMORY_LIMIT + 1024 * 1024
    ));
    let err = run(&rules, 7, Duration::from_millis(4000)).expect_err("a 33 MB buffer must fail");
    assert!(
        matches!(err, EngineError::Memory),
        "expected the memory cap, got {err:?}"
    );
    assert!(err.action_message().contains("32 MB"));
}

#[test]
fn a_deep_recursion_hits_the_stack_cap() {
    let rules = probe("function f(n) { return f(n + 1); }");
    let err =
        run(&rules, 7, Duration::from_millis(4000)).expect_err("unbounded recursion must fail");
    assert!(
        matches!(err, EngineError::Stack),
        "expected the stack cap, got {err:?}"
    );
    assert!(err.action_message().contains("512 KB"));
}

#[test]
fn the_sandbox_has_no_host_bindings() {
    let names = [
        "fetch",
        "require",
        "process",
        "setTimeout",
        "setInterval",
        "XMLHttpRequest",
        "console",
        "print",
        "document",
        "navigator",
        "WebSocket",
        "localStorage",
    ];
    let checks: Vec<String> = names.iter().map(|n| format!("'{n}': typeof {n}")).collect();
    let rules = probe(&format!(
        "function () {{ return {{ public: {{ globals: {{{}}} }} }}; }}",
        checks.join(", ")
    ));
    let out = run(&rules, 7, MOVE_DEADLINE).expect("typeof on a missing global is not an error");
    let globals = out["public"]["globals"]
        .as_object()
        .expect("an object of probes");
    for (name, ty) in globals {
        assert_eq!(
            ty,
            &Value::String("undefined".into()),
            "{name} reached the sandbox"
        );
    }
    // The one thing the sandbox does provide is the seeded random.
    let rules =
        probe("function () { return { public: { ty: typeof Math.random, v: Math.random() } }; }");
    let out = run(&rules, 7, MOVE_DEADLINE).unwrap();
    assert_eq!(out["public"]["ty"], "function");
    let v = out["public"]["v"].as_f64().unwrap();
    assert!((0.0..1.0).contains(&v));
}

#[test]
fn nothing_a_call_defines_outlives_it() {
    let seed_a = probe("function (state, ctx) { globalThis.canary = 'left behind'; state.public.seen = typeof globalThis.canary; return state; }");
    let out = run(&seed_a, 1, MOVE_DEADLINE).unwrap();
    assert_eq!(
        out["public"]["seen"], "string",
        "the canary is set inside its own call"
    );

    // A second call, same engine, same state: the canary is gone, and so is
    // any state the previous call mutated — the snapshot is what is stored.
    let read_back = probe("function (state) { return { public: { canary: typeof globalThis.canary, seen: state.public.seen } }; }");
    let out = run(&read_back, 1, MOVE_DEADLINE).unwrap();
    assert_eq!(out["public"]["canary"], "undefined");
    assert_eq!(
        out["public"]["seen"],
        Value::Null,
        "a mutation is not a commit"
    );
}

#[test]
fn a_seeded_run_replays_every_draw() {
    let rules = probe("function () { return { public: { draws: [Math.random(), Math.random(), Math.random()] } }; }");
    let first = run(&rules, 4242, MOVE_DEADLINE).unwrap();
    let again = run(&rules, 4242, MOVE_DEADLINE).unwrap();
    assert_eq!(first, again, "the same seed must draw the same numbers");
    // A different engine, same seed: the seed is the whole story.
    let other = Engine::new();
    let third = other
        .call(
            &rules,
            4242,
            MOVE_DEADLINE,
            Call::Run {
                state: &json!({ "public": {} }),
                player: "p0",
                move_name: "go",
                args: &json!({}),
                at: 0,
            },
        )
        .unwrap();
    assert_eq!(first, third);

    let shifted = run(&rules, 4243, MOVE_DEADLINE).unwrap();
    assert_ne!(
        first["public"]["draws"], shifted["public"]["draws"],
        "a different seed must draw differently"
    );
}

#[test]
fn invalid_is_the_games_own_refusal_sentence() {
    let rules =
        probe("function () { return invalid('cell 4 already holds X: pick an empty cell'); }");
    let err = run(&rules, 7, MOVE_DEADLINE).expect_err("invalid is an error to the server");
    match err {
        EngineError::Invalid(ref msg) => {
            assert_eq!(msg, "cell 4 already holds X: pick an empty cell");
            // Verbatim: the server puts this sentence in the API response.
            assert_eq!(err.action_message(), msg.as_str());
        }
        other => panic!("expected Invalid, got {other:?}"),
    }
}

#[test]
fn a_crash_names_the_line_in_rules_js() {
    let rules = probe("function (state) { return state.foe.fleet[0]; }");
    let err = run(&rules, 7, MOVE_DEADLINE).expect_err("reading through null must fail");
    match err {
        EngineError::Crash(msg) => {
            assert!(
                msg.contains("fleet"),
                "the message names what it could not read: {msg}"
            );
            assert!(msg.contains("at line"), "the author needs the line: {msg}");
        }
        other => panic!("expected Crash, got {other:?}"),
    }
}

#[test]
fn a_file_that_is_not_a_game_is_refused_at_meta() {
    let engine = Engine::new();
    let err = engine
        .call("const notAGame = 1;", 1, MOVE_DEADLINE, Call::Meta)
        .expect_err("a file with no game is not a game");
    assert!(
        matches!(
            err,
            EngineError::Parse(_) | EngineError::Crash(_) | EngineError::BadRules(_)
        ),
        "{err:?}"
    );
    // Missing one member: the sentence names which.
    let half = "const game = { name: 'half', players: { min: 1, max: 2 }, setup: function () { return { public: {} }; } };";
    let err = engine
        .call(half, 1, MOVE_DEADLINE, Call::Meta)
        .expect_err("no active, no game");
    let msg = err.action_message();
    assert!(msg.contains("active"), "{msg}");
    assert!(msg.contains("moves"), "{msg}");
}

#[test]
fn a_move_without_an_args_schema_is_refused() {
    let rules = "const game = { name: 'no schema', players: { min: 1, max: 2 },
      setup: function () { return { public: {} }; },
      active: function () { return ['p0']; },
      moves: { go: { run: function (s) { return s; } } } };";
    let err = Engine::new()
        .call(rules, 1, MOVE_DEADLINE, Call::Meta)
        .expect_err("a move must declare its args schema");
    assert!(err.action_message().contains("args"), "{err:?}");
}
