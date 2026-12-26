//! How long the chess bot's search takes, level by level.
//!
//! The sandbox gives a `bot` call two seconds and a 32 MB heap, so the
//! search level a template may offer is a measured fact, not a taste. This
//! runs `lib.chessAI.ai` on twenty midgame positions at every level the
//! library has, once per position, in the same sandbox a match runs in, and
//! prints the table `templates/chess/rules.js` picks its cap from.
//!
//! The positions are real: each one came out of a bot game played from one
//! of four openings, ten with white to move and ten with black. The timing
//! is the whole sandbox call, so it includes parsing the 99 KB bundle -
//! which is what a match pays per bot move too.
//!
//! Levels above the shipped cap are measured as well. A call that runs past
//! the deadline is not a failure here: it is the reason the cap is where it
//! is, and it is counted.

use std::time::Instant;

use games::engine::{Call, Engine, SLOW_DEADLINE};
use games::rng::derive;
use serde_json::{json, Value};

mod templates_self_test;
use templates_self_test::{meta, setup, CHESS};

/// Twenty midgame positions, four openings, ten to move per colour.
const FENS: [&str; 20] = [
    "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R b KQkq - 3 3",
    "r1bqk2r/pppp1ppp/2n2n2/1N6/3pP3/5N2/PPPK1PPP/R2Q1B1R b kq - 0 7",
    "r1bq2kr/pppp1ppp/2n5/1N6/3p4/5N2/PPP2QPP/RK3B1R b - - 2 11",
    "r5k1/ppp2ppr/2n1bq2/3p4/3N4/5N2/PPP2QPP/RK1R4 b - - 0 15",
    "Q5k1/1ppr1p1r/4bqp1/3p4/8/5N2/PPPR2PP/RK6 b - - 1 19",
    "r1bqkbnr/ppp2ppp/2n1p3/3p4/Q1PP4/8/PP2PPPP/RNB1KBNR w KQkq - 2 4",
    "r1bqk2r/ppp2ppp/2n2n2/3p4/Q2P4/2P2N2/P3PPPP/R1B1KB1R w KQkq - 2 8",
    "r2qk2r/ppp2ppp/2n5/3p1b2/n2P4/B4N2/P3PPPP/K2R1B1R w kq - 0 12",
    "r3k2r/ppp2ppp/2n5/3q1b2/3Pn3/B2B1N2/P4PPP/K6R w kq - 0 16",
    "4kr2/pppr1ppp/2n5/3q4/3Pb3/2B2N2/P4PPP/K3R3 w - - 6 20",
    "rnbqkbnr/pp2pppp/3p4/1Bp5/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 1 3",
    "r2qkb1r/p3pppp/2ppbn2/2p5/3PP3/2N2N2/PPP2PPP/R1BQ1RK1 b kq - 0 7",
    "2rqkb1r/4pppp/2ppbn2/8/3QPB2/2N2N2/PPP2PPP/R4RK1 b k - 2 11",
    "4kb1r/2qrpppp/2ppb3/8/3QPBn1/2N2N1P/PPPR1PP1/3R2K1 b k - 0 15",
    "4kb2/2qrpp1r/2ppb1pp/8/3QP3/2N1BN1P/PPPRR1P1/6K1 b - - 1 19",
    "r1bqkb1r/pppp1ppp/2n1pn2/8/2PP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 2 4",
    "r1bq2k1/pppprppp/2nbpn2/8/2PPP3/2NBBN2/PP3PPP/R2QK2R w KQ - 5 8",
    "r1bq2k1/pppprp1p/2n1pnp1/2P5/3PP3/2NBBN2/PP3PP1/R2Q1RK1 w - - 3 12",
    "r1bq2k1/pppprp1p/2n1pnp1/2P5/3PP3/2NBBN2/PPR1RPP1/3Q2K1 w - - 11 16",
    "r1bq2k1/pppprp1p/2n1pnp1/2P5/3PP3/PPNBBN2/2QRRPP1/6K1 w - - 1 20",
];

/// Every level the library answers to.
const LEVELS: [u32; 5] = [1, 2, 3, 4, 5];

