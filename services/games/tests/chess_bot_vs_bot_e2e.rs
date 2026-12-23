//! Two computer seats play a whole chess game, to the end, over HTTP.
//!
//! The service plays cpu seats itself. One request fills a batch of sixteen
//! bot moves; after that the match keeps going on its own, so the test
//! creates the match, waits, and then reads what happened. The check that
//! matters is not that a game finished - it is that every move in the log
//! replays through the rules to the position the match ended on. A bot that
//! cheated, or a move that slipped past the content checks, would not
//! replay.
//!
//! The seats are different levels on purpose: two copies of the same
//! deterministic search would meet the same position again and again and
//! end the game on repetition inside a dozen moves, which proves less.

use std::time::Duration;

use serde_json::{json, Value};

mod templates_self_test;
use templates_self_test::{run, setup, CHESS};

mod common;
use common::{client, create_game, create_match, get, view, Server};

const ALEX: &str = "alex";

#[tokio::test]
async fn two_cpu_seats_play_a_whole_game_to_the_end() {
    let s = Server::start("chess-cpu-vs-cpu");
    let c = client();
    let game_id = create_game(&c, &s.base, ALEX, "Chess", CHESS).await;

    let started = std::time::Instant::now();
    let (match_id, status) = create_match(
        &c,
        &s.base,
        ALEX,
        &game_id,
        json!([{"kind": "cpu", "level": 2}, {"kind": "cpu", "level": 4}]),
    )
    .await;
    assert_eq!(status, "playing", "both seats are claimed, so it starts");

    let body = wait_until_over(&c, &s.base, &match_id).await;
    let took = started.elapsed();
    let public = &body["view"]["public"];
    assert_eq!(body["status"], "over", "the match closed by itself");
    assert_eq!(public["over"], true, "the state says the game is over");
    let result = public["result"].as_str().unwrap_or("");
    assert!(!result.is_empty(), "the game ended with a reason: {public}");
    assert!(
        !result.contains("resign"),
        "nobody resigned: the bots played it out ({result})"
    );

    let (status, log) = get_log(&c, &s.base, &match_id).await;
    assert_eq!(status, 200, "the log reads back: {log}");
    let moves = log["moves"].as_array().unwrap();
    assert!(
        moves.len() >= 12,
        "a real game, not an early pass: {} moves",
        moves.len()
    );

    // Strictly alternating: chess has no passes and no double moves.
    for (i, m) in moves.iter().enumerate() {
        let want = if i % 2 == 0 { "p0" } else { "p1" };
        assert_eq!(
            m["player"].as_str().unwrap(),
            want,
            "move {} of the log is not the seat chess expects",
            m["seq"]
        );
        assert_eq!(m["move"], "move", "the only move chess has");
    }

    // The log replays to the same position the match ended on.
    let mut state = setup(CHESS, 2, &json!({}));
    for (i, m) in moves.iter().enumerate() {
        state = run(
            CHESS,
            i as i64 + 1,
            &state,
            m["player"].as_str().unwrap(),
            "move",
            &m["args"],
        );
    }
    assert_eq!(
        state["public"]["fen"], public["fen"],
        "the log replays to the position the match ended on"
    );
    assert_eq!(
        state["public"]["san"].as_array().unwrap().len(),
        moves.len()
    );
    assert_eq!(state["public"]["over"], true, "and the replay ends too");
    assert_eq!(state["public"]["result"], public["result"]);

    println!(
        "cpu vs cpu chess: {} plies in {:.1} s, {result}, winner {}",
        moves.len(),
        took.as_secs_f64(),
        public["winner"],
    );
}

/// Poll the match until it closes. A level-2-versus-level-4 game is tens of
/// bot moves at tens to hundreds of milliseconds each, which is more than
/// the shared `until` helper budgets for.
async fn wait_until_over(c: &reqwest::Client, base: &str, match_id: &str) -> Value {
    for _ in 0..600 {
        let body = view(c, base, ALEX, match_id).await;
        if body["status"] == "over" {
            return body;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("the two cpu seats never finished the game");
}

async fn get_log(c: &reqwest::Client, base: &str, match_id: &str) -> (u16, Value) {
    get(c, base, &format!("/matches/{match_id}/log"), Some(ALEX)).await
}
