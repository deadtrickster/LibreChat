//! The authoring tools themselves: what a model calls to make a game, test
//! it, and put it on screen.
//!
//! Two rules hold across every tool here.
//!
//! Every refusal is one sentence that names what to do next. The type that
//! carries it is `ApiError`, whose body the MCP layer turns into an
//! `isError` result, so the model reads the same wording a browser would.
//!
//! Every check is the one the HTTP API already runs. Creating a game through
//! a tool must not be softer than creating one through `POST /games`, and a
//! move from an App frame must go through the same eight gates as a move from
//! a phone — so this module calls into `http`, never around it.

use serde_json::{json, Value};

use crate::engine::{Call, MOVE_DEADLINE, SLOW_DEADLINE};
use crate::http::{self, ApiError, AppState, CompiledGame, MoveReq};
use crate::rng;
use crate::store::Seat;
use crate::templates;
use crate::views;

pub const TOOL_CREATE: &str = "game_create";
pub const TOOL_UPDATE: &str = "game_update";
pub const TOOL_TEST: &str = "game_test";
pub const TOOL_GET: &str = "game_get";
pub const TOOL_PLAY: &str = "game_play";
pub const TOOL_MOVE: &str = "game_move";
pub const TOOL_STATE: &str = "game_state";

/// What a tool answered: the sentence for the model, and the data the App
/// frame and any structured client read.
pub struct Outcome {
    pub text: String,
    pub data: Value,
}

/// One entry point, so the protocol layer cannot drift from the table. A
/// refusal is the same `ApiError` the REST surface returns, so a tool and the
/// endpoint behind it can never disagree about what a rejection says.
pub fn call(st: &AppState, user: &str, name: &str, args: &Value) -> Result<Outcome, ApiError> {
    match name {
        TOOL_CREATE => create(st, user, args),
        TOOL_UPDATE => update(st, user, args),
        TOOL_TEST => play_test(st, user, args),
        TOOL_GET => get(st, user, args),
        TOOL_PLAY => play(st, user, args),
        TOOL_MOVE => game_move(st, user, args),
        TOOL_STATE => game_state(st, user, args),
        other => Err(ApiError::bad(format!(
            "there is no tool {other:?}: ask for tools/list and use one of those names"
        ))),
    }
}

// ------------------------------------------------------------------ helpers

fn text<'a>(args: &'a Value, field: &str) -> &'a str {
    args.get(field).and_then(|v| v.as_str()).unwrap_or("")
}

fn opt_text<'a>(args: &'a Value, field: &str) -> Option<&'a str> {
    args.get(field)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn object(args: &Value, field: &str) -> Value {
    match args.get(field) {
        Some(v) if v.is_object() => v.clone(),
        _ => json!({}),
    }
}

/// The game, or the sentence that says it is not there or not yours.
fn own_game(
    st: &AppState,
    user: &str,
    game_id: &str,
    doing: &str,
) -> Result<crate::store::Game, ApiError> {
    if game_id.trim().is_empty() {
        return Err(ApiError::bad(format!(
            "game_id is required to {doing}: game_get answers with the id of every game you authored"
        )));
    }
    let game = st.store.get_game(game_id)?.ok_or_else(|| {
        ApiError::not_found(format!("no game {game_id}: check the id with game_get"))
    })?;
    if game.owner != user {
        return Err(ApiError::forbidden(format!(
            "game {game_id} belongs to another user, so you cannot {doing} it"
        )));
    }
    Ok(game)
}

/// The version to work on, and the compiled game behind it.
fn version_of(
    st: &AppState,
    game_id: &str,
    args: &Value,
) -> Result<(i64, std::sync::Arc<CompiledGame>), ApiError> {
    let latest = st.store.latest_version(game_id)?;
    let version = match args.get("version").and_then(|v| v.as_i64()) {
        Some(v) => v,
        None => latest.ok_or_else(|| {
            ApiError::bad(format!(
                "game {game_id} has no versions: create it again with game_create"
            ))
        })?,
    };
    // A version number that was never written is the caller's mistake, and it
    // is answered with the number they should have used.
    match latest {
        Some(newest) if version < 1 || version > newest => {
            return Err(ApiError::bad(format!(
                "game {game_id} has no version {version}: it has versions 1 to {newest}, and game_get reads any of them"
            )));
        }
        None => {
            return Err(ApiError::bad(format!(
                "game {game_id} has no versions: create it again with game_create"
            )));
        }
        _ => {}
    }
    let cg = st.compiled(game_id, version)?;
    Ok((version, cg))
}

