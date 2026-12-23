//! HTTP surface: identity, routes, enforcement, SSE.
//!
//! The service listens on the internal compose network only. Identity is
//! the `X-User-Id` header the LibreChat api sets after checking the
//! session; a browser cannot reach this service, so the header cannot be
//! forged from outside.
//!
//! Enforcement order for every move, each refusal one actionable
//! sentence: seat belongs to the caller -> `expect_seq` is current ->
//! move name exists -> args match the move's JSON Schema -> caller is in
//! `active(state)` -> `run` returns state or `invalid` -> `public`
//! present -> state under 256 KB -> commit, bump `seq`, run bots,
//! publish.

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};

use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{routing::post, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::broadcast;

use crate::bots::{self, Progress};
use crate::engine::{Call, Engine, GameMeta, MOVE_DEADLINE, SLOW_DEADLINE, STATE_LIMIT_BYTES};
use crate::error::EngineError;
use crate::rng;
use crate::store::{JoinOutcome, Match, MoveCommit, Seat, Store};
use crate::stream::Hub;
use crate::views;

/// Compiled games keyed by (game, version). Versions are immutable, so an
/// entry never goes stale and one compile serves every later move.
type CompiledCache = HashMap<(String, i64), Arc<CompiledGame>>;

/// Shared state: everything is cheap to clone (Arcs).
#[derive(Clone)]
pub struct AppState {
    pub store: Arc<Store>,
    pub hub: Arc<Hub>,
    pub engine: Arc<Engine>,
    /// One queue per match: moves apply one at a time, in order.
    queues: Arc<Mutex<HashMap<String, Arc<std::sync::Mutex<()>>>>>,
    /// Compiled meta + schema validators, keyed by (game, version).
    compiled: Arc<Mutex<CompiledCache>>,
    /// The MCP surface's service token. Closed until one is configured.
    pub mcp: crate::mcp::McpConfig,
}

impl AppState {
    pub fn new(store: Arc<Store>, hub: Arc<Hub>, engine: Arc<Engine>) -> Self {
        AppState {
            store,
            hub,
            engine,
            queues: Arc::new(Mutex::new(HashMap::new())),
            compiled: Arc::new(Mutex::new(HashMap::new())),
            mcp: crate::mcp::McpConfig::off(),
        }
    }

    pub fn with_mcp(mut self, mcp: crate::mcp::McpConfig) -> Self {
        self.mcp = mcp;
        self
    }

    pub(crate) fn queue(&self, match_id: &str) -> Arc<std::sync::Mutex<()>> {
        let mut q = self.queues.lock().unwrap_or_else(|p| p.into_inner());
        Arc::clone(
            q.entry(match_id.to_owned())
                .or_insert_with(|| Arc::new(std::sync::Mutex::new(()))),
        )
    }

    /// Remember what a fresh version compiles to. Versions are immutable, so
    /// the entry written here is the whole story for that (game, version).
    pub(crate) fn cache_compiled(&self, game_id: &str, version: i64, cg: Arc<CompiledGame>) {
        self.compiled
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert((game_id.to_owned(), version), cg);
    }
}

/// A refusal the API returns: `{"error": "<one actionable sentence>"}`,
/// plus `seq` on a stale-move conflict.
pub struct ApiError {
    pub status: StatusCode,
    pub body: Value,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        ApiError {
            status,
            body: json!({ "error": message.into() }),
        }
    }
    // The MCP tools answer with these same sentences, so the constructors are
    // visible in the crate: one place decides how a refusal reads.
    pub(crate) fn bad(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }
    fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, message)
    }
    pub(crate) fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, message)
    }
    pub(crate) fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }
    pub(crate) fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, message)
    }
    fn conflict_seq(message: impl Into<String>, seq: i64) -> Self {
        ApiError {
            status: StatusCode::CONFLICT,
            body: json!({ "error": message.into(), "seq": seq }),
        }
    }
    pub(crate) fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, message)
    }
    pub(crate) fn engine(e: EngineError) -> Self {
        Self::bad(e.action_message())
    }
}

impl From<String> for ApiError {
    fn from(message: String) -> Self {
        ApiError::internal(message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(self.body)).into_response()
    }
}

/// Meta + compiled arg validators for one immutable (game, version).
pub struct CompiledGame {
    pub meta: GameMeta,
    pub validators: HashMap<String, jsonschema::Validator>,
    pub options_validator: Option<jsonschema::Validator>,
    pub move_names: Vec<String>,
}

