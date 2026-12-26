//! The enforcement order, one refusal at a time: each answer is a sentence
//! a model can act on, and a refusal never changes the match.

mod common;

use common::*;
use serde_json::{json, Value};

/// A game whose moves hand back a state past the 256 KB cap.
const FAT_STATE_RULES: &str = r#"
const game = {
  name: 'Fat',
  players: { min: 1, max: 2 },
  setup: function () { return { public: {} }; },
  active: function () { return ['p0']; },
  moves: { go: { args: {}, run: function () {
    return { public: { blob: new Array(300 * 1024).join('x') } };
  } } }
};
"#;

/// A game whose `run` never returns.
const SPIN_RULES: &str = r#"
const game = {
  name: 'Spin',
  players: { min: 1, max: 2 },
  setup: function () { return { public: { turn: 'p0' } }; },
  active: function () { return ['p0']; },
  moves: { go: { args: {}, run: function () { while (true) {} } } }
};
"#;

#[tokio::test]
async fn a_request_without_identity_is_refused() {
    let s = Server::start("id");
    let c = client();
    let (status, body) = post(
        &c,
        &s.base,
        "/games",
        None,
        &json!({ "title": "x", "rules_js": TIC_TAC_TOE }),
    )
    .await;
    assert_eq!(status, 401, "{body}");
    assert!(
        body["error"].as_str().unwrap().contains("X-User-Id"),
        "{body}"
    );
}

#[tokio::test]
async fn a_rules_file_that_is_not_a_game_never_reaches_the_store() {
    let s = Server::start("bad-rules");
    let c = client();
    let (status, body) = post(
        &c,
        &s.base,
        "/games",
        Some(ALEX),
        &json!({ "title": "half", "rules_js": "const game = { name: 'half' };" }),
    )
    .await;
    assert_eq!(status, 400, "{body}");
    let err = body["error"].as_str().unwrap();
    assert!(err.contains("not a valid game"), "{err}");
    assert!(
        err.contains("setup") && err.contains("active") && err.contains("moves"),
        "name what is missing: {err}"
    );

    // Nothing was stored: a rejected file leaves no game behind.
    let (status, _) = get(&c, &s.base, "/games/whatever", Some(ALEX)).await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn a_state_past_the_cap_is_refused_and_the_match_unchanged() {
    let s = Server::start("fat");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Fat", FAT_STATE_RULES).await;
    let (m, status) = create_match(
        &c,
        &s.base,
        ALEX,
        &game,
        json!([{"kind": "human", "user_id": ALEX}]),
    )
    .await;
    assert_eq!(status, "playing");

    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/moves"),
        Some(ALEX),
        &json!({ "move": "go", "args": {} }),
    )
    .await;
    assert_eq!(status, 400, "{body}");
    let err = body["error"].as_str().unwrap();
    assert!(err.contains("the limit is 262144"), "{err}");
    assert!(err.contains("keep game state small"), "{err}");

    let body = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(body["seq"], 0, "a refused state is not committed");
    assert_eq!(body["status"], "playing");
}

#[tokio::test]
async fn a_runaway_rules_file_reports_the_deadline() {
    let s = Server::start("spin");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Spin", SPIN_RULES).await;
    let (m, _) = create_match(
        &c,
        &s.base,
        ALEX,
        &game,
        json!([{"kind": "human", "user_id": ALEX}]),
    )
    .await;

    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/moves"),
        Some(ALEX),
        &json!({ "move": "go", "args": {} }),
    )
    .await;
    assert_eq!(status, 400, "{body}");
    let err = body["error"].as_str().unwrap();
    assert!(err.contains("timed out after 200 ms"), "{err}");
    assert!(err.contains("state unchanged"), "{err}");
    // The match survives its own rules: the same seat can be asked again.
    let body = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(body["seq"], 0);
    assert_eq!(body["status"], "playing");
}

