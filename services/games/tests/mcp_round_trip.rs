//! The MCP surface end to end: the real `gamesd` with a token file, a model's
//! authoring session over `POST /mcp`, and the App document the host reads to
//! put the board on screen.

mod common;

use common::*;
use serde_json::{json, Value};

const TOOL_NAMES: [&str; 7] = [
    "game_create",
    "game_update",
    "game_test",
    "game_get",
    "game_play",
    "game_move",
    "game_state",
];

#[tokio::test]
async fn initialize_declares_tools_and_the_app_resource() {
    let srv = start_mcp("init");
    let c = client();
    let out = rpc_ok(
        &c,
        &srv.base,
        ALEX,
        "initialize",
        json!({
            "protocolVersion": "2025-06-18",
            "capabilities": {"tools": {}},
            "clientInfo": {"name": "LibreChat", "version": "1"},
        }),
    )
    .await;
    assert_eq!(
        out["protocolVersion"], "2025-06-18",
        "the version is echoed"
    );
    assert_eq!(out["serverInfo"]["name"], "games");
    assert!(
        out["capabilities"]["tools"].is_object(),
        "tools are declared: {out}"
    );
    // Without this the host never asks for the board document, and the game
    // arrives in the chat as text.
    assert!(
        out["capabilities"]["resources"].is_object(),
        "resources are declared: {out}"
    );
    let instructions = out["instructions"].as_str().expect("instructions");
    for needle in ["game_create", "game_test", "game_play", "const game"] {
        assert!(
            instructions.contains(needle),
            "the instructions never mention {needle}"
        );
    }
}

#[tokio::test]
async fn tools_list_carries_the_app_binding_and_no_prefixed_names() {
    let srv = start_mcp("list");
    let c = client();
    let out = rpc_ok(&c, &srv.base, ALEX, "tools/list", json!({})).await;
    let tools = out["tools"].as_array().expect("a tool list");
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names.len(), TOOL_NAMES.len(), "the tool table: {names:?}");
    for want in TOOL_NAMES {
        assert!(names.contains(&want), "{want} is not offered");
    }
    for tool in tools {
        let name = tool["name"].as_str().unwrap();
        // The fork's catalog strips a leading `<server>_`, so a name that
        // starts with it would reach the model under one name and the App
        // frame under another.
        assert!(
            !name.starts_with("games_"),
            "{name} would be renamed by the host"
        );
        assert!(
            !tool["description"].as_str().unwrap().is_empty(),
            "{name} has no description"
        );
        assert_eq!(tool["inputSchema"]["type"], "object", "{name} schema");
    }
    let by = |n: &str| tools.iter().find(|t| t["name"] == n).cloned().unwrap();
    assert_eq!(
        by("game_play")["_meta"]["ui"]["resourceUri"],
        "ui://games/board",
        "the host binds the view from here"
    );
    for app_only in ["game_move", "game_state"] {
        assert_eq!(
            by(app_only)["_meta"]["ui"]["visibility"],
            json!(["app"]),
            "{app_only} must not be offered to the model"
        );
    }
    // The authoring tools are for the model, so they say nothing about a view.
    for authored in ["game_create", "game_update", "game_test", "game_get"] {
        assert!(
            by(authored)["_meta"]["ui"]["resourceUri"].is_null(),
            "{authored} opens no view"
        );
    }
}

