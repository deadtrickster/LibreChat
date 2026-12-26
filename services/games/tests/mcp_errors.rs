//! Every way the MCP surface says no. The plan holds each of these to one
//! actionable sentence, and a mid-size model is the reader: a refusal that
//! names the field, the id or the tool is a refusal it can act on, and a stack
//! trace is not.

mod common;

use common::*;
use serde_json::{json, Value};

/// A call that must refuse, with the sentence checked for the word the caller
/// needs in order to fix it.
async fn refuses(
    c: &reqwest::Client,
    base: &str,
    user: &str,
    name: &str,
    args: Value,
    need: &str,
) -> String {
    let sentence = tool_refuses(c, base, user, name, args).await;
    assert!(
        sentence.contains(need),
        "the refusal does not say {need:?}: {sentence}"
    );
    sentence
}

#[tokio::test]
async fn the_surface_is_closed_until_a_token_file_is_configured() {
    // The default daemon: no `--mcp-token-file`, so nothing can author through it.
    let srv = Server::start("mcp-closed");
    let c = client();
    let (status, body) = rpc(&c, &srv.base, None, Some(ALEX), "tools/list", json!({})).await;
    assert_eq!(status, 404, "a closed surface is not there: {body}");
    let sentence = body["error"].as_str().expect("a sentence");
    assert_one_sentence(sentence);
    assert!(
        sentence.contains("GAMES_MCP_TOKEN_FILE"),
        "it names the setting that opens it: {sentence}"
    );
}

#[tokio::test]
async fn a_missing_or_wrong_token_is_refused_without_saying_what_was_expected() {
    let srv = start_mcp("mcp-token");
    let c = client();

    let (status, body) = rpc(&c, &srv.base, None, Some(ALEX), "tools/list", json!({})).await;
    assert_eq!(status, 401, "no token: {body}");
    let sentence = body["error"].as_str().unwrap();
    assert_one_sentence(sentence);
    assert!(
        !sentence.contains(MCP_TOKEN),
        "a refusal never repeats the token"
    );

    let (status, body) = rpc(
        &c,
        &srv.base,
        Some("not-the-token"),
        Some(ALEX),
        "tools/list",
        json!({}),
    )
    .await;
    assert_eq!(status, 401, "the wrong token: {body}");
    let sentence = body["error"].as_str().unwrap();
    assert_one_sentence(sentence);
    assert!(!sentence.contains(MCP_TOKEN));
}

#[tokio::test]
async fn a_request_with_no_user_says_how_the_user_arrives() {
    let srv = start_mcp("mcp-nouser");
    let c = client();
    let (status, body) = rpc(
        &c,
        &srv.base,
        Some(MCP_TOKEN),
        None,
        "tools/call",
        json!({"name": "game_get", "arguments": {"game_id": "whatever"}}),
    )
    .await;
    assert_eq!(status, 200, "the refusal is a tool result: {body}");
    let sentence = refusal(&body["result"]);
    assert_one_sentence(&sentence);
    assert!(sentence.contains("X-User-Id"), "{sentence}");
    assert!(
        sentence.contains("LIBRECHAT_USER_ID"),
        "it names the macro that fills the header: {sentence}"
    );
}

#[tokio::test]
async fn a_body_that_is_not_json_or_not_a_request_is_named() {
    let srv = start_mcp("mcp-parse");
    let c = client();
    let resp = c
        .post(format!("{}/mcp", srv.base))
        .header("Authorization", format!("Bearer {MCP_TOKEN}"))
        .header("X-User-Id", ALEX)
        .body("tools/list")
        .send()
        .await
        .expect("the service answers");
    assert_eq!(resp.status(), 200);
    let body: Value = resp.json().await.expect("a json-rpc error");
    assert_eq!(body["error"]["code"], -32700, "{body}");
    assert_one_sentence(body["error"]["message"].as_str().unwrap());

    let (_, body) = send(
        c.post(format!("{}/mcp", srv.base))
            .header("Authorization", format!("Bearer {MCP_TOKEN}"))
            .header("X-User-Id", ALEX)
            .json(&json!({"jsonrpc": "2.0", "id": 7})),
    )
    .await;
    assert_eq!(
        body["error"]["code"], -32600,
        "a message with no method: {body}"
    );
    assert_eq!(body["id"], 7, "the error answers the message it answers");
    assert_one_sentence(body["error"]["message"].as_str().unwrap());
}

