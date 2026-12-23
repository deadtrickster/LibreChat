//! The MCP surface: the authoring tools a model calls, and the App view a
//! match renders in the chat.
//!
//! Transport is streamable HTTP with one endpoint, `POST /mcp`: a JSON-RPC
//! message (or a batch) in, one JSON answer back, `202` for a notification.
//! It is written by hand rather than pulled in as an SDK on purpose — see the
//! README. The whole surface is six methods, the crate already had axum and
//! serde_json, and every refusal this server makes has to be one sentence a
//! mid-size local model can act on, which is easier to guarantee when the
//! error type is ours.
//!
//! Identity is the `X-User-Id` header the LibreChat api sets, proved by a
//! service token the operator points at with `GAMES_MCP_TOKEN_FILE`. The
//! token is read once at start, compared byte for byte, and never logged: a
//! request that fails it gets the same sentence whether the token was wrong
//! or absent.
//!
//! The App view is the MCP Apps contract this fork already ships: a tool
//! declares `_meta.ui.resourceUri`, the host reads that `ui://` resource —
//! which answers `resources/read` under `text/html;profile=mcp-app` against a
//! server that declared the `resources` capability — and renders it in a
//! sandboxed frame. The frame calls tools back through the host bridge with
//! the RAW tool name, and a tool whose `_meta.ui.visibility` is `["app"]` is
//! callable from the frame and never offered to the model.

use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use serde_json::{json, Value};

use crate::app_view;
use crate::authoring;
use crate::http::{ApiError, AppState};
use crate::templates;

pub const SERVER_NAME: &str = "games";
pub const SERVER_VERSION: &str = "1.0.0";
/// What a `resources/read` must answer for the host to render the document
/// as an App rather than show it as text.
pub const APP_MIME: &str = "text/html;profile=mcp-app";
/// The one App document. The host binds a view to a TOOL, not to a result,
/// so a match of any template is the same document: it picks its renderer
/// from `view_kind` in the tool result it is handed. See `app_view`.
pub const BOARD_URI: &str = "ui://games/board";

/// The rules.js contract, in the tool description: a model authoring a game
/// has never seen this repository, and everything it needs is here or in the
/// template it started from.
const RULES_REFERENCE: &str = "rules.js declares one object and the sandbox calls into it:\n\
const game = {\n\
  name: 'Sea battle',\n\
  players: { min: 2, max: 2 },\n\
  options: { /* JSON Schema for match options, optional */ },\n\
  setup: function (ctx) { return { public: {}, secret: { p0: {} }, hidden: {} }; },\n\
  active: function (state) { return ['p0']; },\n\
  moves: { fire: { args: { /* JSON Schema */ }, run: function (state, ctx) { return state; } } },\n\
  bot: function (state, player, random, level) { return { move: 'fire', args: {} }; }\n\
};\n\
setup gets ctx = { players: ['p0','p1'], options, random }; a move's run gets ctx = { player, args, random }.\n\
- run returns the WHOLE state, or invalid('one sentence the player reads').\n\
- public reaches everyone, secret[player] only that seat, hidden nobody. A state over 256 KB is refused.\n\
- When the game ends set public.over = true and public.winner to a player id or 'draw'; active returns [] then.\n\
- The sandbox has no loader, no network and no console. Math.random is seeded per call and `lib` is the \
only thing importable: lib.Chess, lib.chessAI, lib.grid (same, key, inside), lib.versions.\n\
- Declare every constant ABOVE `const game`. The file is evaluated as written, so a var below it is \
still undefined when the args schemas inside game are assembled, and the service then refuses every move.\n\
- An args schema is a JSON Schema subset: type, properties, required, enum, minimum, maximum, items, \
additionalProperties.\n\
Write one sentence per refusal and name what to do next: 'ship 3 (length 2) at row 7, col 6 pointing v \
runs off the 8x8 board: keep it inside rows and columns 0-7'.";

/// What the model is told at `initialize`. LibreChat does not show this to
/// the model today, so the same text is on `game_create` as well; it is here
/// for the hosts that do read it.
const INSTRUCTIONS: &str = "You author and play games on this server. Start from a template rather \
than from nothing: game_create with a template slug returns a game that already plays, and \
game_update then changes it. A template ships with lobby options — the board size, the fleet, the \
speed — and those are set when the match opens, in game_play's options: you do not rewrite a \
template to make the board bigger, and game_create and game_get tell you which options a game \
accepts. Check your own rules with game_test before you tell anyone they work: \
it plays a move list and answers what each seat would see at every step. A template you took \
unchanged needs no test: game_create already compiled it and ran its setup, and the template \
ships with its own tests, so spend a test on rules you wrote. game_play opens a match and \
puts the board on screen for the user. Every error this server returns is one sentence: read it, fix \
that, call again.\n\n";

