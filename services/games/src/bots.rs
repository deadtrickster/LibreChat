//! Bots: the cpu seats move through the same content checks a human does.
//!
//! After every committed move (and at match start, in case the game opens
//! on a cpu seat), while `active` names a cpu seat the game's `bot()` is
//! asked for a move; the answer is schema-checked, run and shape-checked
//! like any other and committed with its own `seq`. A bot that crashes,
//! times out or answers illegally does not fail the human move that
//! triggered it: the error is logged and the bot passes, leaving the
//! match waiting (a person can always resign).
//!
//! A batch of bot moves is bounded. When it fills up while a cpu seat still
//! holds the move, no person is waiting behind it, so the match is handed to
//! `spawn_continuation` and plays itself out off the request, under the same
//! per-match queue.

use std::sync::Arc;

use serde_json::Value;

use crate::engine::{Call, MOVE_DEADLINE, SLOW_DEADLINE, STATE_LIMIT_BYTES};
use crate::error::EngineError;
use crate::http::{AppState, CompiledGame};
use crate::rng;
use crate::store::Seat;
use crate::views;

/// Bot moves one trigger may cause, hard cap: a bot that keeps opening
/// another bot turn cannot spin the loop.
const MAX_BOT_MOVES_PER_TRIGGER: usize = 16;

/// How many batches a self-driving match may take before the service stops
/// pushing it. Thirty-two is 512 plies: longer than any chess game played.
const MAX_CONTINUATION_BATCHES: usize = 32;

/// The edge of a match while one request works on it: the state at `seq`
/// and the status that goes with it. Bots move it forward one commit at a
/// time and the caller reads it back.
#[derive(Debug, Clone)]
pub struct Progress {
    pub state: Value,
    pub seq: i64,
    pub status: String,
}

/// Advance the match past cpu turns and settle the end. Never fails the
/// move that triggered it. The answer says whether the batch filled up: a
/// cpu seat that moved sixteen times in a row still has the move, and the
/// caller should hand the match to `spawn_continuation` rather than make a
/// person wait out a whole game inside one request.
pub fn advance(
    st: &AppState,
    match_id: &str,
    cg: &CompiledGame,
    seats: &[Seat],
    prog: &mut Progress,
) -> bool {
    let before = prog.seq;
    advance_batch(st, match_id, cg, seats, prog);
    prog.seq - before >= MAX_BOT_MOVES_PER_TRIGGER as i64
}

/// Read a match back as the edge a batch works from. None when there is
/// nothing to advance: gone, or not playing.
fn position(st: &AppState, match_id: &str) -> Option<(Arc<CompiledGame>, Vec<Seat>, Progress)> {
    let m = st.store.get_match(match_id).ok()??;
    if m.status != "playing" {
        return None;
    }
    let cg = st.compiled(&m.game_id, m.version).ok()?;
    let seats = st.store.list_seats(match_id).ok()?;
    Some((
        cg,
        seats,
        Progress {
            state: m.snapshot,
            seq: m.seq,
            status: m.status,
        },
    ))
}

/// A match whose cpu seats played a whole batch and still hold the move has
/// no person waiting behind them, so it plays itself: the same bounded
/// batches, off the request that started it, under the match's own queue.
/// It stops the moment a person is owed a turn, the match ends, or a bot
/// fails to answer - the same rules that end a batch inside a request.
pub fn spawn_continuation(st: &AppState, match_id: &str) {
    let st = st.clone();
    let match_id = match_id.to_owned();
    tokio::task::spawn_blocking(move || {
        for _ in 0..MAX_CONTINUATION_BATCHES {
            let queue = st.queue(&match_id);
            let _g = queue.lock().unwrap_or_else(|p| p.into_inner());
            let Some((cg, seats, mut prog)) = position(&st, &match_id) else {
                return;
            };
            if !advance(&st, &match_id, &cg, &seats, &mut prog) {
                return;
            }
        }
        eprintln!(
            "bots: match {match_id} was still playing after {MAX_CONTINUATION_BATCHES} batches; it waits for a person"
        );
    });
}

