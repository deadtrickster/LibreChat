//! Shared harness for the HTTP tests: the real `gamesd` binary on a port
//! the OS picked, a database in a temporary directory, and the handful of
//! calls every test needs. The binary is used rather than the router in
//! process so that the tests exercise what ships, SSE included.

#![allow(dead_code)]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use futures::StreamExt;
use serde_json::{json, Value};

pub const ALEX: &str = "alex";
pub const SAM: &str = "sam";
pub const KID: &str = "kid";

pub const TIC_TAC_TOE: &str = include_str!("../fixtures/tic_tac_toe.rules.js");
/// The shipped template, not a copy of it: what the e2e proves is that the
/// file a lobby hands out plays.
pub const SEA_BATTLE: &str = include_str!("../../templates/hidden-grid/rules.js");

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn tmp_dir(tag: &str) -> PathBuf {
    let n = COUNTER.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!("games-e2e-{tag}-{}-{n}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("temp dir");
    dir
}

/// A running `gamesd`. Dropping it stops the process and removes its
/// directory; `restart` hands the same database to a fresh process.
pub struct Server {
    child: Child,
    pub base: String,
    pub dir: PathBuf,
}

impl Server {
    pub fn start(tag: &str) -> Server {
        Server::spawn_in(tmp_dir(tag))
    }

    pub fn spawn_in(dir: PathBuf) -> Server {
        Server::spawn_with(&dir, &[])
    }

    /// `gamesd` with extra arguments, so an MCP test can hand it a token file.
    pub fn spawn_with(dir: &std::path::Path, extra: &[&str]) -> Server {
        let dir = dir.to_path_buf();
        let db = dir.join("games.db");
        let mut child = Command::new(env!("CARGO_BIN_EXE_gamesd"))
            .arg("--db")
            .arg(&db)
            .arg("--addr")
            .arg("127.0.0.1:0")
            .args(extra)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("gamesd starts");
        let out = child.stdout.take().expect("stdout is piped");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if line.starts_with("listening on ") {
                    let _ = tx.send(line);
                    return;
                }
            }
        });
        let line = rx
            .recv_timeout(Duration::from_secs(30))
            .expect("gamesd prints the address it bound");
        let addr = line.trim_start_matches("listening on ").to_owned();
        Server {
            child,
            base: format!("http://{addr}"),
            dir,
        }
    }

    /// Stop this process and start another on the same database file. The
    /// directory must survive this one, so `Drop` is stepped around.
    pub fn restart(mut self) -> Server {
        let dir = self.dir.clone();
        self.stop();
        std::mem::forget(self);
        Server::spawn_in(dir)
    }

    pub fn db_path(&self) -> PathBuf {
        self.dir.join("games.db")
    }

    pub fn stop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stop();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .expect("http client")
}

// -------------------------------------------------------------------- MCP

/// The service token an MCP test writes to a file and hands the daemon.
pub const MCP_TOKEN: &str = "test-service-token-42";

/// A `gamesd` whose MCP surface is open: the token is in a file next to the
/// database, which is how it arrives in a real container.
pub fn start_mcp(tag: &str) -> Server {
    let dir = tmp_dir(tag);
    let token_file = dir.join("mcp.token");
    std::fs::write(&token_file, format!("{MCP_TOKEN}\n")).expect("token file");
    let path = token_file.to_str().expect("a utf-8 temp path").to_owned();
    Server::spawn_with(&dir, &["--mcp-token-file", &path])
}

/// One JSON-RPC call to `POST /mcp`. `user` is the `X-User-Id` the LibreChat
/// api would set; `token` is what the server is configured to expect.
pub async fn rpc(
    c: &reqwest::Client,
    base: &str,
    token: Option<&str>,
    user: Option<&str>,
    method: &str,
    params: Value,
) -> (u16, Value) {
    let mut req = c.post(format!("{base}/mcp")).json(&json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params,
    }));
    if let Some(t) = token {
        req = req.header("Authorization", format!("Bearer {t}"));
    }
    if let Some(u) = user {
        req = req.header("X-User-Id", u);
    }
    send(req).await
}