#[tokio::test]
async fn an_unknown_tool_lists_the_tools() {
    let srv = start_mcp("mcp-notool");
    let c = client();
    let (_, body) = rpc(
        &c,
        &srv.base,
        Some(MCP_TOKEN),
        Some(ALEX),
        "tools/call",
        json!({"name": "game_forge", "arguments": {}}),
    )
    .await;
    assert_eq!(body["error"]["code"], -32602, "{body}");
    let sentence = body["error"]["message"].as_str().unwrap();
    assert_one_sentence(sentence);
    assert!(
        sentence.contains("game_create"),
        "it names the tools: {sentence}"
    );
}

#[tokio::test]
async fn arguments_are_checked_against_the_schema_the_model_was_handed() {
    let srv = start_mcp("mcp-args");
    let c = client();
    // A field that is not in the schema at all.
    let sentence = refuses(
        &c,
        &srv.base,
        ALEX,
        "game_get",
        json!({"game_id": "g1", "colour": "blue"}),
        "game_get",
    )
    .await;
    assert!(
        sentence.contains("colour"),
        "it names the field: {sentence}"
    );
    // The wrong shape for a field that is.
    let sentence = refuses(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({"game_id": "g1", "seats": "two"}),
        "game_play",
    )
    .await;
    assert!(sentence.contains("seats"), "it names the field: {sentence}");
    // Not an object at all.
    let (_, body) = rpc(
        &c,
        &srv.base,
        Some(MCP_TOKEN),
        Some(ALEX),
        "tools/call",
        json!({"name": "game_get", "arguments": "g1"}),
    )
    .await;
    let sentence = refusal(&body["result"]);
    assert_one_sentence(&sentence);
    assert!(sentence.contains("object"), "{sentence}");
    // And a required field left out.
    refuses(&c, &srv.base, ALEX, "game_get", json!({}), "game_id").await;
}

#[tokio::test]
async fn creating_a_game_says_what_is_missing() {
    let srv = start_mcp("mcp-create");
    let c = client();
    refuses(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "  ", "template": "chess"}),
        "title",
    )
    .await;
    let sentence = refuses(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Blank"}),
        "rules_js",
    )
    .await;
    assert!(
        sentence.contains("hidden-grid"),
        "it lists the templates to start from: {sentence}"
    );
    let sentence = refuses(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Cards", "template": "poker"}),
        "poker",
    )
    .await;
    // The schema's own enum is what refuses, and it names candidates; the full
    // list lives in the schema the model was handed, which is where a choice
    // is made rather than guessed.
    assert!(sentence.contains("hidden-grid"), "{sentence}");
    let listed = rpc_ok(&c, &srv.base, ALEX, "tools/list", json!({})).await;
    let create = listed["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "game_create")
        .cloned()
        .unwrap();
    let enumed = create["inputSchema"]["properties"]["template"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap())
        .collect::<Vec<_>>();
    for slug in [
        "grid-turns",
        "hidden-grid",
        "chess",
        "grid-push",
        "realtime-maze",
    ] {
        assert!(enumed.contains(&slug), "{slug} is not offered: {enumed:?}");
    }
}

#[tokio::test]
async fn rules_that_do_not_compile_come_back_as_the_rules_sentence() {
    let srv = start_mcp("mcp-compile");
    let c = client();
    let sentence = refuses(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Broken", "rules_js": "var game = { name: 'x', setup: function () { return ; }; };"}),
        "rules.js",
    )
    .await;
    // The engine's own words, on one line, without a backtrace in them.
    assert!(!sentence.contains("panicked"), "{sentence}");
    assert!(!sentence.contains("at src/"), "{sentence}");
}

