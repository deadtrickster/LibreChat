//! Sea battle end to end: two scripted clients place, shoot and finish a
//! match, and the game's own placement and shooting rules reach the caller
//! as sentences.

mod common;

use std::time::Duration;

use common::*;
use serde_json::{json, Value};

pub const LENGTHS: [i64; 5] = [4, 3, 3, 2, 2];

/// Ship `i` on row `i`, starting at column 0, pointing east.
pub fn standard_layout() -> Vec<(i64, i64, &'static str)> {
    (0..5).map(|i| (i as i64, 0, "h")).collect()
}

/// Sam's fleet, in cells Alex's never occupies, for the leak test.
pub fn far_layout() -> Vec<(i64, i64, &'static str)> {
    vec![
        (7, 0, "h"),
        (6, 4, "h"),
        (5, 4, "h"),
        (7, 4, "h"),
        (6, 0, "h"),
    ]
}

pub fn fleet_cells(layout: &[(i64, i64, &str)]) -> Vec<[i64; 2]> {
    layout
        .iter()
        .enumerate()
        .flat_map(|(i, (row, col, dir))| {
            (0..LENGTHS[i]).map(move |k| {
                [
                    if *dir == "v" { row + k } else { *row },
                    if *dir == "h" { col + k } else { *col },
                ]
            })
        })
        .collect()
}

/// One placement: ship `ship` at (row, col), lying "h" or "v".
pub async fn place(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    m: &str,
    ship: i64,
    at: (i64, i64, &str),
) -> (u16, Value) {
    let (row, col, dir) = at;
    post(
        c,
        base,
        &format!("/matches/{m}/moves"),
        Some(user),
        &json!({ "move": "place", "args": { "ship": ship, "row": row, "col": col, "dir": dir } }),
    )
    .await
}

pub async fn place_fleet(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    m: &str,
    layout: &[(i64, i64, &str)],
) {
    for (i, at) in layout.iter().enumerate() {
        let (status, body) = place(c, base, user, m, i as i64, *at).await;
        assert_eq!(
            status, 200,
            "place ship {i} at row {} col {} {}: {body}",
            at.0, at.1, at.2
        );
    }
}

pub async fn fire(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    m: &str,
    row: i64,
    col: i64,
) -> (u16, Value) {
    post(
        c,
        base,
        &format!("/matches/{m}/moves"),
        Some(user),
        &json!({ "move": "fire", "args": { "row": row, "col": col } }),
    )
    .await
}

#[tokio::test]
async fn two_scripted_clients_finish_a_sea_battle() {
    let s = Server::start("sb-e2e");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Sea battle", SEA_BATTLE).await;
    let (m, status) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    assert_eq!(status, "playing");

    let open = view(&c, &s.base, ALEX, &m).await;
    let p = &open["view"]["public"];
    assert_eq!(p["size"], 8);
    assert_eq!(p["phase"], "place");
    assert_eq!(p["ships_left"]["p0"], 5);
    assert_eq!(p["ships_left"]["p1"], 5);
    assert_eq!(
        open["view"]["secret"],
        json!({ "fleet": [null, null, null, null, null] })
    );
    let first = p["first"]
        .as_str()
        .expect("the coin was flipped")
        .to_owned();
    assert!(first == "p0" || first == "p1", "{first}");

    place_fleet(&c, &s.base, ALEX, &m, &standard_layout()).await;
    place_fleet(&c, &s.base, SAM, &m, &standard_layout()).await;

    let mid = view(&c, &s.base, ALEX, &m).await;
    assert_eq!(mid["seq"], 10);
    assert_eq!(mid["view"]["public"]["phase"], "battle");
    assert_eq!(
        mid["view"]["public"]["turn"], first,
        "the seeded coin opens the battle"
    );
    // Alex still sees only Alex's own fleet.
    assert_eq!(mid["view"]["secret"]["fleet"].as_array().unwrap().len(), 5);

    // Mid-match the log names the moves but hides their arguments: a
    // placement is a secret until the match is over.
    let (_, log) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(SAM)).await;
    let rows = log["moves"].as_array().unwrap();
    assert_eq!(rows.len(), 10);
    assert!(rows.iter().all(|r| r["args"] == Value::Null), "{rows:?}");

    // The opening seat sweeps the fleet it was placed next to: every shot
    // hits, so the shooter never gives the turn away.
    let shooter = if first == "p0" { ALEX } else { SAM };
    let target_cells = fleet_cells(&standard_layout());
    assert_eq!(target_cells.len(), 14);
    for (n, cell) in target_cells.iter().enumerate() {
        let (status, body) = fire(&c, &s.base, shooter, &m, cell[0], cell[1]).await;
        assert_eq!(status, 200, "shot {n} at {:?}: {body}", cell);
    }

    let done = view(&c, &s.base, SAM, &m).await;
    assert_eq!(done["status"], "over");
    assert_eq!(done["seq"], 24, "ten placements and fourteen shots");
    assert_eq!(done["view"]["public"]["winner"], first);
    assert_eq!(done["view"]["public"]["over"], true);
    let sunk = &done["view"]["public"]["sunk"][first];
    assert_eq!(
        sunk.as_array().unwrap().len(),
        5,
        "every ship is reported sunk"
    );

    // After the match, the same log reads the whole story.
    let (_, log) = get(&c, &s.base, &format!("/matches/{m}/log"), Some(SAM)).await;
    let rows = log["moves"].as_array().unwrap();
    assert_eq!(rows.len(), 24);
    assert_eq!(rows[0]["move"], "place");
    assert_eq!(rows[0]["args"]["ship"], 0);
    assert_eq!(rows[0]["args"]["dir"], "h");
    assert_eq!(rows[10]["args"]["row"], 0);
}