/// One sentence, on one line, ending in a full stop: the shape every tool
/// error keeps so a mid-size model reads it as an instruction.
fn one_sentence(s: &str) -> String {
    let flat = s.split_whitespace().collect::<Vec<_>>().join(" ");
    let flat = flat.trim();
    if flat.is_empty() {
        return "the games service refused that call and said nothing: try again with the fields the tool asks for".to_string();
    }
    if flat.ends_with('.') || flat.ends_with('?') {
        flat.to_string()
    } else {
        format!("{flat}.")
    }
}

/// Whose turn the state says it is, for the sentence that tells the model the
/// next move is not theirs.
fn turn_note(public: &Value) -> Option<String> {
    let turn = public.get("turn").and_then(|v| v.as_str())?;
    Some(format!("{turn} to move"))
}

// ------------------------------------------------------------- game_create

fn create(st: &AppState, user: &str, args: &Value) -> Result<Outcome, ApiError> {
    let title = text(args, "title").trim();
    if title.is_empty() {
        return Err(ApiError::bad(
            "title is required: give the game a short name the player will recognise",
        ));
    }
    let rules_arg = opt_text(args, "rules_js");
    let view_arg = opt_text(args, "view_js");
    let slug = opt_text(args, "template");
    let mut view_kind = "plain".to_string();
    let (rules_js, view_js, from) = match (rules_arg, slug) {
        (Some(rules), _) => (
            rules.to_string(),
            // A hand-written rules file with a template's board is a normal
            // thing to ask for, so the template's view still applies.
            match (view_arg, slug) {
                (Some(v), _) => v.to_string(),
                (None, Some(s)) => templates::find(s)
                    .map(|t| t.view_js.to_string())
                    .unwrap_or_default(),
                (None, None) => String::new(),
            },
            match slug {
                Some(s) => format!("rules_js with template {s}"),
                None => "rules_js".to_string(),
            },
        ),
        (None, Some(s)) => {
            let tpl = templates::find(s).ok_or_else(|| {
                ApiError::bad(format!(
                    "there is no template {s:?}: the templates are {}",
                    templates::slugs().join(", ")
                ))
            })?;
            view_kind = tpl.view_kind.to_string();
            (
                tpl.rules_js.to_string(),
                view_arg.unwrap_or(tpl.view_js).to_string(),
                format!("template {s}"),
            )
        }
        (None, None) => {
            return Err(ApiError::bad(format!(
                "rules_js is required when no template is given: start from one of {} or write the file yourself",
                templates::slugs().join(", ")
            )));
        }
    };
    let (cg, checks) = st.validate_for_create(&rules_js)?;
    let game_id = st.store.create_game(user, title)?;
    let note = format!("created from {from}");
    let version = st
        .store
        .add_version_kind(&game_id, &rules_js, &view_js, &note, &view_kind)?;
    st.cache_compiled(&game_id, version, cg.clone());
    let marker = format!(":::game{{{game_id} {version}}}");
    Ok(Outcome {
        text: format!(
            "created {title} version {version} as game_id {game_id} from {from}: {} to {} seats, moves {}.{} \
             Check it with game_test before you play it, then game_play puts the board on screen. {marker}",
            cg.meta.players.min,
            cg.meta.players.max,
            cg.move_names.join(", "),
            option_hint(&cg)
        ),
        data: json!({
            "game_id": game_id,
            "version": version,
            "title": title,
            "template": slug,
            "view_kind": view_kind,
            "checks": checks,
            "game_name": cg.meta.name,
            "players": { "min": cg.meta.players.min, "max": cg.meta.players.max },
            "moves": cg.move_names,
            "options_schema": cg.meta.options,
            "has_bot": cg.meta.has_bot,
            "marker": marker,
        }),
    })
}

