//! Authoritative games service.
//!
//! Rules run in QuickJS (`engine`), state lives in SQLite (`store`),
//! the world is served over HTTP with a per-match SSE change stream
//! (`http`, `stream`). A seat only ever receives `public` plus its own
//! `secret`; `hidden` never leaves the process.

pub mod bots;
pub mod engine;
pub mod error;
pub mod http;
pub mod rng;
pub mod store;
pub mod stream;
pub mod views;

pub use error::EngineError;