fn advance_batch(
    st: &AppState,
    match_id: &str,
    cg: &CompiledGame,
    seats: &[Seat],
    prog: &mut Progress,
) {
    // The match pins its version and carries its seed; both come from the
    // store, so a bot answers on exactly the rules and randomness the
    // match was opened with.
    let (game_id, version, match_seed) = match st.store.get_match(match_id) {
        Ok(Some(m)) => (m.game_id, m.version, m.seed),
        Ok(None) => return,
        Err(e) => {
            eprintln!("bots: cannot read match {match_id}: {e}");
            return;
        }
    };
    let rules_js = match st.store.get_version(&game_id, version) {
        Ok(Some((rules, _))) => rules,
        Ok(None) => return,
        Err(e) => {
            eprintln!("bots: cannot load rules for match {match_id}: {e}");
            return;
        }
    };

    for _ in 0..MAX_BOT_MOVES_PER_TRIGGER {
        if prog.status.as_str() != "playing" {
            return;
        }
        // Who may move? `active` is the single source of the turn.
        let active_seed = rng::derive(match_seed, prog.seq, "active");
        let active: Vec<String> = match st.engine.call(
            &rules_js,
            active_seed,
            MOVE_DEADLINE,
            Call::Active { state: &prog.state },
        ) {
            Ok(v) => v
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default(),
            Err(e) => {
                log_engine("game.active", match_id, &e);
                return;
            }
        };
        if active.is_empty() {
            // The server ends the match when the game says nobody moves.
            let mut settled = prog.state.clone();
            if let Some(public) = settled.get_mut("public").and_then(|p| p.as_object_mut()) {
                public
                    .entry("over".to_string())
                    .or_insert(Value::Bool(true));
            }
            if let Err(e) = st.store.finish_match(match_id, prog.seq, &settled) {
                eprintln!("bots: could not settle match {match_id}: {e}");
                return;
            }
            prog.state = settled;
            prog.status = "over".to_string();
            st.hub.publish(match_id, prog.seq as u64);
            return;
        }
        let Some(cpu) = seats
            .iter()
            .find(|s| s.kind == "cpu" && active.contains(&s.player))
        else {
            return;
        };
        let level = cpu.level.unwrap_or(1).clamp(1, 4) as u32;
        let bot_seed = rng::derive(match_seed, prog.seq + 1, &format!("bot:{}", cpu.player));
        let answer = match st.engine.call(
            &rules_js,
            bot_seed,
            SLOW_DEADLINE,
            Call::Bot {
                state: &prog.state,
                player: &cpu.player,
                level,
            },
        ) {
            Ok(v) => v,
            Err(e) => {
                log_engine(&format!("game.bot ({})", cpu.player), match_id, &e);
                return;
            }
        };
        let Some(move_name) = answer.get("move").and_then(|m| m.as_str()) else {
            // A null answer: the bot has no move; the match waits for a person.
            return;
        };
        let args = answer.get("args").cloned().unwrap_or(Value::Null);
        // The same content gates as a human move: schema, run, shape.
        let Some(validator) = cg.validators.get(move_name) else {
            eprintln!("bots: game.bot answered with unknown move \"{move_name}\" in match {match_id}; the bot passes");
            return;
        };
        if let Err(e) = validator.validate(&args) {
            eprintln!("bots: game.bot args for \"{move_name}\" broke the schema in match {match_id}: {e}; the bot passes");
            return;
        }
        let move_seed = rng::derive(match_seed, prog.seq + 1, &format!("bot-run:{}", cpu.player));
        let next = match st.engine.call(
            &rules_js,
            move_seed,
            MOVE_DEADLINE,
            Call::Run {
                state: &prog.state,
                player: &cpu.player,
                move_name,
                args: &args,
                at: crate::store::now_ms(),
            },
        ) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("bots: bot move \"{move_name}\" refused in match {match_id}: {}; the bot passes", e.action_message());
                return;
            }
        };
        if next.get("public").map(|p| p.is_object()) != Some(true) {
            eprintln!("bots: bot move \"{move_name}\" returned no public object in match {match_id}; the bot passes");
            return;
        }
        if next.to_string().len() > STATE_LIMIT_BYTES {
            eprintln!("bots: bot move \"{move_name}\" blew the 256 KB state cap in match {match_id}; the bot passes");
            return;
        }
        let next_seq = prog.seq + 1;
        let over = views::is_over(&next);
        let new_status = if over { "over" } else { "playing" };
        let commit = crate::store::MoveCommit {
            next_seq,
            snapshot: &next,
            status: new_status,
            player: &cpu.player,
            move_name,
            args: &args,
        };
        if let Err(e) = st.store.commit_move(match_id, &commit) {
            eprintln!("bots: could not commit bot move in match {match_id}: {e}");
            return;
        }
        prog.state = next;
        prog.seq = next_seq;
        prog.status = new_status.to_string();
        st.hub.publish(match_id, next_seq as u64);
    }
    eprintln!(
        "bots: match {match_id} hit the {MAX_BOT_MOVES_PER_TRIGGER} bot-move cap; the match waits"
    );
}

fn log_engine(what: &str, match_id: &str, e: &EngineError) {
    eprintln!(
        "bots: {what} failed in match {match_id}: {}",
        e.action_message()
    );
}