/// Where a game's knobs are, in the words the model reads. A game made from a
/// template already takes a board size and a fleet; a model that is not told
/// that opens the rules file to change a number.
fn option_hint(cg: &crate::http::CompiledGame) -> String {
    let keys: Vec<&str> = cg
        .meta
        .options
        .as_ref()
        .and_then(|o| o.get("properties"))
        .and_then(|p| p.as_object())
        .map(|p| p.keys().map(String::as_str).collect())
        .unwrap_or_default();
    if keys.is_empty() {
        return String::new();
    }
    format!(
        " Its lobby options are {} — set them in game_play's options, which is how a variant is made without rewriting the rules.",
        keys.join(", ")
    )
}

// ------------------------------------------------------------- game_update

fn update(st: &AppState, user: &str, args: &Value) -> Result<Outcome, ApiError> {
    let game_id = text(args, "game_id").trim();
    let game = own_game(st, user, game_id, "change")?;
    let latest = st
        .store
        .latest_version(game_id)?
        .ok_or_else(|| ApiError::internal(format!("game {game_id} has no versions to update")))?;
    let (prev_rules, prev_view) = st
        .store
        .get_version(game_id, latest)?
        .ok_or_else(|| ApiError::internal(format!("version {latest} of game {game_id} is gone")))?;
    let rules_js = opt_text(args, "rules_js")
        .unwrap_or(&prev_rules)
        .to_string();
    let view_js = opt_text(args, "view_js").unwrap_or(&prev_view).to_string();
    let changed_rules = opt_text(args, "rules_js").is_some();
    let note = opt_text(args, "note")
        .map(str::to_string)
        .unwrap_or_else(|| {
            if changed_rules {
                "rules changed by game_update"
            } else {
                "view changed by game_update"
            }
            .to_string()
        });
    let (cg, checks) = if changed_rules {
        st.validate_for_create(&rules_js)?
    } else {
        // Only the view moved: the shape is still what it compiled to.
        (
            st.compiled(game_id, latest)?,
            vec!["rules unchanged".to_string(), "view replaced".to_string()],
        )
    };
    // The renderer follows the rules, not the note: a version that changed the
    // rules keeps the kind it had unless it came from a template today.
    let view_kind = st.store.version_kind(game_id, latest)?;
    let version = st
        .store
        .add_version_kind(game_id, &rules_js, &view_js, &note, &view_kind)?;
    st.cache_compiled(game_id, version, cg.clone());
    Ok(Outcome {
        text: format!(
            "updated {} to version {version}: {} to {} seats, moves {} — a match already playing stays on the version it started.",
            game.title,
            cg.meta.players.min,
            cg.meta.players.max,
            cg.move_names.join(", ")
        ),
        data: json!({
            "game_id": game_id,
            "version": version,
            "title": game.title,
            "view_kind": view_kind,
            "checks": checks,
            "moves": cg.move_names,
            "players": { "min": cg.meta.players.min, "max": cg.meta.players.max },
            "marker": format!(":::game{{{game_id} {version}}}"),
        }),
    })
}

// ---------------------------------------------------------------- game_get

fn get(st: &AppState, user: &str, args: &Value) -> Result<Outcome, ApiError> {
    let game_id = text(args, "game_id").trim();
    let game = own_game(st, user, game_id, "read")?;
    let (version, cg) = version_of(st, game_id, args)?;
    let (rules_js, view_js) = st
        .store
        .get_version(game_id, version)?
        .ok_or_else(|| ApiError::not_found(format!("game {game_id} has no version {version}")))?;
    let versions = st.store.list_versions(game_id)?;
    Ok(Outcome {
        text: format!(
            "{} version {version}: {} to {} seats, moves {}, {} version(s) in all — the rules file is {} bytes.{}",
            game.title,
            cg.meta.players.min,
            cg.meta.players.max,
            cg.move_names.join(", "),
            versions.len(),
            rules_js.len(),
            option_hint(&cg)
        ),
        data: json!({
            "game_id": game_id,
            "title": game.title,
            "version": version,
            "view_kind": st.store.version_kind(game_id, version)?,
            "rules_js": rules_js,
            "view_js": view_js,
            "versions": versions,
            "moves": cg.move_names,
            "players": { "min": cg.meta.players.min, "max": cg.meta.players.max },
            "options_schema": cg.meta.options,
            "has_bot": cg.meta.has_bot,
        }),
    })
}

