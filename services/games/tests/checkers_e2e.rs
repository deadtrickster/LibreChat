//! Checkers over HTTP, played to the end.
//!
//! The game below is a real one: p0 played the two-ply search, p1 the one-ply
//! one, and the search won on material. It is replayed ply by ply against the
//! service so the three things a checkers game is judged on are seen crossing
//! the wire: a capture that may not be dodged, a jump chain that may not be
//! abandoned, and the sentence that closes the match. The refusals are asked
//! for at the ply where they actually arise rather than in a doctored
//! position, which is what makes them worth reading.
//!
//! The second test leaves both seats to the computer. The bot searches, so it
//! is the seat that exercises the lookahead the scripted game only touches.

use std::time::Duration;

use serde_json::{json, Value};

mod templates_self_test;
use templates_self_test::{run, setup, GRID_TURNS};

mod common;
use common::{client, create_game, create_match, get, post, two_humans, view, Server, ALEX, SAM};

/// One ply: the seat that moves, the square it leaves, the one it lands on.
type Ply = (&'static str, [i64; 2], [i64; 2]);

/// Ply 1 to 54 of the game. A capture is on whenever the seat before it names
/// the same square twice in a row: the chain hops arrive as separate moves.
const GAME: [Ply; 54] = [
    ("p0", [5, 0], [4, 1]),
    ("p1", [2, 3], [3, 4]),
    ("p0", [4, 1], [3, 0]),
    ("p1", [2, 7], [3, 6]),
    ("p0", [5, 2], [4, 1]),
    ("p1", [1, 4], [2, 3]),
    ("p0", [5, 6], [4, 7]),
    ("p1", [0, 3], [1, 4]),
    ("p0", [6, 1], [5, 0]),
    ("p1", [3, 6], [4, 5]),
    ("p0", [5, 4], [3, 6]),
    ("p1", [2, 1], [3, 2]),
    ("p0", [3, 6], [2, 7]),
    ("p1", [3, 4], [4, 5]),
    ("p0", [6, 3], [5, 2]),
    ("p1", [2, 5], [3, 4]),
    ("p0", [4, 7], [3, 6]),
    ("p1", [1, 0], [2, 1]),
    ("p0", [3, 6], [5, 4]),
    ("p1", [3, 4], [4, 5]),
    ("p0", [5, 4], [3, 6]),
    ("p1", [1, 6], [2, 5]),
    ("p0", [2, 7], [1, 6]),
    ("p1", [0, 5], [2, 7]),
    ("p1", [2, 7], [4, 5]),
    ("p0", [6, 5], [5, 6]),
    ("p1", [4, 5], [5, 4]),
    ("p0", [5, 2], [4, 3]),
    ("p1", [2, 3], [3, 4]),
    ("p0", [4, 1], [2, 3]),
    ("p0", [2, 3], [0, 5]),
    ("p1", [3, 4], [5, 2]),
    ("p0", [0, 5], [1, 6]),
    ("p1", [5, 2], [6, 3]),
    ("p0", [1, 6], [3, 4]),
    ("p1", [5, 4], [6, 5]),
    ("p0", [7, 2], [5, 4]),
    ("p1", [6, 5], [4, 7]),
    ("p0", [3, 4], [2, 5]),
    ("p1", [0, 7], [1, 6]),
    ("p0", [2, 5], [0, 7]),
    ("p1", [2, 1], [3, 2]),
    ("p0", [0, 7], [1, 6]),
    ("p1", [1, 2], [2, 3]),
    ("p0", [1, 6], [0, 5]),
    ("p1", [3, 2], [4, 3]),
    ("p0", [5, 4], [3, 2]),
    ("p0", [3, 2], [1, 4]),
    ("p1", [4, 7], [5, 6]),
    ("p0", [6, 7], [4, 5]),
    ("p1", [0, 1], [1, 2]),
    ("p0", [1, 4], [0, 3]),
    ("p1", [1, 2], [2, 1]),
    ("p0", [3, 0], [1, 2]),
];

/// The seat names the rules use map to the two humans holding the seats.
fn user_of(player: &str) -> &'static str {
    match player {
        "p0" => ALEX,
        _ => SAM,
    }
}

async fn step(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    match_id: &str,
    from: [i64; 2],
    to: [i64; 2],
) -> (u16, Value) {
    post(
        c,
        base,
        &format!("/matches/{match_id}/moves"),
        Some(user),
        &json!({ "move": "move", "args": { "from": from, "to": to } }),
    )
    .await
}

async fn public(c: &reqwest::Client, base: &str, match_id: &str) -> Value {
    view(c, base, ALEX, match_id).await["view"]["public"].clone()
}