#[tokio::test]
async fn a_model_authors_from_a_template_and_puts_the_board_on_screen() {
    let srv = start_mcp("roundtrip");
    let c = client();

    let created = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({ "title": "Sea battle", "template": "hidden-grid" }),
    )
    .await;
    assert_eq!(created["isError"], false, "the template creates: {created}");
    let made = &created["structuredContent"];
    assert_eq!(made["version"], 1);
    assert_eq!(made["view_kind"], "hidden-grid");
    let game_id = made["game_id"].as_str().unwrap();
    assert!(
        created["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains(&format!(":::game{{{game_id} 1}}")),
        "the text carries the marker the chat renders as a card"
    );

    // The model's own play-test, before anyone is asked to play it.
    let tested = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_test",
        json!({
            "game_id": game_id,
            "moves": [
                {"player": "p0", "move": "place", "args": {"ship": 0, "row": 0, "col": 0, "dir": "h"}},
                {"player": "p1", "move": "place", "args": {"ship": 0, "row": 2, "col": 0, "dir": "h"}},
            ],
        }),
    )
    .await;
    assert_eq!(tested["isError"], false, "the play-test ran: {tested}");
    assert_eq!(tested["structuredContent"]["error"], Value::Null);
    assert_eq!(
        tested["structuredContent"]["steps"]
            .as_array()
            .unwrap()
            .len(),
        3
    );

    let played = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({ "game_id": game_id, "seats": [{"kind": "cpu", "level": 1}] }),
    )
    .await;
    assert_eq!(played["isError"], false, "the match opens: {played}");
    let opened = &played["structuredContent"];
    assert_eq!(
        opened["view_kind"], "hidden-grid",
        "the renderer travels with it"
    );
    assert_eq!(opened["ui"]["resourceUri"], "ui://games/board");
    assert_eq!(opened["seat"], "p0", "the caller takes the first seat");
    assert_eq!(opened["status"], "playing");
    let match_id = opened["match_id"].as_str().unwrap().to_owned();
    assert_eq!(
        played["_meta"]["ui"]["resourceUri"], "ui://games/board",
        "a host that reads the result finds the view there too"
    );

    // What the frame is served, and what the frame does next.
    let doc = rpc_ok(
        &c,
        &srv.base,
        ALEX,
        "resources/read",
        json!({ "uri": "ui://games/board" }),
    )
    .await;
    let content = &doc["contents"][0];
    assert_eq!(content["mimeType"], "text/html;profile=mcp-app");
    let html = content["text"].as_str().unwrap();
    assert!(
        html.contains("renderers['hidden-grid']"),
        "the sea battle renderer"
    );
    assert!(
        html.contains("game_move"),
        "the frame moves through the host"
    );

    // The frame's own first act: read the state, then move with the `seq` it
    // just saw. The cpu seat has been placing its fleet since the match
    // opened, so the live seq is whatever the service says it is.
    let state = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_state",
        json!({ "match_id": match_id }),
    )
    .await;
    assert_eq!(state["isError"], false, "the frame catches up: {state}");
    let live = state["structuredContent"]["seq"].as_i64().unwrap();
    assert!(
        live > 0,
        "the cpu seat played its placement while the human was reading the card: {state}"
    );

    let moved = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_move",
        json!({
            "match_id": match_id,
            "move": "place",
            "args": {"ship": 0, "row": 0, "col": 0, "dir": "h"},
            "expect_seq": live,
        }),
    )
    .await;
    assert_eq!(moved["isError"], false, "the tap places a ship: {moved}");
    assert_eq!(moved["structuredContent"]["seq"].as_i64(), Some(live + 1));
    assert_eq!(
        moved["structuredContent"]["view_kind"], "hidden-grid",
        "the frame redraws from this answer alone, so it names the board"
    );

    let state = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_state",
        json!({ "match_id": match_id }),
    )
    .await;
    assert_eq!(state["isError"], false, "the frame catches up: {state}");
    assert_eq!(
        state["structuredContent"]["seq"].as_i64().unwrap(),
        live + 1,
        "the seq the move answered with is the one the next read carries"
    );
    // The seat's own fleet, where the renderer reads it: the ship that was
    // placed has its cells, the ones that were not are still null, and none of
    // the opponent's fleet is in this view at all.
    let fleet = state["structuredContent"]["view"]["secret"]["fleet"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert_eq!(fleet.len(), 5, "five ships, as the template ships them");
    assert_eq!(
        fleet[0].as_array().map(|c| c.len()),
        Some(4),
        "the placed ship carries its four cells"
    );
    assert_eq!(
        fleet[1..].iter().filter(|s| s.is_null()).count(),
        4,
        "the four ships nobody placed are still null"
    );
}

#[tokio::test]
async fn a_notification_is_accepted_and_answers_nothing() {
    let srv = start_mcp("notify");
    let c = client();
    let resp = c
        .post(format!("{}/mcp", srv.base))
        .header("Authorization", format!("Bearer {MCP_TOKEN}"))
        .header("X-User-Id", ALEX)
        .json(&json!({"jsonrpc": "2.0", "method": "notifications/initialized"}))
        .send()
        .await
        .expect("the service answers");
    assert_eq!(resp.status(), 202, "a notification is accepted");
    assert!(
        resp.text().await.unwrap().is_empty(),
        "a notification is not answered"
    );
}