// --------------------------------------------------------------- game_test

/// A seat's view of a scratch state, the same serializer a match uses.
fn seat_views(state: &Value, players: &[String], seq: i64) -> Value {
    let mut out = serde_json::Map::new();
    for p in players {
        out.insert(p.clone(), views::view_for(state, Some(p), seq));
    }
    Value::Object(out)
}

fn active_of(
    st: &AppState,
    rules_js: &str,
    state: &Value,
    seed: u32,
) -> Result<Vec<String>, ApiError> {
    let val = st
        .engine
        .call(rules_js, seed, MOVE_DEADLINE, Call::Active { state })
        .map_err(ApiError::engine)?;
    Ok(val
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default())
}

/// Record where a play-test stopped: the sentence, and the step that carries
/// it. The steps before it stay in the answer, because the step that worked is
/// what tells a model where to look.
fn stop(
    steps: &mut Vec<Value>,
    error: &mut Option<String>,
    n: i64,
    player: &str,
    move_name: &str,
    why: String,
) {
    *error = Some(why.clone());
    steps.push(json!({
        "step": n,
        "ok": false,
        "player": player,
        "move": move_name,
        "error": why,
    }));
}

fn play_test(st: &AppState, user: &str, args: &Value) -> Result<Outcome, ApiError> {
    let game_id = text(args, "game_id").trim();
    let game = own_game(st, user, game_id, "play-test")?;
    let (version, cg) = version_of(st, game_id, args)?;
    let (rules_js, _) = st
        .store
        .get_version(game_id, version)?
        .ok_or_else(|| ApiError::not_found(format!("game {game_id} has no version {version}")))?;
    let want = args
        .get("seats")
        .and_then(|v| v.as_i64())
        .unwrap_or(cg.meta.players.min);
    if want < cg.meta.players.min || want > cg.meta.players.max {
        return Err(ApiError::bad(format!(
            "this game takes {} to {} seats, you asked for {want}",
            cg.meta.players.min, cg.meta.players.max
        )));
    }
    let players: Vec<String> = (0..want).map(|i| format!("p{i}")).collect();
    let options = object(args, "options");
    if let Some(v) = &cg.options_validator {
        if let Err(e) = v.validate(&options) {
            return Err(ApiError::bad(format!(
                "the options do not match this game's options schema: {}",
                http::summarize(e)
            )));
        }
    }
    // A scratch seed, so a play-test draws its own coin and never a match's.
    let seed = crate::store::new_seed();
    let mut state = st
        .engine
        .call(
            &rules_js,
            rng::derive(seed, -1, "setup"),
            SLOW_DEADLINE,
            Call::Setup {
                players: &players,
                options: &options,
            },
        )
        .map_err(ApiError::engine)?;
    http::check_state_shape(&state, "game.setup").map_err(ApiError::bad)?;

    let mut steps = vec![json!({
        "step": 0,
        "after": "setup",
        "active": active_of(st, &rules_js, &state, rng::derive(seed, 0, "active"))?,
        "views": seat_views(&state, &players, 0),
    })];
    let moves = args
        .get("moves")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut error: Option<String> = None;
    for (i, mv) in moves.iter().enumerate() {
        let n = (i + 1) as i64;
        let player = mv.get("player").and_then(|v| v.as_str()).unwrap_or("");
        let move_name = mv.get("move").and_then(|v| v.as_str()).unwrap_or("");
        let move_args = mv.get("args").cloned().unwrap_or_else(|| json!({}));
        if !players.iter().any(|p| p == player) {
            stop(
                &mut steps,
                &mut error,
                n,
                player,
                move_name,
                format!(
                    "step {n} names player {player:?}, this board has seats {}",
                    players.join(", ")
                ),
            );
            break;
        }
        if !cg.validators.contains_key(move_name) {
            stop(
                &mut steps,
                &mut error,
                n,
                player,
                move_name,
                format!(
                    "this game has no move {move_name:?}: its moves are {}",
                    cg.move_names.join(", ")
                ),
            );
            break;
        }
        if let Err(e) = cg.validators[move_name].validate(&move_args) {
            stop(
                &mut steps,
                &mut error,
                n,
                player,
                move_name,
                format!(
                    "the args for move {move_name:?} do not match its schema: {}",
                    http::summarize(e)
                ),
            );
            break;
        }
        let active = active_of(st, &rules_js, &state, rng::derive(seed, n, "active"))?;
        if active.is_empty() {
            stop(
                &mut steps,
                &mut error,
                n,
                player,
                move_name,
                format!("the game is over after step {}", n - 1),
            );
            break;
        }
        if !active.contains(&player.to_string()) {
            stop(
                &mut steps,
                &mut error,
                n,
                player,
                move_name,
                format!(
                    "step {n} is {player}'s and it is not their turn: {}",
                    active.join(" or ")
                ),
            );
            break;
        }
        let next = st.engine.call(
            &rules_js,
            rng::derive(seed, n + 1, "move"),
            MOVE_DEADLINE,
            Call::Run {
                state: &state,
                player,
                move_name,
                args: &move_args,
                at: crate::store::now_ms(),
            },
        );
        let next = match next {
            Ok(v) => v,
            Err(e) => {
                stop(
                    &mut steps,
                    &mut error,
                    n,
                    player,
                    move_name,
                    one_sentence(&e.action_message()),
                );
                break;
            }
        };
        if let Err(why) = http::check_state_shape(&next, &format!("game.moves.{move_name}.run")) {
            stop(
                &mut steps,
                &mut error,
                n,
                player,
                move_name,
                one_sentence(&why),
            );
            break;
        }
        state = next;
        let active = active_of(st, &rules_js, &state, rng::derive(seed, n + 1, "active"))?;
        steps.push(json!({
            "step": n,
            "ok": true,
            "player": player,
            "move": move_name,
            "args": move_args,
            "active": active,
            "over": views::is_over(&state),
            "winner": views::winner_of(&state),
            "views": seat_views(&state, &players, n),
        }));
    }
    let last = steps.last().cloned().unwrap_or(Value::Null);
    let text = match &error {
        Some(why) => format!(
            "game_test on {} version {version} stopped at step {}: {}",
            game.title,
            steps.len() - 1,
            one_sentence(why)
        ),
        None => {
            let mut line = if moves.is_empty() {
                // A test with no moves proves the setup runs and nothing else.
                // Saying so is what stops a model spending another call on it.
                format!(
                    "game_test on {} version {version} ran the setup only: {} seat(s) opened clean \
                     and no moves were given, so nothing was played. Pass moves to test a line.",
                    game.title,
                    players.len()
                )
            } else {
                format!(
                    "game_test on {} version {version}: {} step(s) ran clean.",
                    game.title,
                    moves.len()
                )
            };
            if let Some(active) = last.get("active").and_then(|v| v.as_array()) {
                if !active.is_empty() {
                    line.push_str(&format!(" {} is still to move.", active[0]));
                } else {
                    line.push_str(" the game ended.");
                }
            }
            line
        }
    };
    Ok(Outcome {
        text,
        data: json!({
            "game_id": game_id,
            "version": version,
            "seats": players,
            "options": options,
            "steps": steps,
            "error": error,
        }),
    })
}