/// The service token. `None` means the MCP surface is closed: an authoring
/// tool that can create and play games as any user id does not open itself to
/// a network by default.
#[derive(Clone)]
pub struct McpConfig {
    token: Option<Vec<u8>>,
}

impl McpConfig {
    pub fn off() -> Self {
        McpConfig { token: None }
    }

    /// Read the token once, at start. A file that is missing or empty is a
    /// startup failure, not a surface that silently opens.
    pub fn from_token_file(path: &str) -> Result<Self, String> {
        let raw = std::fs::read_to_string(path)
            .map_err(|e| format!("cannot read the MCP service token from {path}: {e}"))?;
        let token = raw.trim().as_bytes().to_vec();
        if token.is_empty() {
            return Err(format!(
                "the MCP service token file {path} is empty: put one line in it and restart"
            ));
        }
        Ok(McpConfig { token: Some(token) })
    }

    pub fn enabled(&self) -> bool {
        self.token.is_some()
    }

    /// `Authorization: Bearer <token>`, compared without a side channel and
    /// without ever putting the token in a message.
    fn accepts(&self, headers: &HeaderMap) -> bool {
        let Some(want) = self.token.as_deref() else {
            return false;
        };
        let Some(got) = headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
        else {
            return false;
        };
        let got = got.strip_prefix("Bearer ").unwrap_or(got).as_bytes();
        constant_time_eq(got, want)
    }
}

/// Written by hand so the token can never reach a log line, a `dbg!` or a
/// panic message that prints the config.
impl std::fmt::Debug for McpConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "McpConfig({})",
            if self.token.is_some() {
                "open"
            } else {
                "closed"
            }
        )
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let n = a.len().max(b.len());
    let mut diff = a.len() ^ b.len();
    for i in 0..n {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        diff |= (x ^ y) as usize;
    }
    diff == 0
}

/// Merged into the service's own router, which supplies the state.
pub fn router() -> Router<AppState> {
    Router::new().route("/mcp", post(mcp_post).get(mcp_get))
}

/// No server-to-client stream: the App frame talks to the host, not to us,
/// and a move arrives as a request. 405 is the answer the spec offers for
/// exactly this case, and the fork's client carries on after it.
async fn mcp_get() -> Response {
    (
        StatusCode::METHOD_NOT_ALLOWED,
        Json(json!({ "error": "the games MCP server streams nothing: send your JSON-RPC to POST /mcp" })),
    )
        .into_response()
}

async fn mcp_post(State(st): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    if !st.mcp.enabled() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "the MCP surface is closed: point GAMES_MCP_TOKEN_FILE at a file \
                                    holding the service token, and add that token to the games server \
                                    in librechat.yaml" })),
        )
            .into_response();
    }
    if !st.mcp.accepts(&headers) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "the service token is missing or wrong: the games MCP server needs \
                                    Authorization: Bearer <the token in GAMES_MCP_TOKEN_FILE>" })),
        )
            .into_response();
    }
    let user = headers
        .get("X-User-Id")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let parsed: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            return Json(rpc_error(
                Value::Null,
                -32700,
                format!("that is not JSON-RPC: {e} — send one JSON-RPC object, or an array of them, to POST /mcp"),
            ))
            .into_response()
        }
    };
    let st2 = st.clone();
    let out = tokio::task::spawn_blocking(move || dispatch_all(&st2, user.as_deref(), &parsed))
        .await
        .map_err(|_| {
            rpc_error(
                Value::Null,
                -32603,
                "the games worker died mid-request: try again",
            )
        });
    match out {
        Err(e) => Json(e).into_response(),
        Ok(None) => StatusCode::ACCEPTED.into_response(),
        Ok(Some(v)) => Json(v).into_response(),
    }
}

/// A batch answers with the batch's replies; a batch of notifications answers
/// with nothing, which the caller renders as `202`.
fn dispatch_all(st: &AppState, user: Option<&str>, msg: &Value) -> Option<Value> {
    if let Some(batch) = msg.as_array() {
        let out: Vec<Value> = batch.iter().filter_map(|m| dispatch(st, user, m)).collect();
        return if out.is_empty() {
            None
        } else {
            Some(json!(out))
        };
    }
    dispatch(st, user, msg)
}