#[tokio::test]
async fn a_game_that_is_not_there_or_not_yours() {
    let srv = start_mcp("mcp-owner");
    let c = client();
    let created = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Alex's game", "template": "grid-turns"}),
    )
    .await;
    let game_id = created["structuredContent"]["game_id"]
        .as_str()
        .unwrap()
        .to_owned();

    for tool in ["game_get", "game_test"] {
        let sentence = refuses(
            &c,
            &srv.base,
            SAM,
            tool,
            json!({"game_id": "no-such-game"}),
            "no-such-game",
        )
        .await;
        assert!(
            sentence.contains("game_get"),
            "it says where to look: {sentence}"
        );
    }
    refuses(
        &c,
        &srv.base,
        SAM,
        "game_get",
        json!({"game_id": game_id}),
        "another user",
    )
    .await;
    refuses(
        &c,
        &srv.base,
        SAM,
        "game_update",
        json!({"game_id": game_id, "note": "mine now"}),
        "another user",
    )
    .await;
    refuses(
        &c,
        &srv.base,
        ALEX,
        "game_update",
        json!({"game_id": "", "note": "nobody's"}),
        "game_get",
    )
    .await;
    // A version that was never written, named with the ones that are.
    let sentence = refuses(
        &c,
        &srv.base,
        ALEX,
        "game_get",
        json!({"game_id": game_id, "version": 9}),
        "9",
    )
    .await;
    assert!(sentence.contains("game_get"), "{sentence}");
}

#[tokio::test]
async fn a_play_test_stops_at_the_first_refusal_and_keeps_the_steps_that_ran() {
    let srv = start_mcp("mcp-test");
    let c = client();
    let created = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Sea battle", "template": "hidden-grid"}),
    )
    .await;
    let game_id = created["structuredContent"]["game_id"]
        .as_str()
        .unwrap()
        .to_owned();

    // An unknown move. A stopped play-test is a result, not a failed call:
    // the tool did its job, and the answer says where the game did not.
    let result = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_test",
        json!({
            "game_id": game_id,
            "moves": [
                {"player": "p0", "move": "place", "args": {"ship": 0, "row": 0, "col": 0, "dir": "h"}},
                {"player": "p0", "move": "launch", "args": {}},
            ],
        }),
    )
    .await;
    assert_eq!(
        result["isError"], false,
        "the play-test itself ran: {result}"
    );
    let data = &result["structuredContent"];
    let stopped = data["error"].as_str().expect("where it stopped");
    assert_one_sentence(stopped);
    assert!(stopped.contains("launch"), "it names the move: {stopped}");
    let text = result["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("stopped at step 2"), "{text}");
    assert_eq!(
        data["steps"].as_array().unwrap().len(),
        3,
        "the step that ran is kept"
    );
    assert_eq!(data["steps"][2]["ok"], false);
    assert!(
        data["steps"][0]["views"]["p0"].is_object(),
        "each step carries the seat's own view"
    );

    // Args that do not fit the move's own schema.
    let result = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_test",
        json!({
            "game_id": game_id,
            "moves": [{"player": "p0", "move": "place", "args": {"ship": 0, "row": 0}}],
        }),
    )
    .await;
    let stopped = result["structuredContent"]["error"].as_str().unwrap();
    assert_one_sentence(stopped);
    assert!(
        stopped.contains("col") && stopped.contains("place"),
        "it names the move and the field: {stopped}"
    );

    // A seat count the game does not take.
    refuses(
        &c,
        &srv.base,
        ALEX,
        "game_test",
        json!({"game_id": game_id, "seats": 1}),
        "seat",
    )
    .await;

    // The wrong turn, in a game where only one seat is active at a time.
    let checkers = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Checkers to test", "template": "grid-turns"}),
    )
    .await;
    let checkers_id = checkers["structuredContent"]["game_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let result = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_test",
        json!({
            "game_id": checkers_id,
            "moves": [{"player": "p1", "move": "move", "args": {"from": [5, 0], "to": [4, 1]}}],
        }),
    )
    .await;
    let stopped = result["structuredContent"]["error"]
        .as_str()
        .expect("where it stopped");
    assert_one_sentence(stopped);
    assert!(
        stopped.contains("p1"),
        "it names whose turn it was not: {stopped}"
    );
    assert!(
        stopped.contains("p0"),
        "it names whose turn it was: {stopped}"
    );
}