#[tokio::test]
async fn a_stranger_with_no_seat_is_told_how_to_get_one() {
    let s = Server::start("no-seat");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;

    let (status, body) = move_cell(&c, &s.base, KID, &m, 0).await;
    assert_eq!(status, 403, "{body}");
    let err = body["error"].as_str().unwrap();
    assert!(err.contains("you hold no seat"), "{err}");
    assert!(
        err.contains(&format!("/matches/{m}/join")),
        "name the call that takes a seat: {err}"
    );

    // And the same stranger cannot even read the match.
    let (status, _) = get(&c, &s.base, &format!("/matches/{m}"), Some(KID)).await;
    assert_eq!(status, 403, "a seat or authorship is what a view costs");
}

#[tokio::test]
async fn a_stale_expect_seq_answers_409_with_the_current_seq() {
    let s = Server::start("stale");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(move_cell(&c, &s.base, ALEX, &m, 0).await.0, 200);

    // Sam's screen still says seq 0.
    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/moves"),
        Some(SAM),
        &json!({ "move": "play", "args": { "cell": 3 }, "expect_seq": 0 }),
    )
    .await;
    assert_eq!(status, 409, "{body}");
    assert_eq!(body["seq"], 1, "the answer carries the seq to reload");
    assert!(
        body["error"].as_str().unwrap().contains("stale move"),
        "{body}"
    );

    // With the current seq the same move lands.
    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/moves"),
        Some(SAM),
        &json!({ "move": "play", "args": { "cell": 3 }, "expect_seq": 1 }),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["seq"], 2);
}

#[tokio::test]
async fn an_unknown_move_lists_the_moves_the_game_has() {
    let s = Server::start("unknown-move");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;

    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/moves"),
        Some(ALEX),
        &json!({ "move": "jump", "args": {} }),
    )
    .await;
    assert_eq!(status, 400, "{body}");
    let err = body["error"].as_str().unwrap();
    assert!(err.contains("unknown move \"jump\""), "{err}");
    assert!(err.contains("play"), "list the moves: {err}");
}

#[tokio::test]
async fn args_that_break_the_schema_name_the_field() {
    let s = Server::start("schema");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;

    // Past the maximum.
    let (status, body) = move_cell(&c, &s.base, ALEX, &m, 99).await;
    assert_eq!(status, 400, "{body}");
    let err = body["error"].as_str().unwrap();
    assert!(err.contains("do not match its schema"), "{err}");
    assert!(err.contains("/cell"), "name the instance path: {err}");

    // Missing the required member.
    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/moves"),
        Some(ALEX),
        &json!({ "move": "play", "args": { "row": 1 } }),
    )
    .await;
    assert_eq!(status, 400, "{body}");
    assert!(body["error"].as_str().unwrap().contains("cell"), "{body}");

    // An extra member the schema forbids.
    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/moves"),
        Some(ALEX),
        &json!({ "move": "play", "args": { "cell": 0, "where": "top" } }),
    )
    .await;
    assert_eq!(status, 400, "{body}");
    assert!(body["error"].as_str().unwrap().contains("where"), "{body}");

    // None of them moved the match.
    assert_eq!(view(&c, &s.base, ALEX, &m).await["seq"], 0);
}

#[tokio::test]
async fn not_your_turn_says_who_moves() {
    let s = Server::start("turn");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;

    let (status, body) = move_cell(&c, &s.base, SAM, &m, 0).await;
    assert_eq!(status, 403, "{body}");
    let err = body["error"].as_str().unwrap();
    assert!(err.contains("not your turn"), "{err}");
    assert!(
        err.contains("p0 (alex)"),
        "name the seat and who holds it: {err}"
    );
}

#[tokio::test]
async fn the_games_own_refusal_sentence_comes_back_verbatim() {
    let s = Server::start("invalid");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(move_cell(&c, &s.base, ALEX, &m, 4).await.0, 200);

    let (status, body) = move_cell(&c, &s.base, SAM, &m, 4).await;
    assert_eq!(status, 400, "{body}");
    assert_eq!(body["error"], "cell 4 already holds X: pick an empty cell");
    assert_eq!(
        view(&c, &s.base, ALEX, &m).await["seq"],
        1,
        "the refusal changed nothing"
    );
}