// --------------------------------------------------------------- game_play

fn play(st: &AppState, user: &str, args: &Value) -> Result<Outcome, ApiError> {
    let game_id = text(args, "game_id").trim();
    if game_id.is_empty() {
        return Err(ApiError::bad(
            "game_id is required to open a match: game_get names the games you authored",
        ));
    }
    let game = st
        .store
        .get_game(game_id)?
        .ok_or_else(|| ApiError::not_found(format!("no game {game_id}")))?;
    let (version, cg) = version_of(st, game_id, args)?;
    let wanted = args.get("seats").and_then(|v| v.as_array()).cloned();
    // Seat 0 is the caller's whoever wrote it: a model that spells out
    // "me, then a cpu" means two seats, and one that says only "a cpu" means
    // itself plus a cpu. Both readings have to land on the same table, or the
    // honest answer is a seat count the game never asked for.
    let mut specs: Vec<Value> = match wanted {
        Some(list) if !list.is_empty() => {
            let leads_with_caller = list[0]
                .get("kind")
                .and_then(|v| v.as_str())
                .unwrap_or("human")
                == "human";
            if leads_with_caller {
                list
            } else {
                let mut with_caller = vec![json!({ "kind": "human" })];
                with_caller.extend(list);
                with_caller
            }
        }
        // Nothing listed: the user against the computer, except in a game that
        // takes one seat — Sokoban, a puzzle — where there is no opponent to add.
        _ if cg.meta.players.max > 1 => {
            vec![
                json!({ "kind": "human" }),
                json!({ "kind": "cpu", "level": 2 }),
            ]
        }
        _ => vec![json!({ "kind": "human" })],
    };
    specs[0] = json!({ "kind": "human" });
    if (specs.len() as i64) < cg.meta.players.min || (specs.len() as i64) > cg.meta.players.max {
        return Err(ApiError::bad(format!(
            "this game takes {} to {} seats, you asked for {}",
            cg.meta.players.min,
            cg.meta.players.max,
            specs.len()
        )));
    }
    let options = object(args, "options");
    if let Some(v) = &cg.options_validator {
        if let Err(e) = v.validate(&options) {
            return Err(ApiError::bad(format!(
                "the match options do not match this game's options schema: {}",
                http::summarize(e)
            )));
        }
    }
    let mut seats = Vec::new();
    for (i, s) in specs.iter().enumerate() {
        let kind = s.get("kind").and_then(|v| v.as_str()).unwrap_or("human");
        if kind != "human" && kind != "cpu" {
            return Err(ApiError::bad(format!(
                "seat {i} has kind {kind:?}: use \"human\" or \"cpu\" (an agent seat is a later phase)"
            )));
        }
        let level = s.get("level").and_then(|v| v.as_i64());
        if let Some(l) = level {
            if !(1..=4).contains(&l) {
                return Err(ApiError::bad(format!(
                    "a cpu seat plays level 1 to 4, you asked for {l}"
                )));
            }
        }
        if i == 0 {
            seats.push(Seat {
                player: "p0".into(),
                kind: "human".into(),
                user_id: Some(user.to_string()),
                level: None,
                name: s
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(user)
                    .to_string(),
            });
            continue;
        }
        seats.push(Seat {
            player: format!("p{i}"),
            kind: kind.to_string(),
            user_id: None,
            level,
            name: s
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or(if kind == "cpu" {
                    "Computer"
                } else {
                    "Open seat"
                })
                .to_string(),
        });
    }
    let match_id =
        st.store
            .create_match(game_id, version, &options, crate::store::new_seed(), &seats)?;
    let status = http::try_start(st, &match_id)?.unwrap_or_else(|| "lobby".to_string());
    let summary = http::match_summary(st, user, &match_id)?;
    let view_kind = st.store.version_kind(game_id, version)?;
    let view = summary.get("view").cloned().unwrap_or(Value::Null);
    let turn = view
        .get("public")
        .and_then(turn_note)
        .unwrap_or_else(|| "the match is in the lobby".to_string());
    let seat_names: Vec<String> = seats
        .iter()
        .map(|s| format!("{} is {}", s.player, s.name))
        .collect();
    Ok(Outcome {
        text: format!(
            "opened match {match_id} of {} version {version}: {}; {turn}. The board is on the user's screen \
             and taps go to game_move, so say what you played rather than asking them to type it.",
            game.title,
            seat_names.join("; ")
        ),
        data: json!({
            "match_id": match_id,
            "game_id": game_id,
            "version": version,
            "view_kind": view_kind,
            "ui": { "resourceUri": crate::mcp::BOARD_URI },
            "moves": cg.move_names,
            "status": status,
            "seat": "p0",
            "seq": summary.get("seq").cloned().unwrap_or(json!(0)),
            "seats": summary.get("seats").cloned().unwrap_or(json!([])),
            "view": view,
        }),
    })
}