#[tokio::test]
async fn a_batch_answers_with_the_batchs_replies() {
    let srv = start_mcp("batch");
    let c = client();
    let (_, body) = send(
        c.post(format!("{}/mcp", srv.base))
            .header("Authorization", format!("Bearer {MCP_TOKEN}"))
            .header("X-User-Id", ALEX)
            .json(&json!([
                {"jsonrpc": "2.0", "id": 1, "method": "ping"},
                {"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {}},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            ])),
    )
    .await;
    let replies = body.as_array().expect("a batch of replies");
    assert_eq!(replies.len(), 2, "only the two requests are answered");
    assert_eq!(replies[0]["id"], 1);
    assert_eq!(replies[1]["id"], 2);
    assert!(replies[1]["result"]["tools"].is_array());
}

#[tokio::test]
async fn get_is_refused_because_nothing_streams() {
    let srv = start_mcp("get");
    let c = client();
    let resp = c
        .get(format!("{}/mcp", srv.base))
        .header("Authorization", format!("Bearer {MCP_TOKEN}"))
        .send()
        .await
        .expect("the service answers");
    assert_eq!(resp.status(), 405, "there is no stream to open");
    let body: Value = resp.json().await.expect("a sentence about it");
    assert_one_sentence(body["error"].as_str().unwrap());
}

#[tokio::test]
async fn an_unknown_method_and_an_unknown_resource_say_what_exists() {
    let srv = start_mcp("unknown");
    let c = client();
    let (status, body) = rpc(
        &c,
        &srv.base,
        Some(MCP_TOKEN),
        Some(ALEX),
        "tools/run",
        json!({}),
    )
    .await;
    assert_eq!(status, 200, "a protocol error is a JSON-RPC error: {body}");
    assert_eq!(body["error"]["code"], -32601);
    let sentence = body["error"]["message"].as_str().unwrap();
    assert_one_sentence(sentence);
    assert!(sentence.contains("tools/call"), "it names what exists");

    let (_, body) = rpc(
        &c,
        &srv.base,
        Some(MCP_TOKEN),
        Some(ALEX),
        "resources/read",
        json!({"uri": "ui://games/nope"}),
    )
    .await;
    assert_eq!(body["error"]["code"], -32002, "an unknown uri: {body}");
    assert_one_sentence(body["error"]["message"].as_str().unwrap());
    assert!(body["error"]["message"]
        .as_str()
        .unwrap()
        .contains("ui://games/board"));
}

/// The variant a family member asks for is a lobby, not a rewrite, and the
/// seat table must not double-count the caller whoever spelled it. A model
/// that gets either wrong spends its calls on a refusal, so this is pinned
/// here where it runs every time and not only behind a model door.
#[tokio::test]
async fn a_bigger_board_is_a_lobby_option_and_the_caller_is_one_seat() {
    let srv = start_mcp("lobby");
    let c = client();
    let created = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({ "title": "Sea battle 10x10", "template": "hidden-grid" }),
    )
    .await;
    let game_id = created["structuredContent"]["game_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let created_text = created["content"][0]["text"].as_str().unwrap().to_owned();
    assert!(
        created_text.contains("lobby options are"),
        "the answer says where the knobs are: {created_text}"
    );
    assert!(
        created_text.contains("size") && created_text.contains("ships"),
        "and names them: {created_text}"
    );
    assert!(
        created_text.contains("game_play's options"),
        "and where to set them: {created_text}"
    );

    // "me, then the computer": two seats, and a 10x10 board with five ships.
    let spelled = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({
            "game_id": game_id,
            "seats": [{ "kind": "human", "name": "Me" }, { "kind": "cpu", "level": 2 }],
            "options": { "size": 10, "ships": [5, 4, 3, 3, 2] },
        }),
    )
    .await;
    assert_eq!(
        spelled["isError"], false,
        "two listed seats are two: {spelled}"
    );
    let opened = &spelled["structuredContent"];
    assert_eq!(
        opened["view"]["public"]["size"], 10,
        "the lobby set the board"
    );
    assert_eq!(
        opened["view"]["public"]["ships"].as_array().unwrap().len(),
        5,
        "and the fleet"
    );
    assert_eq!(opened["seats"].as_array().unwrap().len(), 2);
    assert_eq!(opened["seat"], "p0", "and the caller is in the first one");

    // The short way to say the same table.
    let short = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({
            "game_id": game_id,
            "seats": [{ "kind": "cpu", "level": 2 }],
            "options": { "size": 10 },
        }),
    )
    .await;
    assert_eq!(
        short["isError"], false,
        "a cpu-only list is the caller plus one: {short}"
    );
    assert_eq!(short["structuredContent"]["view"]["public"]["size"], 10);

    // A ship longer than the board is refused with the rules' own sentence.
    let sentence = tool_refuses(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({
            "game_id": game_id,
            "options": { "size": 6, "ships": [7, 4, 3, 3, 2] },
        }),
    )
    .await;
    assert!(
        sentence.contains("longer than the board"),
        "it says what will not fit: {sentence}"
    );
}