/// A call that must be accepted at both layers, returning the `result`.
pub async fn rpc_ok(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    method: &str,
    params: Value,
) -> Value {
    let (status, body) = rpc(c, base, Some(MCP_TOKEN), Some(user), method, params).await;
    assert_eq!(status, 200, "{method} was accepted: {body}");
    assert!(
        body.get("error").is_none(),
        "{method} answered a protocol error: {body}"
    );
    body.get("result").cloned().expect("a result")
}

/// `tools/call`, returning the tool result. A refusal is a result too —
/// `isError` says which — because a model has to be able to read the sentence.
pub async fn call_tool(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    name: &str,
    args: Value,
) -> Value {
    rpc_ok(
        c,
        base,
        user,
        "tools/call",
        json!({ "name": name, "arguments": args }),
    )
    .await
}

/// The sentence a refused tool call answers with, asserting it is a refusal.
pub fn refusal(result: &Value) -> String {
    assert_eq!(
        result["isError"].as_bool(),
        Some(true),
        "the call was expected to refuse: {result}"
    );
    result["content"][0]["text"]
        .as_str()
        .expect("a refusal carries its sentence as text")
        .to_owned()
}

/// What the plan holds every error to: one actionable sentence. One line, so
/// it survives a chat transcript; long enough to be a clause and not a word;
/// and no backtrace in it. The sentences themselves follow the service's
/// house style — a clause that names the field, the id or the setting to fix,
/// with no trailing full stop.
pub fn assert_one_sentence(sentence: &str) {
    let flat = sentence.trim();
    assert!(!flat.is_empty(), "an error must say something");
    assert!(
        !sentence.contains('\n'),
        "an error is one line, not {sentence:?}"
    );
    assert!(
        flat.split_whitespace().count() >= 4,
        "an error is a clause that says what to do, not {sentence:?}"
    );
    for leak in ["panicked", "stack backtrace", "at src/", "Error: "] {
        assert!(
            !sentence.contains(leak),
            "an error leaks {leak:?}: {sentence}"
        );
    }
}

/// A tool call that must refuse, with its sentence checked the way every
/// error in this service is checked.
pub async fn tool_refuses(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    name: &str,
    args: Value,
) -> String {
    let result = call_tool(c, base, user, name, args).await;
    let sentence = refusal(&result);
    assert_one_sentence(&sentence);
    sentence
}

/// A request already built, so a test can send something the helpers do not
/// cover — a batch, or a body with no `id`.
pub async fn send(req: reqwest::RequestBuilder) -> (u16, Value) {
    let resp = req.send().await.expect("the service answers");
    let status = resp.status().as_u16();
    let body = resp.text().await.unwrap_or_default();
    let json = serde_json::from_str(&body).unwrap_or(Value::String(body));
    (status, json)
}

pub async fn post(
    c: &reqwest::Client,
    base: &str,
    path: &str,
    user: Option<&str>,
    body: &Value,
) -> (u16, Value) {
    let mut req = c.post(format!("{base}{path}")).json(body);
    if let Some(u) = user {
        req = req.header("X-User-Id", u);
    }
    send(req).await
}

pub async fn get(c: &reqwest::Client, base: &str, path: &str, user: Option<&str>) -> (u16, Value) {
    let mut req = c.get(format!("{base}{path}"));
    if let Some(u) = user {
        req = req.header("X-User-Id", u);
    }
    send(req).await
}

/// Create a game and return its id, asserting the create was accepted.
pub async fn create_game(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    title: &str,
    rules_js: &str,
) -> String {
    let (status, body) = post(
        c,
        base,
        "/games",
        Some(user),
        &json!({ "title": title, "rules_js": rules_js }),
    )
    .await;
    assert_eq!(status, 201, "the game file was accepted: {body}");
    body["game_id"].as_str().expect("a game id").to_owned()
}

/// Create a match and return (id, status).
pub async fn create_match(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    game_id: &str,
    seats: Value,
) -> (String, String) {
    let (status, body) = post(
        c,
        base,
        &format!("/games/{game_id}/matches"),
        Some(user),
        &json!({ "seats": seats }),
    )
    .await;
    assert_eq!(status, 201, "the match was created: {body}");
    (
        body["match_id"].as_str().expect("a match id").to_owned(),
        body["status"].as_str().expect("a status").to_owned(),
    )
}