fn dispatch(st: &AppState, user: Option<&str>, msg: &Value) -> Option<Value> {
    let method = msg.get("method").and_then(|m| m.as_str());
    let id = msg.get("id").cloned().unwrap_or(Value::Null);
    let has_id = msg.get("id").is_some();
    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));
    // A notification gets no answer, whatever it says: replying to a message
    // with no id is how a server invents a response nobody asked for.
    if !has_id {
        return None;
    }
    let Some(method) = method else {
        return Some(rpc_error(
            id,
            -32600,
            "that message has no method: send {\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\"}",
        ));
    };
    match method {
        "initialize" => Some(rpc_ok(
            id,
            json!({
                "protocolVersion": params
                    .get("protocolVersion")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("2025-06-18"),
                "capabilities": {
                    "tools": {"listChanged": false},
                    // A client refuses resources/read against a server that
                    // did not declare it, and the App document is a resource.
                    "resources": {"listChanged": false},
                },
                "serverInfo": {
                    "name": SERVER_NAME,
                    "title": "Games",
                    "version": SERVER_VERSION,
                },
                "instructions": format!("{INSTRUCTIONS}{RULES_REFERENCE}"),
            }),
        )),
        "ping" => Some(rpc_ok(id, json!({}))),
        "tools/list" => Some(rpc_ok(id, json!({ "tools": wire_tools() }))),
        "resources/list" => Some(rpc_ok(
            id,
            json!({
                "resources": [{
                    "uri": BOARD_URI,
                    "name": "Game board",
                    "title": "Game board",
                    "mimeType": APP_MIME,
                    "description": "The board for the match game_play opened: it draws the seat's \
                                    own view and sends taps back as game_move.",
                }]
            }),
        )),
        "resources/templates/list" => Some(rpc_ok(id, json!({ "resourceTemplates": [] }))),
        "prompts/list" => Some(rpc_ok(id, json!({ "prompts": [] }))),
        "resources/read" => {
            let uri = params.get("uri").and_then(|v| v.as_str()).unwrap_or("");
            if uri != BOARD_URI {
                return Some(rpc_error(
                    id,
                    -32002,
                    format!("there is no resource {uri:?}: this server serves {BOARD_URI}"),
                ));
            }
            Some(rpc_ok(
                id,
                json!({ "contents": [{
                    "uri": BOARD_URI,
                    "mimeType": APP_MIME,
                    "text": app_view::board_document(),
                }] }),
            ))
        }
        "tools/call" => Some(tools_call(st, user, id, &params)),
        other => Some(rpc_error(
            id,
            -32601,
            format!(
                "this server has no method {other:?}: it answers initialize, ping, tools/list, \
                 tools/call, resources/list and resources/read"
            ),
        )),
    }
}

fn tools_call(st: &AppState, user: Option<&str>, id: Value, params: &Value) -> Value {
    let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let args = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    if !args.is_object() {
        return tool_error(
            id,
            "arguments must be an object of the tool's fields, not a string or a list",
        );
    }
    if find_tool(name).is_none() {
        return rpc_error(
            id,
            -32602,
            format!(
                "there is no tool {name:?}: this server has {}",
                tool_names().join(", ")
            ),
        );
    }
    // The schema a model was handed is the schema the call is checked
    // against, so a wrong field name comes back as one sentence naming it
    // rather than as a tool that did something else.
    if let Err(e) = validators()[name].validate(&args) {
        return tool_error(
            id,
            format!(
                "{} does not match its arguments: {}",
                name,
                crate::http::summarize(e)
            ),
        );
    }
    let Some(user) = user else {
        return tool_error(
            id,
            "X-User-Id is missing: add headers: { X-User-Id: '{{LIBRECHAT_USER_ID}}' } to the \
             games server in librechat.yaml so the service knows who is playing",
        );
    };
    match authoring::call(st, user, name, &args) {
        Ok(out) => {
            let mut result = json!({
                "content": [{ "type": "text", "text": out.text }],
                "structuredContent": out.data,
                "isError": false,
            });
            // The host binds the view from the tool declaration; the copy on
            // the result is for a host that reads it here instead.
            if name == authoring::TOOL_PLAY {
                result["_meta"] = json!({ "ui": { "resourceUri": BOARD_URI } });
            }
            rpc_ok(id, result)
        }
        Err(err) => tool_failure(id, err),
    }
}

