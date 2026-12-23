//! The App document, over the wire: what the frame is served, and whether
//! what it offers to tap is something the rules of the game being played
//! actually accept.

mod common;

use common::*;
use serde_json::{json, Value};

const BOARD_URI: &str = "ui://games/board";

/// Read the document off the wire the way the host does.
async fn document(c: &reqwest::Client, base: &str) -> String {
    let out = rpc_ok(c, base, ALEX, "resources/read", json!({"uri": BOARD_URI})).await;
    let content = &out["contents"][0];
    assert_eq!(
        content["mimeType"], "text/html;profile=mcp-app",
        "the host only renders a frame for this mime type"
    );
    content["text"].as_str().expect("a document").to_owned()
}

#[tokio::test]
async fn the_board_resource_is_advertised_before_anyone_reads_it() {
    let srv = start_mcp("app-list");
    let c = client();
    let out = rpc_ok(&c, &srv.base, ALEX, "resources/list", json!({})).await;
    let resources = out["resources"].as_array().expect("a list");
    assert_eq!(resources.len(), 1, "one document serves every board");
    assert_eq!(resources[0]["uri"], BOARD_URI);
    assert_eq!(resources[0]["mimeType"], "text/html;profile=mcp-app");
}

#[tokio::test]
async fn one_document_draws_every_template_and_falls_back_for_a_written_game() {
    let srv = start_mcp("app-kinds");
    let c = client();
    let html = document(&c, &srv.base).await;
    for slug in [
        "grid-turns",
        "hidden-grid",
        "chess",
        "grid-push",
        "realtime-maze",
    ] {
        assert!(
            html.contains(&format!("renderers['{slug}']")),
            "no renderer for the {slug} template"
        );
    }
    assert!(
        html.contains("renderers['plain']"),
        "a game written from scratch still gets a board"
    );
    // The frame is sandboxed with `connect-src 'none'`: a network call inside
    // it can only ever fail, so the state has to arrive through the host.
    for forbidden in ["fetch(", "XMLHttpRequest", "WebSocket", "import("] {
        assert!(
            !html.contains(forbidden),
            "the frame reaches out with {forbidden}"
        );
    }
    // And the game's own state must never be fetched: it comes in the result.
    assert!(
        html.contains("ui/notifications/tool-result"),
        "the frame reads the tool result the host hands it"
    );

    // A scratch game has no template renderer, and says so by drawing state.
    let created = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Three in a row", "rules_js": TIC_TAC_TOE}),
    )
    .await;
    assert_eq!(created["isError"], false, "the fixture creates: {created}");
    assert_eq!(created["structuredContent"]["view_kind"], "plain");
    let game_id = created["structuredContent"]["game_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let played = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({"game_id": game_id}),
    )
    .await;
    assert_eq!(played["isError"], false, "it plays: {played}");
    assert_eq!(played["structuredContent"]["view_kind"], "plain");
}

#[tokio::test]
async fn every_template_opens_with_its_own_renderer_named() {
    let srv = start_mcp("app-templates");
    let c = client();
    for slug in [
        "grid-turns",
        "hidden-grid",
        "chess",
        "grid-push",
        "realtime-maze",
    ] {
        let created = call_tool(
            &c,
            &srv.base,
            ALEX,
            "game_create",
            json!({"title": format!("{slug} board"), "template": slug}),
        )
        .await;
        assert_eq!(created["isError"], false, "{slug} creates: {created}");
        let game_id = created["structuredContent"]["game_id"]
            .as_str()
            .unwrap()
            .to_owned();
        let played = call_tool(
            &c,
            &srv.base,
            ALEX,
            "game_play",
            json!({"game_id": game_id}),
        )
        .await;
        assert_eq!(played["isError"], false, "{slug} opens a match: {played}");
        assert_eq!(
            played["structuredContent"]["view_kind"], slug,
            "{slug} names its renderer"
        );
        assert_eq!(played["structuredContent"]["ui"]["resourceUri"], BOARD_URI);
    }
}

#[tokio::test]
async fn each_renderer_offers_only_moves_its_template_declares() {
    let srv = start_mcp("app-moves");
    let c = client();
    let html = document(&c, &srv.base).await;

    for slug in [
        "grid-turns",
        "hidden-grid",
        "chess",
        "grid-push",
        "realtime-maze",
    ] {
        let created = call_tool(
            &c,
            &srv.base,
            ALEX,
            "game_create",
            json!({"title": format!("{slug} moves"), "template": slug}),
        )
        .await;
        let declared: Vec<&str> = created["structuredContent"]["moves"]
            .as_array()
            .expect("the moves the rules declare")
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert!(!declared.is_empty(), "{slug} declares no moves at all");

        // The renderer for this template must offer each declared move by name,
        // and must not offer a move the rules never declared: a button the
        // rules refuse is a dead control on the user's screen.
        let body = renderer_body(&html, slug);
        for mv in &declared {
            assert!(
                body.contains(&format!("'{mv}'")) || body.contains(&format!("\"{mv}\"")),
                "the {slug} renderer never offers {mv}, which the rules declare"
            );
        }
        for other in [
            "place", "fire", "resign", "step", "undo", "restart", "next", "quit",
        ] {
            if declared.contains(&other) {
                continue;
            }
            assert!(
                !body.contains(&format!("move('{other}'")),
                "the {slug} renderer offers {other}, which these rules do not declare"
            );
        }
    }
}