#[tokio::test]
async fn a_match_refuses_the_way_the_api_does() {
    let srv = start_mcp("mcp-match");
    let c = client();
    let created = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_create",
        json!({"title": "Checkers", "template": "grid-turns"}),
    )
    .await;
    let game_id = created["structuredContent"]["game_id"]
        .as_str()
        .unwrap()
        .to_owned();

    refuses(
        &c,
        &srv.base,
        ALEX,
        "game_state",
        json!({"match_id": "no-such-match"}),
        "no-such-match",
    )
    .await;
    refuses(
        &c,
        &srv.base,
        ALEX,
        "game_move",
        json!({"match_id": "", "move": "move"}),
        "game_play",
    )
    .await;

    // Too many seats for a two-player game, and a kind that does not exist yet.
    refuses(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({"game_id": game_id, "seats": [{"kind": "cpu"}, {"kind": "cpu"}]}),
        "seat",
    )
    .await;
    refuses(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({"game_id": game_id, "seats": [{"kind": "agent"}]}),
        "kind",
    )
    .await;

    let played = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_play",
        json!({"game_id": game_id, "seats": [{"kind": "cpu", "level": 1}]}),
    )
    .await;
    assert_eq!(played["isError"], false, "the match opens: {played}");
    let match_id = played["structuredContent"]["match_id"]
        .as_str()
        .unwrap()
        .to_owned();

    // A stranger cannot move in it, or read it.
    let sentence = refuses(
        &c,
        &srv.base,
        SAM,
        "game_move",
        json!({"match_id": match_id, "move": "resign", "args": {}}),
        "no seat",
    )
    .await;
    assert!(
        sentence.contains("game_play"),
        "it says how to get one: {sentence}"
    );
    refuses(
        &c,
        &srv.base,
        SAM,
        "game_state",
        json!({"match_id": match_id}),
        "no seat",
    )
    .await;

    // An unknown move name inside a live match.
    refuses(
        &c,
        &srv.base,
        ALEX,
        "game_move",
        json!({"match_id": match_id, "move": "fly", "args": {}}),
        "fly",
    )
    .await;

    // A stale board answers with the seq it should have drawn, so the frame
    // repaints instead of moving twice from what it saw.
    let stale = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_move",
        json!({"match_id": match_id, "move": "resign", "args": {}, "expect_seq": 7}),
    )
    .await;
    let sentence = refusal(&stale);
    assert_one_sentence(&sentence);
    assert!(sentence.contains("stale"), "{sentence}");
    assert_eq!(
        stale["structuredContent"]["seq"].as_i64(),
        Some(0),
        "the refusal carries the seq the frame should have"
    );

    // A move that lands, then the same match asked for another one.
    let first = call_tool(
        &c,
        &srv.base,
        ALEX,
        "game_move",
        json!({"match_id": match_id, "move": "resign", "args": {}, "expect_seq": 0}),
    )
    .await;
    assert_eq!(first["isError"], false, "the tap lands: {first}");
    assert_eq!(first["structuredContent"]["seq"].as_i64(), Some(1));
    let sentence = refuses(
        &c,
        &srv.base,
        ALEX,
        "game_move",
        json!({"match_id": match_id, "move": "resign", "args": {}}),
        "over",
    )
    .await;
    assert!(sentence.contains("over"), "{sentence}");
}
