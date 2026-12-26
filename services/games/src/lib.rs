//! Authoritative games service.
//!
//! Rules run in QuickJS (`engine`), state lives in SQLite (`store`),
//! the world is served over HTTP with a per-match SSE change stream
//! (`http`, `stream`). A seat only ever receives `public` plus its own
//! `secret`; `hidden` never leaves the process.
//!
//! On top of that sits the MCP surface (`mcp`, `authoring`, `app_view`):
//! the tools a model uses to author a game, and the App document that draws
//! a match in the chat.

pub mod app_view;
pub mod authoring;
pub mod bots;
pub mod engine;
pub mod error;
pub mod http;
pub mod mcp;
pub mod rng;
pub mod store;
pub mod stream;
pub mod templates;
pub mod views;

pub use error::EngineError;
