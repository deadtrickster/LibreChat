//! The five grid-push levels, played through the engine.
//!
//! Every level here is solved by a trail that was found by a breadth-first
//! search and is replayed move by move against the rules, so the comment in
//! `rules.js` is not the only thing claiming these levels are solvable. The
//! refusals are the other half: a wall, a jammed pair of boxes, `next`
//! before a level is solved. They are what a browser cannot talk past.
//!
//! The 4000-step guard is not exercised: it wants four thousand real sandbox
//! calls to reach, and the branch is a plain length check.

use serde_json::{json, Value};

mod templates_self_test;
use games::engine::{Call, Engine};
use games::rng::derive;
use std::time::Duration;
use templates_self_test::{active, attempt, run, setup, GRID_PUSH};

/// (level, name, the shortest trail that solves it).
const SOLVES: [(usize, &str, &str); 5] = [
    (0, "first-box", "ur"),
    (1, "two-nests", "lurdldr"),
    (2, "the-bend", "drrrurdd"),
    (3, "three-boxes", "ldldruuulurdrrurddd"),
    (4, "the-long-push", "rrddrrurdldlll"),
];

#[test]
fn every_level_solves_in_its_trail() {
    for (at, name, trail) in SOLVES {
        let mut state = open(at);
        assert_eq!(p(&state)["level_name"], name, "level {at} is the one named");
        assert_eq!(p(&state)["solved"], false, "level {at} starts unsolved");

        for dir in trail.chars() {
            state = play(&state, dir);
        }

        assert_eq!(p(&state)["solved"], true, "{name} solved by {trail}");
        assert_eq!(
            p(&state)["steps"],
            trail,
            "{name}: the trail is kept so undo can replay it"
        );
        assert_eq!(
            p(&state)["on_goal"],
            p(&state)["goals"].as_array().unwrap().len(),
            "{name}: every box is on a goal"
        );
        let records = p(&state)["records"].as_array().unwrap();
        let last = &records[records.len() - 1];
        assert_eq!(last["level"], at, "{name}: the record names the level");
        assert_eq!(last["name"], name, "{name}: the record names the level");
        assert_eq!(
            last["steps"].as_i64().unwrap() as usize,
            trail.len(),
            "{name}: the record counts the steps"
        );
        assert!(
            last["pushes"].as_i64().unwrap() as usize <= trail.len(),
            "{name}: pushes cannot outnumber steps ({last})"
        );
        println!(
            "{name:<15} {:>3} steps, {} pushes",
            last["steps"].as_i64().unwrap(),
            last["pushes"].as_i64().unwrap()
        );
    }
}

#[test]
fn the_set_runs_from_the_first_level_to_the_last() {
    let mut state = open(0);
    for (at, name, trail) in SOLVES {
        assert_eq!(p(&state)["level"], at, "the set is on level {at}");
        for dir in trail.chars() {
            state = play(&state, dir);
        }
        assert_eq!(p(&state)["solved"], true, "{name} solved");
        assert_eq!(
            p(&state)["finished"],
            at == SOLVES.len() - 1,
            "{name}: only the last level finishes the set"
        );
        // The match stays alive for `next` even when the level is solved;
        // only the last one has nothing left to ask for.
        assert_eq!(
            active(GRID_PUSH, 1, &state),
            if at == SOLVES.len() - 1 {
                Vec::<String>::new()
            } else {
                vec!["p0".to_owned()]
            },
            "{name}: who is expected to move next"
        );
        if at < SOLVES.len() - 1 {
            state = move_ok(&state, "next", &json!({}));
            assert_eq!(
                p(&state)["records"].as_array().unwrap().len(),
                at + 1,
                "one record per solved level"
            );
        }
    }

    assert_eq!(p(&state)["finished"], true, "the set is finished");
    assert_eq!(p(&state)["over"], true, "the match is over");
    assert_eq!(p(&state)["winner"], "p0", "the one seat won it");
    assert_eq!(
        p(&state)["records"].as_array().unwrap().len(),
        SOLVES.len(),
        "one record per level"
    );
    assert_eq!(
        active(GRID_PUSH, 1, &state),
        Vec::<String>::new(),
        "nothing left to do"
    );
    refused(
        &state,
        "step",
        &json!({ "dir": "up" }),
        "every level is solved",
    );
    refused(&state, "undo", &json!({}), "the set is finished");
    refused(&state, "restart", &json!({}), "the set is finished");
    refused(&state, "next", &json!({}), "was the last one");
}

#[test]
fn a_push_that_cannot_happen_is_refused_with_the_reason() {
    // A wall: level 1 has one directly above the player.
    let mut state = open(0);
    state = play(&state, 'u');
    refused(
        &state,
        "step",
        &json!({ "dir": "up" }),
        "a wall is at row 0, col 1: go around it",
    );

    // A box against a wall: level 5 has a wall one cell past its box.
    let mut state = open(4);
    state = play(&state, 'd');
    state = play(&state, 'r');
    refused(
        &state,
        "step",
        &json!({ "dir": "right" }),
        "would go into the wall at row 2, col 4",
    );

    // Two boxes: level 4 stacks them in one column, and the trail walks the
    // player above the top one and pushes it into the other.
    let mut state = open(3);
    for dir in "lluur".chars() {
        state = play(&state, dir);
    }
    state = play(&state, 'd');
    refused(
        &state,
        "step",
        &json!({ "dir": "down" }),
        "two boxes would end up on row 4, col 2: they cannot push each other",
    );

    // `next` before the level is solved says how far it got.
    let state = open(0);
    refused(
        &state,
        "next",
        &json!({}),
        "level 1 is not solved: 0 of 1 boxes are on goals",
    );
}