/// A refusal is a tool result with `isError`, not a protocol error: the model
/// is meant to read the sentence and correct itself. The body travels again as
/// `structuredContent` so the App frame gets the `seq` a stale move returns.
fn tool_failure(id: Value, err: ApiError) -> Value {
    let sentence = err
        .body
        .get("error")
        .and_then(|v| v.as_str())
        .unwrap_or("the games service refused the call")
        .to_owned();
    rpc_ok(
        id,
        json!({
            "content": [{ "type": "text", "text": sentence }],
            "structuredContent": err.body,
            "isError": true,
        }),
    )
}

// ------------------------------------------------------------------ tools

pub struct Tool {
    pub name: &'static str,
    pub title: &'static str,
    /// Owned because `game_create` carries the rules reference, which is a
    /// constant of this file rather than a literal it can be concatenated with.
    pub description: String,
    pub schema: Value,
    /// `["app"]` for a tool the App frame calls through the host bridge and
    /// the model is never offered; `None` means both scopes, which is the
    /// protocol's default when the field is absent.
    pub visibility: Option<&'static [&'static str]>,
    /// Set on the tool that opens a view, per the MCP Apps contract.
    pub app_uri: Option<&'static str>,
}

const APP_ONLY: &[&str] = &["app"];

fn obj(properties: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

/// The tool table. Nothing here starts with `games_`: the fork's catalog
/// strips a leading `<server>_` from a tool key, so a tool named that way
/// would be advertised to the model under a different name than the App
/// frame sends back through the bridge.
pub fn tool_list() -> Vec<Tool> {
    let template_enum: Vec<&str> = templates::slugs();
    let tools = vec![
        Tool {
            name: "game_create",
            title: "Create a game",
            description: format!(
                "Create a game and return its id and version. Start from a template: with only a \
                 title and a template you get a game that already plays, which you then change \
                 with game_update. With rules_js you write the game yourself.\n\n{RULES_REFERENCE}"
            ),
            schema: obj(
                json!({
                    "title": { "type": "string", "description": "the game's short name, shown to the player" },
                    "template": {
                        "type": "string",
                        "enum": template_enum,
                        "description": "start from this shipped template; ignored when rules_js is given",
                    },
                    "rules_js": { "type": "string", "description": "the whole rules file; required when template is not given" },
                    "view_js": {
                        "type": "string",
                        "description": "the gamekit view for a browser frame; the template's own view is used when it is left out",
                    },
                }),
                &["title"],
            ),
            visibility: None,
            app_uri: None,
        },
        Tool {
            name: "game_update",
            title: "Change a game",
            description: "Change one half of a game you authored and get a new version. A match keeps \
                          the version it started on, so an update never moves a game that is being \
                          played. Leave a field out to keep what it says today. The same checks run as \
                          on game_create, and a rule that does not pass is refused with its sentence. rules_js is the whole file, so it is the expensive way to change a number: if the number is one of the game's lobby options, set it in game_play instead of rewriting it."
                .to_string(),
            schema: obj(
                json!({
                    "game_id": { "type": "string" },
                    "rules_js": { "type": "string", "description": "the whole new rules file" },
                    "view_js": { "type": "string" },
                    "note": { "type": "string", "description": "what changed, one line; it shows in game_get's version list" },
                }),
                &["game_id"],
            ),
            visibility: None,
            app_uri: None,
        },
        Tool {
            name: "game_test",
            title: "Play-test a game",
            description: "Run a game's rules on a scratch board and answer what every seat would see \
                          after every step. Nothing is stored and no match is opened. Call this before \
                          you tell anyone a game works: it is where a wrong schema, a turn that never \
                          passes or a seat seeing too much shows up. It stops at the first refusal and \
                          keeps the steps that ran."
                .to_string(),
            schema: obj(
                json!({
                    "game_id": { "type": "string" },
                    "version": { "type": "integer", "description": "defaults to the newest version" },
                    "seats": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 4,
                        "description": "how many seats to set up, p0..p<seats-1>; the game's minimum unless given",
                    },
                    "options": { "type": "object", "description": "match options, e.g. {\"size\": 10, \"ships\": [4,3,3,2,2]}" },
                    "moves": {
                        "type": "array",
                        "maxItems": 200,
                        "items": {
                            "type": "object",
                            "properties": {
                                "player": { "type": "string", "description": "p0, p1, ..." },
                                "move": { "type": "string" },
                                "args": { "type": "object" },
                            },
                            "required": ["player", "move"],
                            "additionalProperties": false,
                        },
                    },
                }),
                &["game_id"],
            ),
            visibility: None,
            app_uri: None,
        },
        Tool {
            name: "game_get",
            title: "Read a game",
            description: "Read a game you authored: its title, every version with its note, and the \
                          rules and view source of one version. Read it back before you change it — \
                          game_update sends the whole file, not a patch."
                .to_string(),
            schema: obj(
                json!({
                    "game_id": { "type": "string" },
                    "version": { "type": "integer", "description": "defaults to the newest version" },
                }),
                &["game_id"],
            ),
            visibility: None,
            app_uri: None,
        },
        Tool {
            name: "game_play",
            title: "Open a match",
            description: "Open a match and put its board on screen for the user. You take the first \
                          human seat and the seats you list fill the rest, so \
                          seats: [{kind: \"cpu\", level: 2}] is the user against the computer, and a game \
                          that takes one seat opens with the user alone. The \
                          answer carries your own seat's view; the frame the user sees calls game_move \
                          when they tap it."
                .to_string(),
            schema: obj(
                json!({
                    "game_id": { "type": "string" },
                    "version": { "type": "integer", "description": "defaults to the newest version" },
                    "seats": {
                        "type": "array",
                        "maxItems": 4,
                        "description": "the seats in order: the first is yours, the rest are as you list them",
                        "items": {
                            "type": "object",
                            "properties": {
                                "kind": { "type": "string", "enum": ["human", "cpu"] },
                                "level": { "type": "integer", "minimum": 1, "maximum": 4, "description": "cpu strength" },
                                "name": { "type": "string" },
                            },
                            "required": ["kind"],
                            "additionalProperties": false,
                        },
                    },
                    "options": { "type": "object", "description": "the lobby for this match: the keys the game's options_schema (answered by game_create and game_get) lists — a bigger board or a different fleet goes here, not into a rewritten template" },
                }),
                &["game_id"],
            ),
            visibility: None,
            app_uri: Some(BOARD_URI),
        },
        Tool {
            name: "game_move",
            title: "Make a move",
            description: "Make one move in an open match, from the seat the caller holds. The board on \
                          screen calls this when the player taps it; the answer is that seat's fresh \
                          view, so the frame repaints from it."
                .to_string(),
            schema: obj(
                json!({
                    "match_id": { "type": "string" },
                    "move": { "type": "string" },
                    "args": { "type": "object" },
                    "expect_seq": {
                        "type": "integer",
                        "description": "the seq the screen drew: a stale board answers with a conflict instead of moving twice",
                    },
                }),
                &["match_id", "move"],
            ),
            visibility: Some(APP_ONLY),
            app_uri: None,
        },
        Tool {
            name: "game_state",
            title: "Read the match",
            description: "Read an open match's fresh view for the caller's seat: its status, seats and \
                          the moves the rules declare. The board on screen calls this to catch up \
                          after a reconnect."
                .to_string(),
            schema: obj(
                json!({ "match_id": { "type": "string" } }),
                &["match_id"],
            ),
            visibility: Some(APP_ONLY),
            app_uri: None,
        },
    ];
    tools
}