/// Compile a rules file's shape into routing + validation data.
pub fn compile_game(engine: &Engine, rules_js: &str) -> Result<Arc<CompiledGame>, EngineError> {
    let meta_val = engine
        .call(
            rules_js,
            rng::derive(0, -1, "meta"),
            SLOW_DEADLINE,
            Call::Meta,
        )
        // A throw while reading the shape is not a crash in play: the file
        // is not a game, and the author needs to hear it that way.
        .map_err(|e| match e {
            EngineError::Crash(m) => EngineError::BadRules(m),
            other => other,
        })?;
    let meta: GameMeta = serde_json::from_value(meta_val).map_err(|e| {
        EngineError::BadRules(format!("the engine reported a broken game shape: {e}"))
    })?;
    if !(1..=4).contains(&meta.players.min)
        || !(1..=4).contains(&meta.players.max)
        || meta.players.min > meta.players.max
    {
        return Err(EngineError::BadRules(
            "game.players must satisfy 1 <= min <= max <= 4".into(),
        ));
    }
    let mut validators = HashMap::new();
    for (name, mv) in &meta.moves {
        let v = jsonschema::validator_for(&mv.args).map_err(|e| {
            EngineError::BadRules(format!(
                "game.moves.{name}.args is not a valid JSON Schema: {e}"
            ))
        })?;
        validators.insert(name.clone(), v);
    }
    let options_validator = match &meta.options {
        Some(schema) => Some(jsonschema::validator_for(schema).map_err(|e| {
            EngineError::BadRules(format!("game.options is not a valid JSON Schema: {e}"))
        })?),
        None => None,
    };
    let move_names: Vec<String> = {
        let mut v: Vec<String> = meta.moves.keys().cloned().collect();
        v.sort();
        v
    };
    Ok(Arc::new(CompiledGame {
        meta,
        validators,
        options_validator,
        move_names,
    }))
}

impl AppState {
    /// Compiled game for a match's pinned version, from cache or fresh.
    pub(crate) fn compiled(
        &self,
        game_id: &str,
        version: i64,
    ) -> Result<Arc<CompiledGame>, ApiError> {
        let key = (game_id.to_owned(), version);
        if let Some(cg) = self
            .compiled
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&key)
        {
            return Ok(Arc::clone(cg));
        }
        let (rules_js, _) = self.store.get_version(game_id, version)?.ok_or_else(|| {
            ApiError::internal(format!(
                "match points at version {version} of game {game_id}, which is gone"
            ))
        })?;
        let cg = compile_game(&self.engine, &rules_js).map_err(|e| {
            ApiError::internal(format!(
                "version {version} of game {game_id} no longer compiles: {}",
                e.action_message()
            ))
        })?;
        self.compiled
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(key, Arc::clone(&cg));
        Ok(cg)
    }

    /// Everything a created/updated game file must pass before it is
    /// accepted, in order, each failure one sentence. The HTTP route and the
    /// `game_create` tool run the same list.
    pub(crate) fn validate_for_create(
        &self,
        rules_js: &str,
    ) -> Result<(Arc<CompiledGame>, Vec<String>), ApiError> {
        let cg = compile_game(&self.engine, rules_js).map_err(ApiError::engine)?;
        let mut checks = vec![
            "parses".to_string(),
            "meta ok".to_string(),
            "move schemas compile".to_string(),
        ];
        // Setup smoke test with the smallest legal seat count and no options.
        let players: Vec<String> = (0..cg.meta.players.min).map(|i| format!("p{i}")).collect();
        let options = json!({});
        let seed = rng::derive(0, -1, "setup");
        let state = self
            .engine
            .call(
                rules_js,
                seed,
                SLOW_DEADLINE,
                Call::Setup {
                    players: &players,
                    options: &options,
                },
            )
            .map_err(ApiError::engine)?;
        check_state_shape(&state, "game.setup").map_err(ApiError::bad)?;
        checks.push("setup returns a state with public".to_string());
        Ok((cg, checks))
    }
}

