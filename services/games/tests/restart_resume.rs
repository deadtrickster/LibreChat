//! A restart must not cost a match: the snapshot at `seq` and the log come
//! back from the same database file, and play continues from there.

mod common;

use std::time::Duration;

use common::*;
use serde_json::json;

#[tokio::test]
async fn a_kill_and_restart_resumes_at_the_same_seq() {
    let s = Server::start("restart");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(move_cell(&c, &s.base, ALEX, &m, 0).await.0, 200);
    assert_eq!(move_cell(&c, &s.base, SAM, &m, 3).await.0, 200);

    let before = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(before["seq"], 2);
    let board_before = before["view"]["public"]["board"].clone();
    assert_eq!(
        board_before,
        json!(["X", null, null, "O", null, null, null, null, null])
    );

    // The process goes away the way a container does.
    let db = s.db_path();
    let s = s.restart();
    assert!(db.exists(), "the same database file is what came back");

    let after = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(after["seq"], before["seq"], "the match resumes at its seq");
    assert_eq!(after["status"], "playing");
    assert_eq!(after["game_id"], before["game_id"]);
    assert_eq!(after["version"], before["version"]);
    assert_eq!(after["view"]["public"]["board"], board_before);
    assert_eq!(after["view"]["you"], "p0", "the seats are still claimed");

    // The log survived with it, in order.
    let (_, log) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(ALEX)).await;
    assert_eq!(log["seq"], 2);
    let rows = log["moves"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["player"], "p0");
    assert_eq!(rows[1]["player"], "p1");

    // A stream opened against the restarted service starts from the current
    // seq, not from zero.
    let mut stream = Sse::open(&c, &s.base, &m, SAM).await;
    stream
        .drain(Duration::from_millis(200), Duration::from_secs(2))
        .await;
    let first_view = stream
        .frames()
        .iter()
        .find(|(e, _)| e == "view")
        .expect("a view frame")
        .1
        .clone();
    assert_eq!(first_view["seq"], 2);
    assert_eq!(first_view["view"]["public"]["board"], board_before);

    // And the match is still playable: Alex finishes the top row.
    for (user, cell) in [(ALEX, 1), (SAM, 4), (ALEX, 2)] {
        let (status, body) = move_cell(&c, &s.base, user, &m, cell).await;
        assert_eq!(status, 200, "cell {cell}: {body}");
    }
    let done = view(&c, &s.base, SAM, &m).await;
    assert_eq!(done["seq"], 5);
    assert_eq!(done["status"], "over");
    assert_eq!(done["view"]["public"]["winner"], "p0");

    stream
        .drain(Duration::from_millis(300), Duration::from_secs(2))
        .await;
    let frames = stream.frames();
    let over = frames
        .iter()
        .find(|(e, _)| e == "over")
        .expect("the over frame reaches the reconnected stream");
    assert_eq!(over.1["winner"], "p0");
    assert_eq!(over.1["seq"], 5);
}

#[tokio::test]
async fn a_second_service_on_the_same_database_sees_the_same_matches() {
    let s = Server::start("restart-two");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(move_cell(&c, &s.base, ALEX, &m, 4).await.0, 200);

    // A fresh process on the same file reads the same match and keeps the
    // version cache honest: the rules come from the store, not from memory.
    let dir = s.dir.clone();
    let s2 = Server::spawn_in(dir);
    let body = view(&c, &s2.base, SAM, &m).await;
    assert_eq!(body["seq"], 1);
    assert_eq!(body["view"]["public"]["board"][4], "X");
    assert_eq!(move_cell(&c, &s2.base, SAM, &m, 0).await.0, 200);
    assert_eq!(
        view(&c, &s.base, ALEX, &m).await["seq"],
        2,
        "both processes read the one store"
    );
}