fn find_tool(name: &str) -> Option<Tool> {
    tool_list().into_iter().find(|t| t.name == name)
}

fn tool_names() -> Vec<&'static str> {
    tool_list().into_iter().map(|t| t.name).collect()
}

/// The compiled form of every tool's schema, built once from the table. A
/// schema that would not compile is a bug in this file, and `every_tool_schema_compiles`
/// is the test that catches it.
fn validators() -> &'static std::collections::HashMap<&'static str, jsonschema::Validator> {
    use std::collections::HashMap;
    use std::sync::OnceLock;
    static CACHE: OnceLock<HashMap<&'static str, jsonschema::Validator>> = OnceLock::new();
    CACHE.get_or_init(|| {
        tool_list()
            .into_iter()
            .map(|t| {
                (
                    t.name,
                    jsonschema::validator_for(&t.schema).expect("a tool schema must compile"),
                )
            })
            .collect()
    })
}

/// The wire form of one tool: `name`, `title`, `description`, `inputSchema`,
/// and `_meta.ui` only when there is something to say.
fn wire(tool: &Tool) -> Value {
    // The host reads this at `_meta.ui`, one level below `_meta`. A
    // `resourceUri` sitting at `_meta` is a tool card with no board, and
    // nothing complains about it anywhere.
    let mut ui = serde_json::Map::new();
    if let Some(uri) = tool.app_uri {
        ui.insert("resourceUri".into(), json!(uri));
    }
    if let Some(v) = tool.visibility {
        ui.insert("visibility".into(), json!(v));
    }
    let mut out = json!({
        "name": tool.name,
        "title": tool.title,
        "description": tool.description,
        "inputSchema": tool.schema,
    });
    if !ui.is_empty() {
        out["_meta"] = json!({ "ui": Value::Object(ui) });
    }
    out
}

