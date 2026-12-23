//! gamesd — the games service daemon.
//!
//! Listens on the internal compose network only; identity arrives in the
//! `X-User-Id` header set by the LibreChat api. The MCP surface stays closed
//! until `--mcp-token-file` / `GAMES_MCP_TOKEN_FILE` names a file holding the
//! service token, because an authoring tool creates games as whoever that
//! header says.

use std::path::PathBuf;
use std::sync::Arc;

use games::engine::Engine;
use games::http::{router, AppState};
use games::mcp::McpConfig;
use games::store::Store;
use games::stream::Hub;

fn arg_or_env(args: &[String], flag: &str, env_key: &str, default: &str) -> String {
    for pair in args.windows(2) {
        if pair[0] == flag {
            return pair[1].clone();
        }
    }
    std::env::var(env_key).unwrap_or_else(|_| default.to_owned())
}

/// The token file, or nothing. The token itself is never printed, logged or
/// put in an error message: a path is safe to name, a secret is not.
fn mcp_config(args: &[String]) -> Result<McpConfig, String> {
    for pair in args.windows(2) {
        if pair[0] == "--mcp-token-file" {
            return McpConfig::from_token_file(&pair[1]);
        }
    }
    match std::env::var("GAMES_MCP_TOKEN_FILE") {
        Ok(path) if !path.trim().is_empty() => McpConfig::from_token_file(&path),
        _ => Ok(McpConfig::off()),
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let db = PathBuf::from(arg_or_env(&args, "--db", "GAMES_DB", "games.db"));
    let addr = arg_or_env(&args, "--addr", "GAMES_ADDR", "127.0.0.1:9077");
    if let Some(parent) = db.parent() {
        if parent.as_os_str() != "" {
            std::fs::create_dir_all(parent)?;
        }
    }
    let store = Arc::new(Store::open(&db)?);
    let mcp = mcp_config(&args)?;
    let state = AppState::new(store, Arc::new(Hub::new()), Arc::new(Engine::new())).with_mcp(mcp);

    let listener = tokio::net::TcpListener::bind(&addr).await?;
    // Tests and supervisors learn the real port from this line when the
    // address asks for port 0.
    println!("listening on {}", listener.local_addr()?);
    axum::serve(listener, router(state))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}