#[tokio::test]
async fn a_miss_passes_the_turn_and_a_second_shot_at_the_same_cell_is_refused() {
    let s = Server::start("sb-miss");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Sea battle", SEA_BATTLE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;
    place_fleet(&c, &s.base, ALEX, &m, &standard_layout()).await;
    place_fleet(&c, &s.base, SAM, &m, &standard_layout()).await;
    let first = view(&c, &s.base, ALEX, &m).await["view"]["public"]["turn"]
        .as_str()
        .unwrap()
        .to_owned();
    let (a, b) = if first == "p0" {
        (ALEX, SAM)
    } else {
        (SAM, ALEX)
    };

    // Row 7 is open water for both fleets in this layout.
    let (status, _) = fire(&c, &s.base, a, &m, 7, 7).await;
    assert_eq!(status, 200);
    let body = view(&c, &s.base, a, &m).await;
    assert_eq!(
        body["view"]["public"]["turn"],
        other(first.as_str()),
        "a miss hands the shot over"
    );

    let (status, _) = fire(&c, &s.base, b, &m, 7, 7).await;
    assert_eq!(status, 200, "each seat keeps its own shot list");
    assert_eq!(
        view(&c, &s.base, b, &m).await["view"]["public"]["turn"],
        first
    );

    let (status, body) = fire(&c, &s.base, a, &m, 7, 7).await;
    assert_eq!(status, 400, "{body}");
    assert_eq!(
        body["error"],
        "you already fired at row 7, col 7: pick water you have not shot"
    );
}

#[tokio::test]
async fn the_placing_rules_come_back_as_sentences() {
    let s = Server::start("sb-place");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Sea battle", SEA_BATTLE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;

    // Off the board.
    let (status, body) = place(&c, &s.base, ALEX, &m, 0, (0, 6, "h")).await;
    assert_eq!(status, 400, "{body}");
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("runs off the 8x8 board"),
        "{body}"
    );

    // A ship already in the water.
    assert_eq!(place(&c, &s.base, ALEX, &m, 0, (0, 0, "h")).await.0, 200);
    let (status, body) = place(&c, &s.base, ALEX, &m, 0, (4, 4, "v")).await;
    assert_eq!(status, 400, "{body}");
    assert!(
        body["error"].as_str().unwrap().contains("already placed"),
        "{body}"
    );

    // Overlapping own fleet.
    let (status, body) = place(&c, &s.base, ALEX, &m, 1, (0, 1, "h")).await;
    assert_eq!(status, 400, "{body}");
    assert!(
        body["error"].as_str().unwrap().contains("overlaps ship 0"),
        "{body}"
    );

    // Shooting before the fleet is afoot.
    let (status, body) = fire(&c, &s.base, ALEX, &m, 5, 5).await;
    assert_eq!(status, 400, "{body}");
    assert!(
        body["error"]
            .as_str()
            .unwrap()
            .contains("place your 5 ships first"),
        "{body}"
    );

    // A ship index the schema bounds refuses before the game is asked. The
    // template admits ten ships, so index 10 is the first one out of range.
    let (status, body) = place(&c, &s.base, ALEX, &m, 10, (0, 0, "h")).await;
    assert_eq!(status, 400, "{body}");
    assert!(body["error"].as_str().unwrap().contains("/ship"), "{body}");

    assert_eq!(
        view(&c, &s.base, ALEX, &m).await["seq"],
        1,
        "only the good placement landed"
    );
}

fn other(player: &str) -> &'static str {
    if player == "p0" {
        "p1"
    } else {
        "p0"
    }
}

fn has_cell(text: &str, cell: [i64; 2]) -> bool {
    text.contains(&format!("[{},{}]", cell[0], cell[1]))
}