#[tokio::test]
async fn a_match_waits_in_the_lobby_until_every_seat_is_claimed() {
    let s = Server::start("lobby");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, status) = create_match(
        &c,
        &s.base,
        ALEX,
        &game,
        json!([{"kind": "human", "user_id": ALEX}, {"kind": "human"}]),
    )
    .await;
    assert_eq!(status, "lobby");

    let (status, body) = move_cell(&c, &s.base, ALEX, &m, 0).await;
    assert_eq!(status, 409, "{body}");
    assert!(
        body["error"].as_str().unwrap().contains("has not started"),
        "{body}"
    );

    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/join"),
        Some(SAM),
        &json!({ "seat": "p1", "name": "Sam" }),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], "playing");

    assert_eq!(move_cell(&c, &s.base, ALEX, &m, 0).await.0, 200);
    let body = view(&c, &s.base, SAM, &m).await;
    assert_eq!(body["view"]["you"], "p1");
    assert_eq!(body["view"]["public"]["board"][0], "X");
}

#[tokio::test]
async fn a_seat_is_free_yours_or_another_users() {
    let s = Server::start("seats");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, status) = create_match(
        &c,
        &s.base,
        ALEX,
        &game,
        json!([{"kind": "human"}, {"kind": "human"}]),
    )
    .await;
    assert_eq!(status, "lobby", "neither seat is claimed yet");

    let path = format!("/matches/{m}/join");
    let (status, body) = post(&c, &s.base, &path, Some(KID), &json!({ "seat": "p0" })).await;
    assert_eq!(status, 200, "{body}");

    let (status, body) = post(&c, &s.base, &path, Some(SAM), &json!({ "seat": "p0" })).await;
    assert_eq!(status, 409, "{body}");
    assert!(body["error"].as_str().unwrap().contains("taken"), "{body}");

    let (status, body) = post(&c, &s.base, &path, Some(SAM), &json!({ "seat": "p7" })).await;
    assert_eq!(status, 404, "{body}");
    let err = body["error"].as_str().unwrap();
    assert!(err.contains("p0, p1"), "list the seats: {err}");

    // The same seat claimed twice by the same user is not a conflict.
    let (status, body) = post(&c, &s.base, &path, Some(KID), &json!({ "seat": "p0" })).await;
    assert_eq!(status, 200, "{body}");

    let (status, body) = post(
        &c,
        &s.base,
        &path,
        Some(SAM),
        &json!({ "seat": "p1", "name": "Sam" }),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        body["status"], "playing",
        "the last open seat starts the match"
    );

    // And a join after the start is refused with a sentence that names the
    // way out, whatever seat is asked for.
    let (status, body) = post(&c, &s.base, &path, Some(KID), &json!({ "seat": "p1" })).await;
    assert_eq!(status, 409, "{body}");
    assert!(
        body["error"].as_str().unwrap().contains("new match"),
        "{body}"
    );
}

#[tokio::test]
async fn a_cpu_seat_is_played_by_the_games_bot() {
    let s = Server::start("cpu-seat");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, status) = create_match(
        &c,
        &s.base,
        ALEX,
        &game,
        json!([{"kind": "human"}, {"kind": "cpu", "level": 2}]),
    )
    .await;
    assert_eq!(status, "lobby", "the human seat is still open");

    let path = format!("/matches/{m}/join");
    let (status, body) = post(&c, &s.base, &path, Some(KID), &json!({ "seat": "p1" })).await;
    assert_eq!(status, 400, "{body}");
    assert!(
        body["error"].as_str().unwrap().contains("computer seat"),
        "{body}"
    );

    let (status, body) = post(&c, &s.base, &path, Some(SAM), &json!({ "seat": "p0" })).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], "playing");

    // Sam's seat opened the match: the bot answers the first human move.
    assert_eq!(move_cell(&c, &s.base, SAM, &m, 0).await.0, 200);
    let body = view(&c, &s.base, SAM, &m).await;
    assert_eq!(body["seq"], 2, "the cpu seat took its own turn");
    assert_eq!(
        body["view"]["public"]["board"][1], "O",
        "the bot played the first free cell"
    );
    assert_eq!(
        body["view"]["public"]["turn"], "p0",
        "and handed the turn back"
    );
    let (_, seats) = get(&c, &s.base, &format!("/matches/{m}"), Some(SAM)).await;
    assert_eq!(
        seats["seats"][1]["online"], true,
        "a cpu seat is always online"
    );
    assert_eq!(seats["seats"][1]["name"], "Computer");
}

