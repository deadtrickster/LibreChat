//! The rules sandbox: QuickJS, one fresh runtime per call.
//!
//! A game's `rules.js` declares `const game = { name, players, setup,
//! active, moves, bot? }`. Every call — meta, setup, active, run, bot —
//! evaluates the file in a brand-new runtime with a 32 MB memory cap, a
//! 512 KB stack cap and a wall-clock deadline enforced by the interrupt
//! handler. There is no console, no loader, no host bindings: `fetch`,
//! `require`, `process` and timers simply do not exist, and nothing a call
//! defines outlives it. A rules file that names `lib` also gets the curated
//! bundle (`LIB_BUNDLE`) evaluated in front of it. `Math.random` is
//! replaced with a seeded generator (seeded per call from the match seed,
//! the seq and a tag), so replaying the move log reproduces every draw.

use std::time::{Duration, Instant};

use rquickjs::context::EvalOptions;
use rquickjs::{Context, Function, Runtime, Value as JsValue};
use serde::Deserialize;
use serde_json::Value;

use crate::error::EngineError;

/// Deadline for `run` (and the per-move `active` check).
pub const MOVE_DEADLINE: Duration = Duration::from_millis(200);
/// Deadline for `bot`, `setup` and `meta`: once per match or a fallback,
/// allowed more room than a hot move.
pub const SLOW_DEADLINE: Duration = Duration::from_millis(2000);
/// QuickJS heap cap for one call.
pub const MEMORY_LIMIT: usize = 32 * 1024 * 1024;
/// QuickJS interpreter stack cap for one call.
pub const STACK_LIMIT: usize = 512 * 1024;
/// The committed state a move may leave behind, serialized.
pub const STATE_LIMIT_BYTES: usize = 256 * 1024;

/// The Rust-thread stack the sandbox runs on. QuickJS enforces its own
/// 512 KB limit inside this; the extra room is for QuickJS' own C frames.
const HOST_THREAD_STACK: usize = 4 * 1024 * 1024;

/// The shape of a game, as the `Meta` call reports it. The server keeps
/// this per (game, version) and uses it to route and check moves without
/// entering the sandbox again.
#[derive(Debug, Clone, Deserialize)]
pub struct GameMeta {
    pub name: String,
    pub players: PlayersMeta,
    pub moves: std::collections::HashMap<String, MoveMeta>,
    pub options: Option<Value>,
    #[serde(default)]
    pub has_bot: bool,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PlayersMeta {
    pub min: i64,
    pub max: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MoveMeta {
    pub args: Value,
}

/// One sandbox invocation.
#[derive(Debug, Clone, Copy)]
pub enum Call<'a> {
    /// Extract the game's shape: name, players, move names and arg schemas.
    Meta,
    Setup {
        players: &'a [String],
        options: &'a Value,
    },
    Active {
        state: &'a Value,
    },
    Run {
        state: &'a Value,
        player: &'a str,
        move_name: &'a str,
        args: &'a Value,
        /// The service's clock for this move, in ms since the epoch. The
        /// rules have no clock of their own, so a duration is the service's.
        at: i64,
    },
    Bot {
        state: &'a Value,
        player: &'a str,
        level: u32,
    },
}

/// Runs game rules in QuickJS. Stateless: every call builds its own runtime.
pub struct Engine;

impl Engine {
    pub fn new() -> Self {
        Engine
    }