/// The source of one renderer out of the composed document.
fn renderer_body(html: &str, kind: &str) -> String {
    let start = html
        .find(&format!("renderers['{kind}']"))
        .unwrap_or_else(|| panic!("no renderer for {kind}"));
    let rest = &html[start..];
    // The next renderer's header, or the end of the script.
    let end = rest[1..]
        .find("renderers['")
        .map(|i| i + 1)
        .unwrap_or_else(|| rest.find("</script>").expect("the script closes"));
    rest[..end].to_owned()
}

#[tokio::test]
async fn the_frame_moves_through_the_host_with_the_raw_tool_names() {
    let srv = start_mcp("app-bridge");
    let c = client();
    let html = document(&c, &srv.base).await;
    // The host validates a frame's `tools/call` against the server's own tool
    // list, under the un-prefixed name.
    assert!(html.contains("'game_move'"), "the frame calls game_move");
    assert!(html.contains("'game_state'"), "the frame calls game_state");
    assert!(
        !html.contains("'games_game_move'"),
        "a prefixed name would not resolve"
    );
    // The handshake the bridge waits for, and the theme the host names.
    for needle in [
        "ui/initialize",
        "ui/notifications/initialized",
        "ui/notifications/size-changed",
        "ui/notifications/host-context-changed",
        "context.theme === 'dark'",
        "window.parent.postMessage",
    ] {
        assert!(html.contains(needle), "the bridge is missing {needle}");
    }
    // A stale board is a real thing in a chat: the frame sends what it drew.
    assert!(
        html.contains("expect_seq"),
        "the frame tells the server the seq it drew"
    );
    let out = rpc_ok(&c, &srv.base, ALEX, "tools/list", json!({})).await;
    let names: Vec<&str> = out["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for named in ["game_move", "game_state"] {
        assert!(names.contains(&named), "{named} is not a tool");
    }
}

#[tokio::test]
async fn a_level_solved_through_the_frame_records_moves_and_time() {
    let srv = start_mcp("app-solve");
    let c = client();
    let created = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Eggs to nests", "template": "grid-push"}),
    )
    .await;
    let game_id = created["structuredContent"]["game_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let played = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({"game_id": game_id}),
    )
    .await;
    let match_id = played["structuredContent"]["match_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut seq = played["structuredContent"]["seq"].as_i64().unwrap();
    let mut last = Value::Null;
    for dir in ["up", "right"] {
        last = call_tool(
            &c,
            &srv.base,
            ALEX,
            "game_move",
            json!({
                "match_id": match_id,
                "move": "step",
                "args": {"dir": dir},
                "expect_seq": seq,
            }),
        )
        .await;
        assert_eq!(last["isError"], false, "step {dir}: {last}");
        seq = last["structuredContent"]["seq"].as_i64().unwrap();
    }
    let public = &last["structuredContent"]["view"]["public"];
    assert_eq!(public["solved"], true, "the first level is two steps");
    let rec = &public["records"][0];
    assert_eq!(rec["steps"], 2, "the record counts the moves: {rec}");
    assert!(
        rec["ms"].as_i64().is_some_and(|ms| ms >= 0),
        "the record carries the service's time: {rec}"
    );
}

#[tokio::test]
async fn the_grid_push_board_is_three_dimensional_and_carries_its_engine() {
    let srv = start_mcp("app-3d");
    let c = client();
    let html = document(&c, &srv.base).await;
    // three.js travels inside the document: the frame has no origin to load
    // a script from, so an engine that is not inlined is no engine.
    assert!(
        html.contains("<script data-engine=\"three\">"),
        "three.js is inlined in its own script"
    );
    assert!(html.contains("WebGLRenderer"), "the inlined engine renders");
    assert!(
        html.contains("REVISION"),
        "the inlined engine is three.js itself"
    );
    let body = renderer_body(&html, "grid-push");
    for needle in [
        "THREE.WebGLRenderer",
        "orbit",
        "chase",
        "touch-action",
        "'undo'",
        "'restart'",
    ] {
        assert!(
            body.contains(needle),
            "the grid-push renderer is missing {needle}"
        );
    }
}
