//! Tic-tac-toe end to end over HTTP: two scripted clients, a cpu seat, and
//! the stream that carries the match to its end.

mod common;

use std::time::Duration;

use common::*;
use serde_json::{json, Value};

#[tokio::test]
async fn two_scripted_clients_play_a_game_to_the_end() {
    let s = Server::start("ttt-e2e");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, status) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(status, "playing");

    // Alex takes the top row, Sam the middle, one cell at a time.
    let script = [(ALEX, 0), (SAM, 3), (ALEX, 1), (SAM, 4), (ALEX, 2)];
    for (n, (user, cell)) in script.iter().enumerate() {
        let (status, body) = move_cell(&c, &s.base, user, &m, *cell).await;
        assert_eq!(status, 200, "move {n}: {body}");
        assert_eq!(body["seq"], (n as i64) + 1);
    }

    let body = view(&c, &s.base, SAM, &m).await;
    assert_eq!(body["status"], "over");
    assert_eq!(body["seq"], 5);
    let p = &body["view"]["public"];
    assert_eq!(
        p["board"],
        json!(["X", "X", "X", "O", "O", null, null, null, null])
    );
    assert_eq!(p["winner"], "p0");
    assert_eq!(p["over"], true);
    assert_eq!(p["line"], json!([0, 1, 2]));
    // Sam's own view says who Sam is, and nothing else about Sam.
    assert_eq!(body["view"]["you"], "p1");

    // The log is the whole match, in order, with both seats in it.
    let (_, log) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(SAM)).await;
    let rows = log["moves"].as_array().unwrap();
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[4]["player"], "p0");
    assert_eq!(rows[4]["args"]["cell"], 2);
}

#[tokio::test]
async fn a_human_plays_the_cpu_seat_to_the_end() {
    let s = Server::start("ttt-bot");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, status) = create_match(
        &c,
        &s.base,
        ALEX,
        &game,
        json!([{"kind": "human", "user_id": ALEX}, {"kind": "cpu", "level": 3}]),
    )
    .await;
    assert_eq!(
        status, "playing",
        "a match whose seats are all filled starts at once"
    );

    // The bot takes the first free cell, so X builds the 2-4-6 diagonal.
    for cell in [0, 2, 4, 6] {
        let (status, body) = move_cell(&c, &s.base, ALEX, &m, cell).await;
        assert_eq!(status, 200, "cell {cell}: {body}");
    }

    let body = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(body["status"], "over");
    assert_eq!(body["seq"], 7, "four human moves and three bot moves");
    assert_eq!(body["view"]["public"]["winner"], "p0");
    let (_, log) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(ALEX)).await;
    let rows = log["moves"].as_array().unwrap();
    assert_eq!(
        rows.iter().filter(|r| r["player"] == "p1").count(),
        3,
        "the cpu seat logged its own moves"
    );
    assert_eq!(rows[1]["player"], "p1");
    assert_eq!(rows[1]["move"], "play");
}

#[tokio::test]
async fn the_stream_carries_seats_then_a_view_per_seq_then_over() {
    let s = Server::start("ttt-sse");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;

    let mut stream = Sse::open(&c, &s.base, &m, ALEX).await;
    stream
        .drain(Duration::from_millis(200), Duration::from_secs(2))
        .await;
    let frames = stream.frames();
    assert!(
        frames.iter().any(|(e, _)| e == "seats"),
        "the seats come first: {:?}",
        stream.raw
    );
    assert_eq!(
        frames.iter().filter(|(e, _)| e == "view").count(),
        1,
        "one view, at seq 0"
    );
    let first = frames.iter().find(|(e, _)| e == "view").unwrap().1.clone();
    assert_eq!(first["seq"], 0);
    assert_eq!(first["view"]["you"], "p0");
    assert_eq!(first["view"]["public"]["board"][0], Value::Null);

    for (user, cell) in [(ALEX, 0), (SAM, 3), (ALEX, 1), (SAM, 4), (ALEX, 2)] {
        assert_eq!(move_cell(&c, &s.base, user, &m, cell).await.0, 200);
        stream
            .drain(Duration::from_millis(200), Duration::from_secs(2))
            .await;
    }

    let seqs: Vec<i64> = stream
        .frames()
        .iter()
        .filter(|(e, _)| e == "view")
        .map(|(_, d)| d["seq"].as_i64().unwrap())
        .collect();
    assert_eq!(seqs, vec![0, 1, 2, 3, 4, 5], "one frame per committed seq");
    let over = stream
        .frames()
        .iter()
        .find(|(e, _)| e == "over")
        .expect("the over frame arrives")
        .1
        .clone();
    assert_eq!(over["winner"], "p0");
    assert_eq!(over["seq"], 5);

    // The stream closes after `over`: a second drain reads nothing new.
    let before = stream.raw.len();
    stream
        .drain(Duration::from_millis(300), Duration::from_secs(2))
        .await;
    assert_eq!(stream.raw.len(), before, "the stream ended with the match");
}

#[tokio::test]
async fn a_draw_is_a_result_too() {
    let s = Server::start("ttt-draw");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Tic tac toe", TIC_TAC_TOE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    // X: 0,2,3,7,8   O: 1,4,5,6 — the board fills with no line.
    let script = [
        (ALEX, 0),
        (SAM, 1),
        (ALEX, 2),
        (SAM, 4),
        (ALEX, 3),
        (SAM, 5),
        (ALEX, 7),
        (SAM, 6),
        (ALEX, 8),
    ];
    for (user, cell) in script {
        assert_eq!(
            move_cell(&c, &s.base, user, &m, cell).await.0,
            200,
            "cell {cell}"
        );
    }
    let body = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(body["status"], "over");
    assert_eq!(body["view"]["public"]["winner"], "draw");
    // Nobody may move in a drawn match, and the server says so once.
    let (status, body) = move_cell(&c, &s.base, ALEX, &m, 5).await;
    assert_eq!(status, 409, "{body}");
}