/// The transposition table the template passes: the library's own size for
/// level 4 is 8 MB and for level 5 is 20 MB, which does not fit a 32 MB heap
/// that already holds the bundle.
const TT_MB: f64 = 0.5;

#[test]
fn the_bot_search_fits_the_deadline_up_to_the_cap_it_ships() {
    let declared = declared_cap();
    let mut table = String::new();
    let mut fits: Vec<u32> = Vec::new();

    table.push_str(&format!(
        "{:>5} {:>8} {:>8} {:>8} {:>10}\n",
        "level", "p50", "p95", "max", "over 2 s"
    ));
    for level in LEVELS {
        let mut ms: Vec<f64> = Vec::with_capacity(FENS.len());
        let mut misses = 0;
        for fen in FENS {
            match search(fen, level) {
                Ok(found) => ms.push(found.0),
                Err(_) => misses += 1,
            }
        }
        assert!(
            !ms.is_empty(),
            "level {level}: every position failed, the search is broken"
        );
        ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let p50 = ms[ms.len() / 2];
        // The 95th percentile of twenty samples is the second worst of them.
        let p95 = ms[(ms.len() * 95).div_ceil(100) - 1];
        let max = ms[ms.len() - 1];
        if misses == 0 && p95 < SLOW_DEADLINE.as_secs_f64() * 1000.0 {
            fits.push(level);
        }
        table.push_str(&format!(
            "{:>5} {:>7.0}ms {:>7.0}ms {:>7.0}ms {:>7}/{:<2}\n",
            level,
            p50,
            p95,
            max,
            misses,
            FENS.len()
        ));
    }
    print!("chess bot search, {TT_MB} MB table, debug profile, one sandbox call each\n{table}");

    let highest = *fits.last().expect("level 1 has to fit");
    assert!(
        fits.contains(&declared),
        "the rules ship BOT_LEVEL_MAX {declared}, but the levels that fit the \
         2 s deadline are {fits:?}: change templates/chess/rules.js and this table"
    );
    assert!(
        declared == highest,
        "the cap should be the highest level that fits: {fits:?} fits, the rules say {declared}"
    );
}

/// What `templates/chess/rules.js` says the cap is.
fn declared_cap() -> u32 {
    let state = setup(CHESS, 2, &json!({}));
    let declared = state["public"]["bot_levels"].as_u64().expect("bot_levels");
    assert!(
        (1..=5).contains(&declared),
        "the library has five levels; the template declares {declared}"
    );
    // The cap is part of the shape a client reads before it offers a level.
    assert!(
        meta(CHESS)["options"].is_object(),
        "the shape still carries its options"
    );
    declared as u32
}

/// One search, timed the way the service times it: the whole call.
fn search(fen: &str, level: u32) -> Result<(f64, String, String), String> {
    let source = format!(
        r#"
const game = {{
  name: 'Bot latency',
  players: {{ min: 1, max: 1 }},
  setup: function () {{
    var out = lib.chessAI.ai({fen:?}, {{ level: {level}, play: false, ttSizeMB: {tt_mb} }});
    var from = Object.keys(out.move)[0];
    return {{ public: {{ from: from, to: out.move[from] }} }};
  }},
  active: function () {{ return []; }},
  moves: {{}}
}};
"#,
        fen = fen,
        level = level,
        tt_mb = TT_MB,
    );
    let started = Instant::now();
    let out = Engine::new().call(
        &source,
        derive(7, -1, "latency"),
        SLOW_DEADLINE,
        Call::Setup {
            players: &["p0".to_owned()],
            options: &json!({}),
        },
    );
    let elapsed = started.elapsed();
    match out {
        Ok(state) => {
            let public: &Value = &state["public"];
            let from = public["from"].as_str().unwrap_or("");
            let to = public["to"].as_str().unwrap_or("");
            assert!(
                is_square(from) && is_square(to),
                "level {level} on {fen} returned {from}->{to}, which is not a pair of squares"
            );
            Ok((
                elapsed.as_secs_f64() * 1000.0,
                from.to_owned(),
                to.to_owned(),
            ))
        }
        Err(e) => Err(e.action_message()),
    }
}

fn is_square(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 2 && b[0].is_ascii_alphabetic() && b[1].is_ascii_digit()
}