    /// Evaluate `rules_js` and perform one call. `seed` is the call's
    /// derived 32-bit RNG seed (see `rng::derive`).
    pub fn call(
        &self,
        rules_js: &str,
        seed: u32,
        deadline: Duration,
        call: Call<'_>,
    ) -> Result<Value, EngineError> {
        let src = rules_js.to_owned();
        let (kind, payload) = build_payload(call);
        // The sandbox never borrows from this thread's stack; the panic
        // guard only catches a QuickJS binding bug, reported as a crash.
        let joined = std::thread::Builder::new()
            .stack_size(HOST_THREAD_STACK)
            .spawn(move || run_isolated(&src, seed, deadline, kind, payload))
            .map(|handle| handle.join());
        match joined {
            Ok(Ok(inner)) => inner,
            Ok(Err(_panic)) => Err(EngineError::Crash(
                "the sandbox thread panicked; report this as a service bug".into(),
            )),
            Err(_) => Err(EngineError::Crash(
                "could not start the sandbox thread".into(),
            )),
        }
    }
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

fn build_payload(call: Call<'_>) -> (&'static str, String) {
    match call {
        Call::Meta => ("meta", String::from("{}")),
        Call::Setup { players, options } => (
            "setup",
            serde_json::json!({ "players": players, "options": options }).to_string(),
        ),
        Call::Active { state } => (
            "active",
            serde_json::json!({ "state_json": state.to_string() }).to_string(),
        ),
        Call::Run {
            state,
            player,
            move_name,
            args,
            at,
        } => (
            "run",
            serde_json::json!({
                "state_json": state.to_string(),
                "player": player,
                "move": move_name,
                "args": args,
                "at": at,
            })
            .to_string(),
        ),
        Call::Bot {
            state,
            player,
            level,
        } => (
            "bot",
            serde_json::json!({
                "state_json": state.to_string(),
                "player": player,
                "level": level,
            })
            .to_string(),
        ),
    }
}

/// JS evaluated before the rules file: the seeded `Math.random`, `invalid`
/// and the `lib` namespace. `{seed}` is substituted by Rust.
const PRELUDE: &str = r#"
(function () {
  'use strict';
  var a = (__seed >>> 0) || 1;
  Math.random = function () {
    a = (a + 0x6D2B79F5) >>> 0;
    var t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
})();
globalThis.invalid = function (message) {
  return { __invalid: typeof message === 'string' ? message : String(message) };
};
globalThis.lib = {};
"#;

/// The curated libraries, evaluated between the prelude and the rules file.
/// Generated from `libs/SOURCES` by `libs/build.sh` and committed, so a
/// build needs no JS toolchain; see `libs/README.md`.
pub const LIB_BUNDLE: &str = include_str!("../libs/games-lib.bundle.js");

/// Rules files that never name `lib` do not pay for parsing the bundle.
/// The bundle assigns `globalThis.lib`, so a game that does not mention it
/// cannot reach it either way.
fn uses_lib(rules_js: &str) -> bool {
    rules_js.contains("lib.")
}

/// JS evaluated after the rules file. Bridges one JSON in, one JSON out.
const HARNESS: &str = r#"
globalThis.__invoke = function (kind, payloadJson) {
  var payload = JSON.parse(payloadJson);
  function state() { return JSON.parse(payload.state_json); }
  function out(v) { return JSON.stringify(v === undefined ? null : v); }

  if (kind === 'meta') {
    if (typeof game !== 'object' || game === null)
      throw new Error('rules file must declare `const game = { name, players, setup, active, moves }`');
    var miss = ['name', 'players', 'setup', 'active', 'moves']
      .filter(function (k) { return game[k] === undefined; });
    if (miss.length)
      throw new Error('game is missing ' + miss.join(', ') + ' (needs name, players, setup, active, moves)');
    if (typeof game.setup !== 'function') throw new Error('game.setup must be a function');
    if (typeof game.active !== 'function') throw new Error('game.active must be a function');
    var players = game.players;
    if (typeof players !== 'object' || players === null ||
        typeof players.min !== 'number' || typeof players.max !== 'number')
      throw new Error('game.players must be { min: <number>, max: <number> }');
    var names = Object.keys(game.moves || {});
    if (!names.length) throw new Error('game.moves must define at least one move');
    var moves = {};
    names.forEach(function (n) {
      var mv = game.moves[n];
      if (!mv || typeof mv.run !== 'function')
        throw new Error('game.moves.' + n + ' must be { args: <JSON Schema>, run: function (state, ctx) }');
      if (mv.args === undefined || mv.args === null)
        throw new Error('game.moves.' + n + ' must declare an args JSON Schema (use {} for a no-argument move)');
      moves[n] = { args: mv.args };
    });
    return out({
      name: String(game.name),
      players: { min: players.min, max: players.max },
      moves: moves,
      options: game.options === undefined ? null : game.options,
      has_bot: typeof game.bot === 'function'
    });
  }

  if (typeof game === 'undefined' || game === null || typeof game !== 'object')
    throw new Error('rules file must declare `const game = { name, players, setup, active, moves }`');

  if (kind === 'setup') return out(game.setup({
    players: payload.players, random: Math.random, options: payload.options
  }));
  if (kind === 'active') {
    var act = game.active(state());
    if (!(act instanceof Array)) throw new Error('game.active must return an array of player ids, got ' + typeof act);
    return out(act);
  }
  if (kind === 'run') {
    var mv = (game.moves || {})[payload.move];
    if (!mv || typeof mv.run !== 'function')
      throw new Error('unknown move "' + payload.move + '"');
    return out(mv.run(state(), {
      player: payload.player, args: payload.args, random: Math.random, at: payload.at
    }));
  }
  if (kind === 'bot') {
    if (typeof game.bot !== 'function') return out(null);
    return out(game.bot(state(), payload.player, Math.random, payload.level));
  }
  throw new Error('unknown engine call: ' + kind);
};
"#;

fn run_isolated(
    src: &str,
    seed: u32,
    deadline: Duration,
    kind: &'static str,
    payload: String,
) -> Result<Value, EngineError> {
    let skip_lib = !uses_lib(src);
    let rt = Runtime::new().map_err(|e| EngineError::Crash(format!("sandbox: {e}")))?;
    rt.set_memory_limit(MEMORY_LIMIT);
    rt.set_max_stack_size(STACK_LIMIT);
    let started = Instant::now();
    rt.set_interrupt_handler(Some(Box::new(move || started.elapsed() > deadline)));

    let result = Context::full(&rt)
        .map_err(|e| EngineError::Crash(format!("sandbox: {e}")))
        .and_then(|ctx| {
            ctx.with(|ctx| {
                ctx.eval::<JsValue, _>(format!("globalThis.__seed = {seed};\n{PRELUDE}"))
                    .map_err(|e| classify(&ctx, &e, true, deadline))?;
                if !skip_lib {
                    let mut lib_opts = EvalOptions::default();
                    lib_opts.filename = Some("games-lib.js".to_owned());
                    ctx.eval_with_options::<JsValue, _>(LIB_BUNDLE, lib_opts)
                        .map_err(|e| classify(&ctx, &e, true, deadline))?;
                }
                let mut rules_opts = EvalOptions::default();
                rules_opts.filename = Some("rules.js".to_owned());
                ctx.eval_with_options::<JsValue, _>(src, rules_opts)
                    .map_err(|e| classify(&ctx, &e, true, deadline))?;
                ctx.eval::<JsValue, _>(HARNESS)
                    .map_err(|e| classify(&ctx, &e, true, deadline))?;

                let invoke: Function = ctx
                    .globals()
                    .get("__invoke")
                    .map_err(|e| EngineError::BadRules(format!("sandbox harness: {e}")))?;
                let out: String = match invoke.call((kind, payload)) {
                    Ok(s) => s,
                    Err(e) => return Err(classify(&ctx, &e, false, deadline)),
                };
                // A rules crash after the deadline reads as a crash string;
                // classify on the wire value.
                let value: Value = serde_json::from_str(&out).map_err(|e| {
                    EngineError::Crash(format!("rules returned something JSON cannot carry: {e}"))
                })?;
                if let Some(msg) = invalid_tag(&value) {
                    return Err(EngineError::Invalid(msg));
                }
                if started.elapsed() > deadline {
                    return Err(EngineError::Timeout {
                        limit_ms: deadline.as_millis() as u64,
                    });
                }
                Ok(value)
            })
        });

    rt.set_interrupt_handler(None);
    result
}

/// `run` returning `invalid(message)` is not a crash: it is the game's own
/// refusal sentence.
fn invalid_tag(value: &Value) -> Option<String> {
    value
        .as_object()
        .and_then(|o| o.get("__invalid"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_owned())
}

/// Turn a rquickjs error into an EngineError, reading the pending JS
/// exception for the words QuickJS itself throws ("interrupted", "out of
/// memory", "stack overflow").
fn classify(
    ctx: &rquickjs::Ctx<'_>,
    err: &rquickjs::Error,
    is_eval: bool,
    deadline: Duration,
) -> EngineError {
    let thrown = ctx.catch();
    let message = exception_text(&thrown);
    let lower = message.to_lowercase();
    // QuickJS' interrupt throws "interrupted"; the post-call clock check in
    // the caller catches a rules file that throws that word itself.
    if lower.contains("interrupted") {
        return EngineError::Timeout {
            limit_ms: deadline.as_millis() as u64,
        };
    }
    if lower.contains("out of memory") || matches!(err, rquickjs::Error::Allocation) {
        return EngineError::Memory;
    }
    // QuickJS has used both wordings for the same throw across versions.
    if lower.contains("stack overflow") || lower.contains("call stack") {
        return EngineError::Stack;
    }
    if is_eval {
        // An eval failure that is not a resource limit: for the rules file
        // it is a syntax or top-level crash; the caller cannot tell which
        // stage, and the sentence reads the same to an author.
        return EngineError::Parse(truncate(&message, 300));
    }
    EngineError::Crash(truncate(&message, 300))
}

fn exception_text(thrown: &JsValue) -> String {
    let mut text = if let Some(obj) = thrown.as_object() {
        obj.get::<_, Option<String>>("message")
            .ok()
            .flatten()
            .unwrap_or_else(|| value_text(thrown))
    } else {
        value_text(thrown)
    };
    // QuickJS puts the throw site in `.stack`; the first frame from the
    // author's own file is the line they need.
    if let Some(obj) = thrown.as_object() {
        if let Some(stack) = obj.get::<_, Option<String>>("stack").ok().flatten() {
            if let Some(frame) = stack.lines().find(|l| l.contains("rules.js")) {
                text.push_str(&format!(
                    " (at line {})",
                    frame.rsplit(':').nth(1).unwrap_or("?")
                ));
            }
        }
    }
    text
}

/// A thrown value with no `message` property: a JS string reads as itself,
/// anything else as QuickJS' own debug rendering (`42`, `[object Object]`).
fn value_text(thrown: &JsValue) -> String {
    if let Some(s) = thrown.as_string() {
        if let Ok(s) = s.to_string() {
            return s;
        }
    }
    format!("{thrown:?}")
}

fn truncate(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.len() <= max {
        s.to_owned()
    } else {
        let mut end = max;
        while end > 0 && !s.is_char_boundary(end) {
            end -= 1;
        }
        format!("{}…", &s[..end])
    }
}