/// Two claimed human seats: the match starts on creation.
pub fn two_humans() -> Value {
    json!([{"kind": "human", "user_id": ALEX}, {"kind": "human", "user_id": SAM}])
}

pub async fn move_cell(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    match_id: &str,
    cell: i64,
) -> (u16, Value) {
    post(
        c,
        base,
        &format!("/matches/{match_id}/moves"),
        Some(user),
        &json!({ "move": "play", "args": { "cell": cell } }),
    )
    .await
}

pub async fn view(c: &reqwest::Client, base: &str, user: &str, match_id: &str) -> Value {
    let (status, body) = get(c, base, &format!("/matches/{match_id}"), Some(user)).await;
    assert_eq!(status, 200, "the match reads back: {body}");
    body
}

// ------------------------------------------------------------------- SSE

/// An open `GET /matches/{id}/events`, kept as raw bytes so a test can
/// assert on what actually crossed the wire.
pub struct Sse {
    stream: futures::stream::BoxStream<'static, Result<Vec<u8>, reqwest::Error>>,
    pub raw: String,
}

impl Sse {
    pub async fn open(c: &reqwest::Client, base: &str, match_id: &str, user: &str) -> Sse {
        let resp = c
            .get(format!("{base}/matches/{match_id}/events"))
            .header("X-User-Id", user)
            .send()
            .await
            .expect("the event stream opens");
        assert_eq!(resp.status(), 200, "the event stream opens");
        let stream = resp.bytes_stream().map(|chunk| chunk.map(|b| b.to_vec()));
        Sse {
            stream: Box::pin(stream),
            raw: String::new(),
        }
    }

    /// Read whatever is on the wire, stopping at `quiet` of silence or at
    /// `cap` in total. Frames are pushed as soon as a commit lands, so a
    /// short quiet window is enough after a move.
    pub async fn drain(&mut self, quiet: Duration, cap: Duration) {
        let started = Instant::now();
        loop {
            if started.elapsed() > cap {
                return;
            }
            match tokio::time::timeout(quiet, self.stream.next()).await {
                Ok(Some(Ok(bytes))) => self.raw.push_str(&String::from_utf8_lossy(&bytes)),
                Ok(Some(Err(e))) => panic!("the event stream broke: {e}"),
                Ok(None) => return,
                Err(_) => return,
            }
        }
    }

    /// The frames read so far as (event name, JSON payload), in order.
    pub fn frames(&self) -> Vec<(String, Value)> {
        let mut out = Vec::new();
        for block in self.raw.split("\n\n") {
            let mut event = String::from("message");
            let mut data = String::new();
            for line in block.lines() {
                if let Some(rest) = line.strip_prefix("event:") {
                    event = rest.trim().to_owned();
                } else if let Some(rest) = line.strip_prefix("data:") {
                    data.push_str(rest.trim());
                }
            }
            if data.is_empty() {
                continue; // a keep-alive comment
            }
            if let Ok(v) = serde_json::from_str::<Value>(&data) {
                out.push((event, v));
            }
        }
        out
    }

    /// The `view` frames with the reader's own `secret` cut out: what a
    /// seat actually learns about the world, minus what it already knows.
    pub fn public_frames(&self) -> Vec<Value> {
        self.frames()
            .into_iter()
            .filter(|(event, _)| event == "view")
            .map(|(_, data)| {
                let mut v = data;
                if let Some(view) = v.get_mut("view").and_then(|x| x.as_object_mut()) {
                    view.remove("secret");
                }
                v
            })
            .collect()
    }
}

/// Wait until a condition is true of the match, polling the read endpoint.
/// The service commits synchronously, so this is only for the SSE side.
pub async fn until<F: Fn(&Value) -> bool>(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    match_id: &str,
    what: F,
) -> Value {
    for _ in 0..200 {
        let body = view(c, base, user, match_id).await;
        if what(&body) {
            return body;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the match never reached the state the test waited for");
}