/// The structural leak test: everything that crossed the wire to one seat,
/// minus that seat's own `secret`, must not name a single cell of the other
/// seat's fleet - until the moment a ship is sunk and the game itself puts
/// that ship's cells in public.
#[tokio::test]
async fn a_seat_never_hears_the_other_seats_fleet() {
    let s = Server::start("sb-leak");
    let c = client();
    let game = create_game(&c, &s.base, ALEX, "Sea battle", SEA_BATTLE).await;
    let (m, _) = create_match(&c, &s.base, ALEX, &game, two_humans()).await;

    // Sam is listening before a single ship is in the water.
    let mut stream = Sse::open(&c, &s.base, &m, SAM).await;
    stream
        .drain(Duration::from_millis(200), Duration::from_secs(2))
        .await;

    // Sam places where Alex never does, so any of Alex's cells on Sam's
    // wire is unambiguous.
    place_fleet(&c, &s.base, SAM, &m, &far_layout()).await;
    let alex_fleet = fleet_cells(&standard_layout());
    place_fleet(&c, &s.base, ALEX, &m, &standard_layout()).await;
    stream
        .drain(Duration::from_millis(200), Duration::from_secs(2))
        .await;

    let views = stream.public_frames();
    assert!(
        views.len() >= 2,
        "Sam's stream carried the match: {:?}",
        stream.raw
    );
    assert_eq!(
        views.last().unwrap()["seq"],
        10,
        "the stream kept up with the ten placements"
    );
    for v in &views {
        let text = v.to_string();
        for cell in &alex_fleet {
            assert!(
                !has_cell(&text, *cell),
                "Alex's cell {cell:?} reached Sam's wire: {text}"
            );
        }
        assert!(
            !text.contains("fleet"),
            "a fleet member crossed the wire: {text}"
        );
    }
    assert!(
        !stream.raw.contains("hidden"),
        "the hidden member never leaves the process"
    );

    // The strip is real and the stream is real: Sam's own fleet does arrive.
    let own = stream
        .frames()
        .iter()
        .filter(|(e, _)| e == "view")
        .map(|(_, d)| d["view"]["secret"].clone())
        .next_back()
        .unwrap();
    let sam_cells = fleet_cells(&far_layout());
    let own_text = own.to_string();
    for cell in &sam_cells {
        assert!(
            has_cell(&own_text, *cell),
            "Sam's own secret must reach Sam: {own_text}"
        );
    }

    // The coin may have handed Alex the opening shot, and Sam's sink needs
    // the turn: one shell into open water passes it over. (7,7) is water
    // for both fleets in these layouts.
    if view(&c, &s.base, SAM, &m).await["view"]["public"]["turn"] == "p0" {
        let (status, body) = fire(&c, &s.base, ALEX, &m, 7, 7).await;
        assert_eq!(status, 200, "{body}");
        stream
            .drain(Duration::from_millis(200), Duration::from_secs(2))
            .await;
        for v in stream.public_frames() {
            let text = v.to_string();
            for cell in &alex_fleet {
                assert!(
                    !has_cell(&text, *cell),
                    "a shot into water told Sam where Alex's ships are: {cell:?} -> {text}"
                );
            }
        }
    }

    // Sam's shots become public as shots - that is the game. What must stay
    // private is every cell Sam has not shot: ships 1 to 4 of Alex's fleet.
    let afloat = &alex_fleet[4..];
    for cell in [[0, 0], [0, 1], [0, 2]] {
        let (status, body) = fire(&c, &s.base, SAM, &m, cell[0], cell[1]).await;
        assert_eq!(status, 200, "{cell:?}: {body}");
        stream
            .drain(Duration::from_millis(200), Duration::from_secs(2))
            .await;
        let frame = stream.public_frames().last().unwrap().clone();
        assert_eq!(
            frame["view"]["public"]["sunk"]["p1"],
            json!([]),
            "nothing is sunk yet, so no hull is public"
        );
        let text = frame.to_string();
        for alex_cell in afloat {
            assert!(
                !has_cell(&text, *alex_cell),
                "a cell of a ship still afloat reached Sam: {alex_cell:?} -> {text}"
            );
        }
    }

    let (status, body) = fire(&c, &s.base, SAM, &m, 0, 3).await;
    assert_eq!(status, 200, "{body}");
    stream
        .drain(Duration::from_millis(200), Duration::from_secs(2))
        .await;
    let frame = stream.public_frames().last().unwrap().clone();
    assert_eq!(
        frame["view"]["public"]["sunk"]["p1"],
        json!([{ "ship": 0, "cells": [[0, 0], [0, 1], [0, 2], [0, 3]] }]),
        "the sunk ship is public at the sink"
    );

    // And the ships still afloat stay invisible in every frame Sam has ever
    // received, to the end of the match.
    let text = stream
        .public_frames()
        .iter()
        .map(|v| v.to_string())
        .collect::<Vec<String>>()
        .join("\n");
    for cell in afloat {
        assert!(
            !has_cell(&text, *cell),
            "a cell of a ship that was never sunk reached Sam: {cell:?}"
        );
    }
}