/// Every tool as the wire answers with it, so a test can assert the shape
/// rules on what a client actually gets.
pub fn wire_tools() -> Vec<Value> {
    tool_list().iter().map(wire).collect()
}

fn rpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    // A JSON-RPC-level failure: the request itself was not something this
    // server can answer. Its message is one sentence for the same reason a
    // tool refusal is: a model reads this too.
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": code, "message": message.into() },
    })
}

fn rpc_ok(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

/// A tool that refused: `isError` with the sentence as its text, so the model
/// reads it as the tool's answer rather than as a transport failure.
fn tool_error(id: Value, sentence: impl Into<String>) -> Value {
    let sentence: String = sentence.into();
    rpc_ok(
        id,
        json!({
            "content": [{ "type": "text", "text": sentence }],
            "isError": true,
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_tool_schema_compiles() {
        // `validators` panics on a schema it cannot build, so building the map
        // is the test, and it runs before any request can hit it.
        let built = validators();
        assert_eq!(built.len(), tool_list().len(), "one validator per tool");
    }

    #[test]
    fn no_tool_name_would_be_renamed_by_the_host() {
        for tool in tool_list() {
            assert!(
                !tool.name.starts_with("games_"),
                "{} would reach the model under another name",
                tool.name
            );
            assert!(
                !tool.description.is_empty(),
                "{} has no description",
                tool.name
            );
            assert_eq!(tool.schema["type"], "object", "{} schema", tool.name);
            assert_eq!(
                tool.schema["additionalProperties"], false,
                "{} would swallow a misspelt field",
                tool.name
            );
        }
    }

    #[test]
    fn only_the_tool_that_opens_a_board_binds_a_view() {
        for tool in tool_list() {
            if tool.name == authoring::TOOL_PLAY {
                assert_eq!(tool.app_uri, Some(BOARD_URI));
            } else {
                assert_eq!(tool.app_uri, None, "{} binds no view", tool.name);
            }
        }
        // The pair the frame calls must never be offered to the model.
        for name in [authoring::TOOL_MOVE, authoring::TOOL_STATE] {
            let tool = find_tool(name).expect("the app pair exists");
            assert_eq!(
                tool.visibility,
                Some(APP_ONLY),
                "{name} is offered to the model"
            );
        }
    }

    #[test]
    fn an_empty_or_missing_token_file_is_a_startup_failure() {
        assert!(!McpConfig::off().enabled());
        let dir = std::env::temp_dir().join(format!("games-mcp-token-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let empty = dir.join("empty");
        std::fs::write(&empty, "  \n").unwrap();
        let err = McpConfig::from_token_file(empty.to_str().unwrap()).unwrap_err();
        assert!(err.contains("empty"), "{err}");
        assert!(McpConfig::from_token_file("/no/such/token/file").is_err());
        let good = dir.join("good");
        std::fs::write(&good, "secret\n").unwrap();
        assert!(McpConfig::from_token_file(good.to_str().unwrap())
            .unwrap()
            .enabled());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_token_is_accepted_with_or_without_the_scheme_and_never_else() {
        let cfg = McpConfig {
            token: Some(b"abcdef".to_vec()),
        };
        let header = |v: &str| {
            let mut m = HeaderMap::new();
            m.insert(axum::http::header::AUTHORIZATION, v.parse().unwrap());
            m
        };
        assert!(cfg.accepts(&header("Bearer abcdef")));
        // The same header without the scheme is what a hand-rolled client sends.
        assert!(cfg.accepts(&header("abcdef")));
        assert!(!cfg.accepts(&header("Bearer abcde")));
        assert!(!cfg.accepts(&header("Bearer abcdefg")));
        assert!(!cfg.accepts(&header("Bearer ")));
        assert!(!cfg.accepts(&header("")));
        assert!(!McpConfig::off().accepts(&header("Bearer abcdef")));
    }
}