#[test]
fn undo_and_restart_are_moves_and_their_counts_are_kept() {
    let mut state = open(0);
    refused(
        &state,
        "undo",
        &json!({}),
        "nothing to undo: level 1 is at its start",
    );
    refused(
        &state,
        "restart",
        &json!({}),
        "level 1 is already at its start",
    );

    state = play(&state, 'u');
    state = move_ok(&state, "undo", &json!({}));
    assert_eq!(p(&state)["steps"], "", "the trail is back to nothing");
    assert_eq!(
        p(&state)["player"],
        json!([2, 1]),
        "the player is back at the start"
    );
    assert_eq!(p(&state)["undos"], 1, "the undo is counted");

    // Solving, then undoing the last step, takes the record back with it.
    let solved = play(&play(&open(0), 'u'), 'r');
    assert_eq!(p(&solved)["records"].as_array().unwrap().len(), 1);
    let back = move_ok(&solved, "undo", &json!({}));
    assert_eq!(p(&back)["solved"], false, "the level is unsolved again");
    assert_eq!(
        p(&back)["records"].as_array().unwrap().len(),
        0,
        "a record is only kept for a level that is solved"
    );
    assert_eq!(p(&back)["steps"], "u", "the trail lost one step");

    // Restart clears the level and keeps counting restarts, and the records
    // of levels already solved survive it.
    let mut state = open(0);
    for dir in "ur".chars() {
        state = play(&state, dir);
    }
    state = move_ok(&state, "next", &json!({}));
    assert_eq!(p(&state)["level"], 1, "the next level is open");
    assert_eq!(
        p(&state)["records"].as_array().unwrap().len(),
        1,
        "level 1 is recorded"
    );
    state = play(&state, 'u');
    state = move_ok(&state, "restart", &json!({}));
    assert_eq!(p(&state)["steps"], "", "level 2 is at its start again");
    assert_eq!(p(&state)["undos"], 0, "the counts restart with the level");
    assert_eq!(p(&state)["restarts"], 1, "the restart is counted");
    assert_eq!(
        p(&state)["records"].as_array().unwrap().len(),
        1,
        "the finished level keeps its record"
    );
}

#[test]
fn a_solved_level_records_its_time_from_the_service_clock() {
    // The clock starts at the level's first step, keeps running through an
    // undo and a restart, and stops at the solving step.
    let mut state = open(0);
    assert_eq!(p(&state)["started_at"], Value::Null, "no step, no clock");
    state = step_at(&state, "up", 10_000);
    assert_eq!(p(&state)["started_at"], 10_000, "the first step starts it");
    state = step_at(&state, "right", 11_000);
    state = move_ok(&state, "undo", &json!({}));
    state = move_ok(&state, "restart", &json!({}));
    assert_eq!(p(&state)["started_at"], 10_000, "a restart keeps the clock");
    state = step_at(&state, "up", 12_000);
    state = step_at(&state, "right", 13_500);
    assert_eq!(p(&state)["solved"], true);
    let records = p(&state)["records"].as_array().unwrap();
    assert_eq!(records.len(), 1);
    assert_eq!(records[0]["ms"], 3_500, "first step to the solving step");
    assert_eq!(records[0]["steps"], 2);

    state = move_ok(&state, "next", &json!({}));
    assert_eq!(
        p(&state)["started_at"],
        Value::Null,
        "a new level, a new clock"
    );
}

fn step_at(state: &Value, dir: &str, at: i64) -> Value {
    Engine::new()
        .call(
            GRID_PUSH,
            derive(1, 1, "run"),
            Duration::from_millis(200),
            Call::Run {
                state,
                player: "p0",
                move_name: "step",
                args: &json!({ "dir": dir }),
                at,
            },
        )
        .unwrap_or_else(|e| panic!("step {dir} at {at}: {}", e.action_message()))
}

fn open(level: usize) -> Value {
    setup(GRID_PUSH, 1, &json!({ "level": level }))
}

/// The part of the state every seat can see, which is all this test reads.
fn p(state: &Value) -> &Value {
    &state["public"]
}

fn dir_name(c: char) -> &'static str {
    match c {
        'u' => "up",
        'd' => "down",
        'l' => "left",
        'r' => "right",
        other => panic!("not a step letter: {other}"),
    }
}

fn play(state: &Value, dir: char) -> Value {
    move_ok(state, "step", &json!({ "dir": dir_name(dir) }))
}

fn move_ok(state: &Value, mv: &str, args: &Value) -> Value {
    run(GRID_PUSH, 1, state, "p0", mv, args)
}

/// The move has to be refused, and the sentence has to carry the reason.
fn refused(state: &Value, mv: &str, args: &Value, because: &str) {
    match attempt(GRID_PUSH, 1, state, "p0", mv, args) {
        Ok(_) => panic!("{mv} {args} should have been refused for: {because}"),
        Err(sentence) => assert!(
            sentence.contains(because),
            "{mv} was refused for something else: \"{sentence}\" did not contain \"{because}\""
        ),
    }
}