/// The two shape rules every state the sandbox returns must pass:
/// a `public` object, and a serialized size under the cap.
pub(crate) fn check_state_shape(state: &Value, who: &str) -> Result<(), String> {
    if state.get("public").map(|p| p.is_object()) != Some(true) {
        return Err(format!(
            "{who} must return the whole state with a public object; it returned {}",
            match state {
                Value::Null => "null".to_string(),
                Value::Bool(_) => "a boolean".to_string(),
                Value::Number(_) => "a number".to_string(),
                Value::String(_) => "a string".to_string(),
                Value::Array(_) => "an array".to_string(),
                Value::Object(_) => "an object with no public member".to_string(),
            }
        ));
    }
    let size = state.to_string().len();
    if size > STATE_LIMIT_BYTES {
        return Err(format!(
            "{who} returned a state of {size} bytes; the limit is {STATE_LIMIT_BYTES}: keep game state small"
        ));
    }
    Ok(())
}

fn user_id(headers: &HeaderMap) -> Result<String, ApiError> {
    headers
        .get("X-User-Id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ApiError::unauthorized("missing X-User-Id: the games service is reached through the LibreChat api, which sets this header"))
}

// ---------------------------------------------------------------- requests

#[derive(Deserialize)]
struct CreateGameReq {
    #[serde(default)]
    title: String,
    #[serde(default)]
    rules_js: String,
    #[serde(default)]
    view_js: String,
}

#[derive(Deserialize)]
struct AddVersionReq {
    #[serde(default)]
    rules_js: Option<String>,
    #[serde(default)]
    view_js: Option<String>,
    #[serde(default)]
    note: String,
}

#[derive(Deserialize)]
struct GameQuery {
    #[serde(default)]
    version: Option<i64>,
}

#[derive(Deserialize)]
struct SeatReq {
    #[serde(default)]
    kind: String,
    #[serde(default)]
    user_id: Option<String>,
    #[serde(default)]
    level: Option<i64>,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct CreateMatchReq {
    #[serde(default)]
    version: Option<i64>,
    #[serde(default)]
    seats: Vec<SeatReq>,
    #[serde(default)]
    options: Option<Value>,
}

#[derive(Deserialize)]
struct JoinReq {
    seat: String,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct MoveReq {
    #[serde(rename = "move")]
    pub(crate) move_name: String,
    #[serde(default)]
    pub(crate) args: Value,
    #[serde(default)]
    pub(crate) expect_seq: Option<i64>,
}

// ---------------------------------------------------------------- routing

pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/healthz", get(|| async { Json(json!({ "ok": true })) }))
        .route("/games", post(create_game))
        .route("/games/{game_id}", get(get_game))
        .route("/games/{game_id}/versions", post(add_version))
        .route("/games/{game_id}/matches", post(create_match))
        .route("/matches/{match_id}", get(get_match))
        .route("/matches/{match_id}/join", post(join))
        .route("/matches/{match_id}/moves", post(post_move))
        .route("/matches/{match_id}/resign", post(resign))
        .route("/matches/{match_id}/log", get(move_log))
        .route("/matches/{match_id}/events", get(events))
        // The authoring tools and the App view, on the same state and the
        // same body limit: a rules file travels in a tool call too.
        .merge(crate::mcp::router())
        .with_state(state)
        // rules.js + view.js travel in the body; 4 MB is generous for a game.
        .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
}

// ------------------------------------------------------------ games: CRUD

async fn create_game(
    State(st): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<CreateGameReq>,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    if req.title.trim().is_empty() {
        return Err(ApiError::bad(
            "title is required: give the game a short name",
        ));
    }
    if req.rules_js.trim().is_empty() {
        return Err(ApiError::bad(
            "rules_js is required: the game needs its rules file",
        ));
    }
    let (cg, checks) = st.validate_for_create(&req.rules_js)?;
    let game_id = st.store.create_game(&user, req.title.trim())?;
    let version = st
        .store
        .add_version(&game_id, &req.rules_js, &req.view_js, "initial")?;
    st.compiled
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .insert((game_id.clone(), version), cg);
    Ok((
        StatusCode::CREATED,
        Json(json!({ "game_id": game_id, "version": version, "checks": checks })),
    )
        .into_response())
}

async fn add_version(
    State(st): State<AppState>,
    Path(game_id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<AddVersionReq>,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    let game = st
        .store
        .get_game(&game_id)?
        .ok_or_else(|| ApiError::not_found(format!("no game {game_id}")))?;
    if game.owner != user {
        return Err(ApiError::forbidden(format!(
            "only the author can change game {game_id}; it belongs to another user"
        )));
    }
    let latest = st
        .store
        .latest_version(&game_id)?
        .ok_or_else(|| ApiError::internal("game has no versions"))?;
    let (prev_rules, prev_view) = st
        .store
        .get_version(&game_id, latest)?
        .ok_or_else(|| ApiError::internal("latest version is gone"))?;
    let rules_js = req.rules_js.unwrap_or(prev_rules);
    let view_js = req.view_js.unwrap_or(prev_view);
    let (cg, checks) = st.validate_for_create(&rules_js)?;
    let version = st
        .store
        .add_version(&game_id, &rules_js, &view_js, &req.note)?;
    st.compiled
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .insert((game_id.clone(), version), cg);
    Ok(Json(json!({ "game_id": game_id, "version": version, "checks": checks })).into_response())
}

async fn get_game(
    State(st): State<AppState>,
    Path(game_id): Path<String>,
    headers: HeaderMap,
    Query(q): Query<GameQuery>,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    let game = st
        .store
        .get_game(&game_id)?
        .ok_or_else(|| ApiError::not_found(format!("no game {game_id}")))?;
    if game.owner != user {
        return Err(ApiError::forbidden(format!(
            "game {game_id} is not yours and not shared with you"
        )));
    }
    let version = match q.version {
        Some(v) => v,
        None => st.store.latest_version(&game_id)?.unwrap_or(0),
    };
    let (rules_js, view_js) = st
        .store
        .get_version(&game_id, version)?
        .ok_or_else(|| ApiError::not_found(format!("game {game_id} has no version {version}")))?;
    let versions = st.store.list_versions(&game_id)?;
    Ok(Json(json!({
        "id": game.id, "owner": game.owner, "title": game.title,
        "version": version, "rules_js": rules_js, "view_js": view_js, "versions": versions,
    }))
    .into_response())
}

// ------------------------------------------------------------- matches

async fn create_match(
    State(st): State<AppState>,
    Path(game_id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<CreateMatchReq>,
) -> Result<Response, ApiError> {
    let _user = user_id(&headers)?;
    st.store
        .get_game(&game_id)?
        .ok_or_else(|| ApiError::not_found(format!("no game {game_id}")))?;
    let version = match req.version {
        Some(v) => v,
        None => st
            .store
            .latest_version(&game_id)?
            .ok_or_else(|| ApiError::bad("game has no versions to play: create one first"))?,
    };
    let cg = st.compiled(&game_id, version)?;
    if req.seats.is_empty() {
        return Err(ApiError::bad(format!(
            "seats are required: this game takes {} to {} seats, e.g. [{{\"kind\": \"human\"}}, {{\"kind\": \"cpu\", \"level\": 2}}]",
            cg.meta.players.min, cg.meta.players.max
        )));
    }
    if (req.seats.len() as i64) < cg.meta.players.min
        || (req.seats.len() as i64) > cg.meta.players.max
    {
        return Err(ApiError::bad(format!(
            "this game takes {} to {} seats, you asked for {}",
            cg.meta.players.min,
            cg.meta.players.max,
            req.seats.len()
        )));
    }
    let options = req.options.clone().unwrap_or_else(|| json!({}));
    if let Some(v) = &cg.options_validator {
        if let Err(e) = v.validate(&options) {
            return Err(ApiError::bad(format!(
                "match options do not match the game's options schema: {}",
                summarize(e)
            )));
        }
    }
    let mut seats = Vec::new();
    for (i, s) in req.seats.iter().enumerate() {
        if s.kind != "human" && s.kind != "cpu" {
            return Err(ApiError::bad(format!(
                "seat {i} has kind \"{}\": use \"human\" or \"cpu\" (agent seats come in a later phase)",
                s.kind
            )));
        }
        if let Some(level) = s.level {
            if !(1..=4).contains(&level) {
                return Err(ApiError::bad(format!(
                    "cpu level must be 1 to 4, got {level}"
                )));
            }
        }
        let name = s.name.clone().unwrap_or_else(|| match s.kind.as_str() {
            "cpu" => "Computer".to_string(),
            _ => s.user_id.clone().unwrap_or_default(),
        });
        seats.push(Seat {
            player: format!("p{i}"),
            kind: s.kind.clone(),
            user_id: s.user_id.clone(),
            level: s.level,
            name,
        });
    }
    let match_id = st.store.create_match(
        &game_id,
        version,
        &options,
        crate::store::new_seed(),
        &seats,
    )?;
    let all_claimed = seats
        .iter()
        .all(|s| s.kind != "human" || s.user_id.is_some());
    let mut status = "lobby".to_string();
    if all_claimed {
        status = try_start(&st, &match_id)?.unwrap_or_else(|| "lobby".to_string());
    }
    Ok((
        StatusCode::CREATED,
        Json(json!({ "match_id": match_id, "status": status })),
    )
        .into_response())
}

/// Start a fully-claimed lobby match: run `setup`, store the seq-0
/// snapshot, publish. Returns the new status, or None if still lobby.
/// Runs inside `spawn_blocking` contexts only.
pub(crate) fn try_start(st: &AppState, match_id: &str) -> Result<Option<String>, ApiError> {
    let m = st
        .store
        .get_match(match_id)?
        .ok_or_else(|| ApiError::not_found(format!("no match {match_id}")))?;
    if m.status != "lobby" {
        return Ok(Some(m.status));
    }
    let seats = st.store.list_seats(match_id)?;
    if seats
        .iter()
        .any(|s| s.kind == "human" && s.user_id.is_none())
    {
        return Ok(None);
    }
    let cg = st.compiled(&m.game_id, m.version)?;
    let players: Vec<String> = seats.iter().map(|s| s.player.clone()).collect();
    let seed = rng::derive(m.seed, -1, "setup");
    let state = st
        .engine
        .call(
            &current_rules(st, &m)?,
            seed,
            SLOW_DEADLINE,
            Call::Setup {
                players: &players,
                options: &m.options,
            },
        )
        .map_err(ApiError::engine)?;
    check_state_shape(&state, "game.setup").map_err(ApiError::bad)?;
    st.store.start_match(match_id, &state)?;
    st.hub.publish(match_id, 0);
    // The game may open on a cpu seat: let bots move before anyone answers,
    // and if they filled a whole batch, the rest of the match plays itself.
    let mut prog = Progress {
        state,
        seq: 0,
        status: "playing".to_string(),
    };
    if bots::advance(st, match_id, &cg, &seats, &mut prog) {
        bots::spawn_continuation(st, match_id);
    }
    Ok(Some(prog.status))
}

fn current_rules(st: &AppState, m: &Match) -> Result<String, ApiError> {
    st.store
        .get_version(&m.game_id, m.version)?
        .map(|(rules, _)| rules)
        .ok_or_else(|| {
            ApiError::internal(format!(
                "version {} of game {} is gone",
                m.version, m.game_id
            ))
        })
}

async fn join(
    State(st): State<AppState>,
    Path(match_id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<JoinReq>,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    // The pipeline for a match is its queue; joining starts the match, so
    // it takes the same lock a move would.
    let queue = st.queue(&match_id);
    let st2 = st.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<Value, ApiError> {
        let _g = queue.lock().unwrap_or_else(|p| p.into_inner());
        let m = st2
            .store
            .get_match(&match_id)?
            .ok_or_else(|| ApiError::not_found(format!("no match {match_id}")))?;
        if m.status != "lobby" {
            return Err(ApiError::conflict(
                "the match has already started: no seat is open; ask for a new match",
            ));
        }
        let name = req.name.unwrap_or_else(|| user.clone());
        let outcome = st2.store.join_seat(&match_id, &req.seat, &user, &name)?;
        match outcome {
            JoinOutcome::NoSuchSeat => {
                let seats = st2.store.list_seats(&match_id)?;
                let ids: Vec<&str> = seats.iter().map(|s| s.player.as_str()).collect();
                Err(ApiError::not_found(format!(
                    "no seat \"{}\" in this match: seats are {}",
                    req.seat,
                    ids.join(", ")
                )))
            }
            JoinOutcome::NotHuman => Err(ApiError::bad(format!(
                "seat {} is a computer seat: the game's bot plays it",
                req.seat
            ))),
            JoinOutcome::Taken => Err(ApiError::conflict(format!(
                "seat {} is taken by another user",
                req.seat
            ))),
            JoinOutcome::AlreadyYou | JoinOutcome::Joined => {
                let status = try_start(&st2, &match_id)?.unwrap_or_else(|| "lobby".to_string());
                Ok(json!({ "match_id": match_id, "seat": req.seat, "status": status }))
            }
        }
    })
    .await
    .map_err(|_| ApiError::internal("match worker died"))??;
    Ok(Json(out).into_response())
}

async fn get_match(
    State(st): State<AppState>,
    Path(match_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    Ok(Json(match_summary(&st, &user, &match_id)?).into_response())
}

/// What a caller may see of one match: its status, the seats, and the view
/// for the seat they hold. `get_match` and the MCP tools both answer from
/// here, so there is one place that decides who sees what.
pub(crate) fn match_summary(st: &AppState, user: &str, match_id: &str) -> Result<Value, ApiError> {
    let m = st
        .store
        .get_match(match_id)?
        .ok_or_else(|| {
            // The same sentence a move answers with: whoever lost the id gets
            // the same way back, whichever door they came in.
            ApiError::not_found(format!(
                "no match {match_id}: open one with game_play, or check the id it answered with"
            ))
        })?;
    let game = st
        .store
        .get_game(&m.game_id)?
        .ok_or_else(|| ApiError::internal("match points at a missing game"))?;
    let seat = st.store.seat_for_user(match_id, user)?;
    if seat.is_none() && game.owner != user {
        return Err(ApiError::forbidden("you hold no seat in this match and are not the game's author: there is no view for you"));
    }
    let seats = st.store.list_seats(match_id)?;
    let you = seat.as_ref().map(|s| s.player.as_str());
    let view = if m.status == "lobby" {
        Value::Null
    } else {
        views::view_for(&m.snapshot, you, m.seq)
    };
    Ok(json!({
        "match_id": m.id, "game_id": m.game_id, "version": m.version,
        "status": m.status, "seq": m.seq, "seats": views::seats_frame(&seats), "view": view,
    }))
}

async fn post_move(
    State(st): State<AppState>,
    Path(match_id): Path<String>,
    headers: HeaderMap,
    Json(req): Json<MoveReq>,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    let queue = st.queue(&match_id);
    let st2 = st.clone();
    let seq = tokio::task::spawn_blocking(move || -> Result<i64, ApiError> {
        let _g = queue.lock().unwrap_or_else(|p| p.into_inner());
        apply_move(&st2, &user, &match_id, &req)
    })
    .await
    .map_err(|_| ApiError::internal("match worker died"))??;
    Ok(Json(json!({ "ok": true, "seq": seq })).into_response())
}

/// The move pipeline under the match's queue, for a caller that is already on
/// a blocking thread: the MCP dispatch runs on one, and `apply_move` may hand
/// a match of cpu seats to the continuation driver from right here.
pub(crate) fn move_under_queue(
    st: &AppState,
    user: &str,
    match_id: &str,
    req: &MoveReq,
) -> Result<i64, ApiError> {
    let queue = st.queue(match_id);
    let _g = queue.lock().unwrap_or_else(|p| p.into_inner());
    apply_move(st, user, match_id, req)
}

/// The enforcement order itself. The whole pipeline runs under the
/// match's queue, so one move lands at a time.
fn apply_move(st: &AppState, user: &str, match_id: &str, req: &MoveReq) -> Result<i64, ApiError> {
    let m = st
        .store
        .get_match(match_id)?
        .ok_or_else(|| {
            ApiError::not_found(format!(
                "no match {match_id}: open one with game_play, or check the id it answered with"
            ))
        })?;
    // 1. seat belongs to the caller
    let seat = st.store.seat_for_user(match_id, user)?.ok_or_else(|| {
        // Both ways in, because a phone and a chat model hit this gate with
        // the same request and can each act on only one of them.
        ApiError::forbidden(format!(
            "you hold no seat in this match: join it with POST /matches/{match_id}/join {{\"seat\": \"p0\"}}, or open your own with game_play"
        ))
    })?;
    match m.status.as_str() {
        "playing" => {}
        "lobby" => {
            return Err(ApiError::conflict(
                "the match has not started: seats are still open; join a seat to start it",
            ))
        }
        _ => {
            return Err(ApiError::conflict(
                "the match is over: moves are no longer accepted",
            ))
        }
    }
    // expect_seq: a stale screen answers 409, not a double apply
    if let Some(expect) = req.expect_seq {
        if expect != m.seq {
            return Err(ApiError::conflict_seq(
                format!(
                    "stale move: the match is at seq {}, you expected {expect}",
                    m.seq
                ),
                m.seq,
            ));
        }
    }
    let cg = st.compiled(&m.game_id, m.version)?;
    // 2. the move name exists
    if !cg.validators.contains_key(&req.move_name) {
        return Err(ApiError::bad(format!(
            "unknown move \"{}\": this game has moves: {}",
            req.move_name,
            cg.move_names.join(", ")
        )));
    }
    // 3. args match the move's JSON Schema
    if let Err(e) = cg.validators[&req.move_name].validate(&req.args) {
        return Err(ApiError::bad(format!(
            "args for move \"{}\" do not match its schema: {}",
            req.move_name,
            summarize(e)
        )));
    }
    // 4. the caller is in active(state)
    let rules_js = current_rules(st, &m)?;
    let active_seed = rng::derive(m.seed, m.seq, "active");
    let active_val = st
        .engine
        .call(
            &rules_js,
            active_seed,
            MOVE_DEADLINE,
            Call::Active { state: &m.snapshot },
        )
        .map_err(ApiError::engine)?;
    let active: Vec<String> = active_val
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default();
    if active.is_empty() {
        // The game says nobody may move; end the match and say so.
        let mut state = m.snapshot.clone();
        if let Some(public) = state.get_mut("public").and_then(|p| p.as_object_mut()) {
            public.insert("over".into(), json!(true));
        }
        st.store.finish_match(match_id, m.seq, &state)?;
        st.hub.publish(match_id, m.seq as u64);
        return Err(ApiError::conflict(
            "the match is over: no player has a legal turn",
        ));
    }
    if !active.contains(&seat.player) {
        let seats = st.store.list_seats(match_id)?;
        let who: Vec<String> = active
            .iter()
            .map(|p| {
                seats
                    .iter()
                    .find(|s| &s.player == p)
                    .map(|s| format!("{p} ({})", s.name))
                    .unwrap_or_else(|| p.clone())
            })
            .collect();
        return Err(ApiError::forbidden(format!(
            "not your turn: {} to move",
            who.join(" or ")
        )));
    }
    // 5. run: the game returns state or invalid(message)
    let next_seq = m.seq + 1;
    let move_seed = rng::derive(m.seed, next_seq, "move");
    let state = st
        .engine
        .call(
            &rules_js,
            move_seed,
            MOVE_DEADLINE,
            Call::Run {
                state: &m.snapshot,
                player: &seat.player,
                move_name: &req.move_name,
                args: &req.args,
            },
        )
        .map_err(ApiError::engine)?;
    // 6. public present, 7. state size
    check_state_shape(&state, &format!("game.moves.{}.run", req.move_name))
        .map_err(ApiError::bad)?;
    // 8. commit, bump seq, publish
    let over = views::is_over(&state);
    let status = if over { "over" } else { "playing" };
    let commit = MoveCommit {
        next_seq,
        snapshot: &state,
        status,
        player: &seat.player,
        move_name: &req.move_name,
        args: &req.args,
    };
    st.store.commit_move(match_id, &commit)?;
    st.hub.publish(match_id, next_seq as u64);
    if over {
        return Ok(next_seq);
    }
    // A cpu seat next to move answers now, under the same queue.
    let seats = st.store.list_seats(match_id)?;
    let mut prog = Progress {
        state,
        seq: next_seq,
        status: status.to_string(),
    };
    if bots::advance(st, match_id, &cg, &seats, &mut prog) {
        // The batch filled up with a cpu seat still to move: nobody human is
        // waiting on this match, so it plays on without another request.
        bots::spawn_continuation(st, match_id);
    }
    Ok(prog.seq)
}

async fn resign(
    State(st): State<AppState>,
    Path(match_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    let queue = st.queue(&match_id);
    let st2 = st.clone();
    let out = tokio::task::spawn_blocking(move || -> Result<i64, ApiError> {
        let _g = queue.lock().unwrap_or_else(|p| p.into_inner());
        let m = st2
            .store
            .get_match(&match_id)?
            .ok_or_else(|| ApiError::not_found(format!("no match {match_id}")))?;
        let seat = st2.store.seat_for_user(&match_id, &user)?.ok_or_else(|| {
            ApiError::forbidden("you hold no seat in this match: only players can resign")
        })?;
        if m.status != "playing" {
            return Err(ApiError::conflict(format!(
                "the match is {} resigning makes no sense",
                m.status
            )));
        }
        let seats = st2.store.list_seats(&match_id)?;
        // Two-seat games hand the win to the other seat; larger games let
        // the rules say who won, which they have not.
        let winner = if seats.len() == 2 {
            seats
                .iter()
                .find(|s| s.player != seat.player)
                .map(|s| json!(s.player))
                .unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        let mut state = m.snapshot.clone();
        if let Some(public) = state.get_mut("public").and_then(|p| p.as_object_mut()) {
            public.insert("over".into(), json!(true));
            if public.get("winner").map(|w| w.is_null()).unwrap_or(true) {
                public.insert("winner".into(), winner);
            }
        }
        let next_seq = m.seq + 1;
        let commit = MoveCommit {
            next_seq,
            snapshot: &state,
            status: "over",
            player: &seat.player,
            move_name: "resign",
            args: &json!({}),
        };
        st2.store.commit_move(&match_id, &commit)?;
        st2.hub.publish(&match_id, next_seq as u64);
        Ok(next_seq)
    })
    .await
    .map_err(|_| ApiError::internal("match worker died"))??;
    Ok(Json(json!({ "ok": true, "seq": out })).into_response())
}

async fn move_log(
    State(st): State<AppState>,
    Path(match_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    let m = st
        .store
        .get_match(&match_id)?
        .ok_or_else(|| ApiError::not_found(format!("no match {match_id}")))?;
    let game = st
        .store
        .get_game(&m.game_id)?
        .ok_or_else(|| ApiError::internal("match points at a missing game"))?;
    let seat = st.store.seat_for_user(&match_id, &user)?;
    if seat.is_none() && game.owner != user {
        return Err(ApiError::forbidden(
            "the move log is for the players and the game's author",
        ));
    }
    let reveal = m.status == "over";
    let rows = st.store.move_log(&match_id)?;
    let moves: Vec<Value> = rows
        .into_iter()
        .map(|(seq, player, move_name, args)| {
            json!({ "seq": seq, "player": player, "move": move_name, "args": if reveal { args } else { Value::Null } })
        })
        .collect();
    Ok(
        Json(json!({ "match_id": m.id, "status": m.status, "seq": m.seq, "moves": moves }))
            .into_response(),
    )
}

// ------------------------------------------------------------------- SSE

async fn events(
    State(st): State<AppState>,
    Path(match_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user = user_id(&headers)?;
    let m = st
        .store
        .get_match(&match_id)?
        .ok_or_else(|| ApiError::not_found(format!("no match {match_id}")))?;
    let game = st
        .store
        .get_game(&m.game_id)?
        .ok_or_else(|| ApiError::internal("match points at a missing game"))?;
    let seat = st.store.seat_for_user(&match_id, &user)?;
    let you = seat.map(|s| s.player);
    if you.is_none() && game.owner != user {
        return Err(ApiError::forbidden(
            "you hold no seat in this match and are not the game's author: no stream for you",
        ));
    }
    // Subscribe before the first read: a commit between the two is caught
    // by the pending bump, and every frame is a whole view anyway.
    let mut rx = st.hub.subscribe(&match_id);
    let st2 = st.clone();
    let id = match_id.clone();
    let stream = async_stream::stream! {
        let mut last_seq: Option<i64> = None;
        let mut last_seats: Option<String> = None;
        loop {
            let st3 = st2.clone();
            let id3 = id.clone();
            let cur = tokio::task::spawn_blocking(move || -> Result<Option<(Match, Vec<Seat>)>, String> {
                let m = st3.store.get_match(&id3)?;
                match m {
                    Some(m) => Ok(Some((m, st3.store.list_seats(&id3)?))),
                    None => Ok(None),
                }
            })
            .await;
            let cur = match cur {
                Ok(Ok(Some(pair))) => pair,
                _ => break,
            };
            let (m, seats) = cur;
            let seats_json = views::seats_frame(&seats).to_string();
            if last_seats.as_deref() != Some(seats_json.as_str()) {
                last_seats = Some(seats_json.clone());
                yield Ok::<_, Infallible>(Event::default().event("seats").data(seats_json));
            }
            if m.status != "lobby" && last_seq != Some(m.seq) {
                last_seq = Some(m.seq);
                let frame = json!({ "seq": m.seq, "view": views::view_for(&m.snapshot, you.as_deref(), m.seq) });
                yield Ok::<_, Infallible>(Event::default().event("view").data(frame.to_string()));
            }
            if m.status == "over" {
                let frame = json!({ "winner": views::winner_of(&m.snapshot), "seq": m.seq });
                yield Ok::<_, Infallible>(Event::default().event("over").data(frame.to_string()));
                break;
            }
            match rx.recv().await {
                Ok(_) => continue,
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    };
    Ok(Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response())
}

/// First schema error with its instance path, one line. The MCP tools word
/// their argument refusals with this too.
pub(crate) fn summarize(e: jsonschema::ValidationError<'_>) -> String {
    let path = e.instance_path().to_string();
    if path.is_empty() || path == "/" {
        e.to_string()
    } else {
        format!("{path}: {e}")
    }
}
