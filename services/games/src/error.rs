//! Sandbox errors, worded so the authoring model can act on each one.

use std::fmt;

#[derive(Debug, Clone)]
pub enum EngineError {
    /// The rules file did not parse or evaluate.
    Parse(String),
    /// A rules function threw. State is unchanged.
    Crash(String),
    /// `run` returned `invalid(message)`. Not a fault: the game's own sentence.
    Invalid(String),
    /// The call outlived its deadline (interrupt handler).
    Timeout { limit_ms: u64 },
    /// The call hit the 32 MB memory cap.
    Memory,
    /// The call hit the 512 KB stack cap.
    Stack,
    /// The engine could not load or call what the rules file should define.
    BadRules(String),
}

impl EngineError {
    /// One sentence naming what happened and what to do, used verbatim in
    /// API refusals.
    pub fn action_message(&self) -> String {
        match self {
            EngineError::Parse(m) => format!("rules.js does not parse: {m}"),
            EngineError::Crash(m) => {
                format!("rules crashed: {m} — state unchanged; fix rules.js with game_update")
            }
            EngineError::Invalid(m) => m.clone(),
            EngineError::Timeout { limit_ms } => format!(
                "rules timed out after {limit_ms} ms — state unchanged; make the rules do less work per call"
            ),
            EngineError::Memory => "rules ran out of memory (limit 32 MB) — state unchanged; keep game state small and loops bounded".into(),
            EngineError::Stack => "rules used too much stack (limit 512 KB) — state unchanged; replace the deep recursion".into(),
            EngineError::BadRules(m) => format!("rules.js is not a valid game: {m}"),
        }
    }
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.action_message())
    }
}

impl std::error::Error for EngineError {}