#[tokio::test]
async fn resigning_hands_the_win_to_the_other_seat() {
    let s = Server::start("resign");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(move_cell(&c, &s.base, ALEX, &m, 0).await.0, 200);

    let (status, body) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/resign"),
        Some(SAM),
        &json!({}),
    )
    .await;
    assert_eq!(status, 200, "{body}");

    let body = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(body["status"], "over");
    assert_eq!(body["view"]["public"]["winner"], "p0");

    // A finished match refuses moves and a second resignation.
    let (status, body) = move_cell(&c, &s.base, ALEX, &m, 1).await;
    assert_eq!(status, 409, "{body}");
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("the match is over"),
        "{body}"
    );
    let (status, _) = post(
        &c,
        &s.base,
        &format!("/matches/{m}/resign"),
        Some(SAM),
        &json!({}),
    )
    .await;
    assert_eq!(status, 409);
}

#[tokio::test]
async fn the_move_log_hides_args_until_the_match_is_over() {
    let s = Server::start("log");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    let cells = [(ALEX, 0), (SAM, 3), (ALEX, 1), (SAM, 4), (ALEX, 2)];
    for (n, (user, cell)) in cells.iter().enumerate() {
        assert_eq!(
            move_cell(&c, &s.base, user, &m, *cell).await.0,
            200,
            "cell {cell}"
        );
        if n == 1 {
            // Mid-match: the log says a move happened but not what it was.
            let (_, body) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(ALEX)).await;
            assert_eq!(body["status"], "playing");
            let rows = body["moves"].as_array().unwrap();
            assert_eq!(rows.len(), 2);
            assert_eq!(
                rows[0]["args"],
                Value::Null,
                "args stay in the store until the match is over"
            );
            assert_eq!(rows[0]["move"], "play");
        }
    }

    let (status, body) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(ALEX)).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["status"], "over");
    let moves = body["moves"].as_array().unwrap();
    assert_eq!(moves.len(), 5);
    assert_eq!(
        moves[0]["args"]["cell"], 0,
        "a finished match reads its whole history"
    );
    assert_eq!(moves[4]["player"], "p0");
}

#[tokio::test]
async fn a_match_keeps_the_version_it_started_on() {
    let s = Server::start("pinned");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;

    // A new version of the same game, with different rules text.
    let v2 = TIC_TAC_TOE.replace("'Tic tac toe'", "'Tic tac toe II'");
    let (status, body) = post(
        &c,
        &s.base,
        &format!("/games/{game}/versions"),
        Some(ALEX),
        &json!({ "rules_js": v2, "note": "second cut" }),
    )
    .await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(body["version"], 2);

    assert_eq!(move_cell(&c, &s.base, ALEX, &m, 0).await.0, 200);
    let body = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(
        body["version"], 1,
        "a match never changes its rules mid-flight"
    );
    assert_eq!(body["view"]["public"]["board"][0], "X");

    // Only the author may add a version.
    let (status, body) = post(
        &c,
        &s.base,
        &format!("/games/{game}/versions"),
        Some(SAM),
        &json!({ "rules_js": v2 }),
    )
    .await;
    assert_eq!(status, 403, "{body}");
    assert!(
        body["error"].as_str().unwrap().contains("only the author"),
        "{body}"
    );
}

#[tokio::test]
async fn the_seat_view_is_the_only_thing_a_stranger_ever_sees() {
    let s = Server::start("read-scope");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(move_cell(&c, &s.base, ALEX, &m, 0).await.0, 200);

    // The author of the game may read the match; the read carries no
    // `hidden` member and no other seat's secret.
    let body = view(&c, &s.base, ALEX, &m).await;
    let wire = body.to_string();
    assert!(!wire.contains("hidden"), "{wire}");
    assert_eq!(body["view"]["you"], "p0");
    // A read of the game file is for its author alone.
    let (status, _) = get(&c, &s.base, &format!("/games/{game}"), Some(SAM)).await;
    assert_eq!(status, 403);
    let (status, body) = get(&c, &s.base, &format!("/games/{game}"), Some(ALEX)).await;
    assert_eq!(status, 200, "{body}");
    assert!(body["rules_js"].as_str().unwrap().contains("Tic tac toe"));
}