#[tokio::test]
async fn a_whole_game_ends_with_the_win_sentence() {
    let s = Server::start("checkers-scripted");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Checkers", GRID_TURNS).await;
    let (m, status) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(status, "playing", "two claimed seats start at once");

    let opening = public(&c, &s.base, &m).await;
    assert_eq!(opening["turn"], "p0");
    assert_eq!(opening["counts"], json!({"p0": 12, "p1": 12}));
    assert_eq!(
        opening["force_capture"], true,
        "jumps are forced unless the game says otherwise"
    );

    for (i, (player, from, to)) in GAME.iter().enumerate() {
        let who = user_of(player);

        // Ply 11: p0 has [5,4] -> [3,6] on. A quiet step by another piece is
        // not a move this turn allows.
        if i == 10 {
            let (status, body) = step(&c, &s.base, who, &m, [4, 1], [3, 2]).await;
            assert_eq!(status, 400, "a dodge is refused: {body}");
            assert_eq!(
                body["error"],
                "a capture is on from row 5, col 4 to row 3, col 6: jumps are forced \
                 in this game (option force_capture)"
            );
        }

        // Ply 25: p1 jumped [0,5] -> [2,7] and owes the rest of the chain.
        if i == 24 {
            let p = public(&c, &s.base, &m).await;
            assert_eq!(
                p["must_from"],
                json!([2, 7]),
                "the hop at ply 24 left the chain open"
            );
            assert_eq!(p["turn"], "p1", "the chain does not pass the turn");
            let (status, body) = step(&c, &s.base, who, &m, [0, 1], [1, 0]).await;
            assert_eq!(status, 400, "another piece is not the jumper: {body}");
            assert_eq!(
                body["error"],
                "the piece that jumped must go on from row 2, col 7: finish the jump \
                 chain before moving anything else"
            );
        }

        let (status, body) = step(&c, &s.base, who, &m, *from, *to).await;
        assert_eq!(
            status,
            200,
            "ply {} {} {:?} -> {:?}: {body}",
            i + 1,
            player,
            from,
            to
        );

        // Ply 31: the chain ends on row 0, so the man becomes a king there.
        if i == 30 {
            let p = public(&c, &s.base, &m).await;
            assert_eq!(p["kings"]["p0"], 1, "the promotion is counted");
            assert_eq!(p["board"][0][5], 2, "the disc on row 0, col 5 is a king");
            assert_eq!(p["must_from"], Value::Null, "promotion ends the chain");
        }

        // Ply 52: a second man reaches the back row.
        if i == 51 {
            let p = public(&c, &s.base, &m).await;
            assert_eq!(p["kings"]["p0"], 2, "two kings now");
            assert_eq!(p["board"][0][3], 2, "and the one on row 0, col 3 is a king");
        }
    }

    let body = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(
        body["status"], "over",
        "the match closed with the last capture"
    );
    let p = &body["view"]["public"];
    assert_eq!(p["over"], true);
    assert_eq!(p["winner"], "p0");
    assert_eq!(p["result"], "every piece of p1 is taken");
    assert_eq!(p["counts"], json!({"p0": 8, "p1": 0}));
    assert_eq!(p["ply"], 54, "the state counted every ply");

    // The log holds the same 54 moves, in order, for the seat that was not
    // playing them.
    let (status, log) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(SAM)).await;
    assert_eq!(status, 200, "the log reads back: {log}");
    let moves = log["moves"].as_array().unwrap();
    assert_eq!(moves.len(), GAME.len(), "one log entry per ply");
    for (entry, (player, from, to)) in moves.iter().zip(GAME.iter()) {
        assert_eq!(entry["player"], *player, "log entry {}", entry["seq"]);
        assert_eq!(entry["move"], "move");
        assert_eq!(
            entry["args"]["from"],
            json!(from),
            "log entry {}",
            entry["seq"]
        );
        assert_eq!(entry["args"]["to"], json!(to), "log entry {}", entry["seq"]);
    }
}

#[tokio::test]
async fn two_cpu_seats_play_a_whole_game_to_the_end() {
    let s = Server::start("checkers-cpu-vs-cpu");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Checkers", GRID_TURNS).await;

    let started = std::time::Instant::now();
    // Both seats search, which is the point: the crash this guards was in the
    // lookahead a level-1 seat never runs.
    let (m, status) = create_match(
        &c,
        &s.base,
        ALEX,
        &game,
        json!([{"kind": "cpu", "level": 4}, {"kind": "cpu", "level": 3}]),
    )
    .await;
    assert_eq!(status, "playing", "both seats are claimed, so it starts");

    let body = wait_until_over(&c, &s.base, &m).await;
    let took = started.elapsed();
    let p = &body["view"]["public"];
    assert_eq!(body["status"], "over");
    assert_eq!(p["over"], true, "the state says the game is over");
    let result = p["result"].as_str().unwrap_or("");
    assert!(
        result.contains("is taken") || result.contains("no legal move"),
        "the bots played it out to a checkers result: {result}"
    );
    assert!(
        matches!(p["winner"].as_str(), Some("p0") | Some("p1")),
        "a seat won: {p}"
    );

    let (status, log) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(ALEX)).await;
    assert_eq!(status, 200, "the log reads back: {log}");
    let moves = log["moves"].as_array().unwrap();
    assert!(
        moves.len() >= 12,
        "a real game, not a shuffle: {} moves",
        moves.len()
    );

    // The log replays through the rules to the position the match ended on.
    let mut state = setup(GRID_TURNS, 2, &json!({}));
    for (i, entry) in moves.iter().enumerate() {
        state = run(
            GRID_TURNS,
            i as i64 + 1,
            &state,
            entry["player"].as_str().unwrap(),
            "move",
            &entry["args"],
        );
    }
    assert_eq!(
        state["public"]["board"], p["board"],
        "the log replays to the board the match ended on"
    );
    assert_eq!(state["public"]["counts"], p["counts"]);
    assert_eq!(state["public"]["result"], p["result"]);
    assert_eq!(state["public"]["over"], true, "and the replay ends too");

    println!(
        "cpu vs cpu checkers: {} plies in {:.1} s, {result}, winner {}",
        moves.len(),
        took.as_secs_f64(),
        p["winner"],
    );
}

/// Poll the match until it closes. Two searching seats take more than the
/// shared `until` helper budgets for.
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