// -------------------------------------------------- the App-only pair

fn game_move(st: &AppState, user: &str, args: &Value) -> Result<Outcome, ApiError> {
    let match_id = text(args, "match_id").trim();
    if match_id.is_empty() {
        return Err(ApiError::bad(
            "match_id is required: it came from game_play, which opened this board",
        ));
    }
    let move_name = text(args, "move");
    let req = MoveReq {
        move_name: move_name.to_string(),
        args: args.get("args").cloned().unwrap_or_else(|| json!({})),
        expect_seq: args.get("expect_seq").and_then(|v| v.as_i64()),
    };
    // The same eight gates as a phone's move, under the same queue.
    let seq = http::move_under_queue(st, user, match_id, &req)?;
    let summary = http::match_summary(st, user, match_id)?;
    let view = summary.get("view").cloned().unwrap_or(Value::Null);
    // The renderer travels with every answer the frame draws from, not only with the
    // one that opened the board: a frame that redraws after a tap has nothing else
    // to pick its renderer with.
    let view_kind = st
        .store
        .get_match(match_id)?
        .map(|m| st.store.version_kind(&m.game_id, m.version))
        .transpose()?
        .unwrap_or_else(|| "plain".to_string());
    let over = view
        .get("public")
        .and_then(|p| p.get("over"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let text = if over {
        let winner = view
            .get("public")
            .and_then(|p| p.get("winner"))
            .cloned()
            .unwrap_or(Value::Null);
        format!("{move_name} committed at seq {seq} and the match is over: winner {winner}")
    } else {
        let turn = view
            .get("public")
            .and_then(turn_note)
            .map(|t| format!(" — {t}"))
            .unwrap_or_default();
        format!("{move_name} committed at seq {seq}{turn}")
    };
    Ok(Outcome {
        text,
        data: json!({
            "ok": true,
            "seq": seq,
            "match_id": match_id,
            "view_kind": view_kind,
            "status": summary.get("status").cloned().unwrap_or(json!("playing")),
            "seats": summary.get("seats").cloned().unwrap_or(json!([])),
            "view": view,
        }),
    })
}

fn game_state(st: &AppState, user: &str, args: &Value) -> Result<Outcome, ApiError> {
    let match_id = text(args, "match_id").trim();
    if match_id.is_empty() {
        return Err(ApiError::bad(
            "match_id is required: it came from game_play, which opened this board",
        ));
    }
    let summary = http::match_summary(st, user, match_id)?;
    let m = st.store.get_match(match_id)?;
    let (game_id, version) = match &m {
        Some(m) => (m.game_id.clone(), m.version),
        None => return Err(ApiError::not_found(format!("no match {match_id}"))),
    };
    let cg = st.compiled(&game_id, version)?;
    let status = summary
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("playing");
    let turn = summary
        .get("view")
        .and_then(|v| v.get("public"))
        .and_then(turn_note)
        .unwrap_or_else(|| "the match is in the lobby".to_string());
    Ok(Outcome {
        text: format!("match {match_id} is {status}: {turn}"),
        data: json!({
            "match_id": match_id,
            "game_id": game_id,
            "version": version,
            "view_kind": st.store.version_kind(&game_id, version)?,
            "moves": cg.move_names,
            "status": status,
            "seq": summary.get("seq").cloned().unwrap_or(json!(0)),
            "seats": summary.get("seats").cloned().unwrap_or(json!([])),
            "view": summary.get("view").cloned().unwrap_or(Value::Null),
        }),
    })
}
