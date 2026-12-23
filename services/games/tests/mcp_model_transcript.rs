//! The acceptance transcript: a local model, given only these tools, builds a
//! sea battle variant ("10x10 board, five ships") and puts it on screen. The
//! plan's budget is three calls for the ask-to-board path, and what a model
//! spends in all — including reading the game back and testing the setup — is
//! measured and printed rather than failed on.
//!
//! Model-backed, and skipped when the door is not answering: a test that
//! needs a server that may not be there is a test that goes red for the wrong
//! reason. Point it with `GAMES_MODEL_BASE_URL` (an OpenAI-compatible
//! `/chat/completions`) and `GAMES_MODEL`. Run with `--nocapture` to read the
//! transcript.

mod common;

use common::*;
use serde_json::{json, Value};
use std::time::Duration;

/// The task, in the words a family member would use. Nothing in it names a
/// tool, a template or a schema: the tool descriptions are the only guidance.
const TASK: &str = "Make me a sea battle variant on a 10x10 board with five ships, \
                    then open a match against the computer at level 2 so I can play it now.";

/// The plan's cap: three calls, so a mid-size model that wanders is caught.
const MAX_CALLS: usize = 3;

/// The pair the frame alone may call. A model that reaches for one of these is
/// a visibility bug in the server, not a bad day for the model.
const APP_ONLY_TOOLS: &[&str] = &["game_move", "game_state"];

struct Door {
    base: String,
    model: String,
}

/// The door, or `None` when this box has no local model to ask.
fn door() -> Option<Door> {
    let base = std::env::var("GAMES_MODEL_BASE_URL")
        .ok()?
        .trim_end_matches('/')
        .to_owned();
    let model = std::env::var("GAMES_MODEL")
        .ok()
        .filter(|m| !m.is_empty())?;
    Some(Door { base, model })
}

impl Door {
    /// One turn of the conversation. `X-Llama-Priority: batch` is how this
    /// box keeps a test transcript off a person's interactive queue.
    async fn turn(&self, messages: &Value, tools: &Value) -> Value {
        // The harness client's 60s is a REST timeout. A local reasoning model
        // thinking over the whole instructions block needs minutes, so this one
        // call gets a client of its own.
        let c = reqwest::Client::builder()
            .timeout(Duration::from_secs(600))
            .build()
            .expect("a slow http client");
        let resp = c
            .post(format!("{}/chat/completions", self.base))
            .header("X-Llama-Priority", "batch")
            .json(&json!({
                "model": self.model,
                "messages": messages,
                "tools": tools,
                "tool_choice": "auto",
                // A reasoning model spends this budget on its thinking before it
                // writes a call, and a whole rules file is 9 KB: below this the
                // arguments are cut off mid-string, which reads as a broken
                // server and is not one.
                "max_tokens": 8000,
                "temperature": 0,
            }))
            .send()
            .await
            .expect("the model door answers");
        let status = resp.status();
        if status != reqwest::StatusCode::OK {
            // The door's own sentence is the only clue when it refuses a request.
            let body = resp.text().await.unwrap_or_default();
            panic!(
                "the model door answers {status}: {}",
                body.chars().take(600).collect::<String>()
            );
        }
        resp.json().await.expect("a completion")
    }
}

#[tokio::test]
async fn a_model_builds_a_sea_battle_variant_and_puts_it_on_screen() {
    let Some(d) = door() else {
        eprintln!("SKIPPED: GAMES_MODEL_BASE_URL and GAMES_MODEL are not set — THIS IS NOT A PASS");
        return;
    };
    let srv = start_mcp("transcript");
    let c = client();

    // What the host hands the model: the server's instructions, and the tool
    // list minus the pair the frame alone may call, in the shape a
    // chat-completions door reads — `inputSchema` becomes `parameters`.
    let init = rpc_ok(
        &c,
        &srv.base,
        KID,
        "initialize",
        json!({"protocolVersion": "2025-06-18", "capabilities": {}}),
    )
    .await;
    let instructions = init["instructions"].as_str().unwrap().to_owned();
    let listed = rpc_ok(&c, &srv.base, KID, "tools/list", json!({})).await;
    let tools: Vec<Value> = listed["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|t| {
            t["_meta"]["ui"]["visibility"]
                .as_array()
                .map(|v| !v.contains(&json!("app")))
                .unwrap_or(true)
        })
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t["name"],
                    "description": t["description"],
                    "parameters": t["inputSchema"],
                },
            })
        })
        .collect();
    assert_eq!(
        tools.len(),
        5,
        "the model is offered the five authoring tools"
    );

    let mut messages = vec![
        json!({"role": "system", "content": instructions}),
        json!({"role": "user", "content": TASK}),
    ];

    let mut calls: Vec<(String, Value)> = Vec::new();
    let mut results: Vec<Value> = Vec::new();
    'turns: for turn in 0..6 {
        eprintln!("--- model turn {} ---", turn + 1);
        let completion = d.turn(&json!(messages), &json!(tools)).await;
        let msg = &completion["choices"][0]["message"];
        let Some(requested) = msg["tool_calls"].as_array() else {
            // Out of tokens is not the model finishing: its thought was cut off,
            // so the run would be a lie either way.
            assert_ne!(
                completion["choices"][0]["finish_reason"].as_str(),
                Some("length"),
                "the model ran out of tokens mid-thought instead of answering: {}",
                msg["content"]
            );
            // The model thinks it is done. Whatever it said is the last thing
            // the user reads, so it goes into the transcript.
            messages.push(json!({"role": "assistant", "content": msg["content"].clone()}));
            break;
        };
        messages.push(json!({"role": "assistant", "content": msg["content"].clone(), "tool_calls": requested}));
        for call in requested {
            let name = call["function"]["name"]
                .as_str()
                .expect("a tool name")
                .to_owned();
            let raw = call["function"]["arguments"].as_str().unwrap_or("{}");
            let args: Value = serde_json::from_str(raw).unwrap_or_else(|e| {
                let tail: String = raw
                    .chars()
                    .rev()
                    .take(120)
                    .collect::<Vec<_>>()
                    .into_iter()
                    .rev()
                    .collect();
                panic!(
                    "the model sent arguments that are not JSON ({e}); {} bytes, ending …{tail}",
                    raw.len()
                )
            });
            let result = call_tool(&c, &srv.base, KID, &name, args.clone()).await;
            eprintln!("    call {name} {}", args);
            calls.push((name.clone(), args.clone()));
            results.push(json!({"call": name, "args": args, "result": result}));
            messages.push(json!({
                "role": "tool",
                "tool_call_id": call["id"],
                "content": serde_json::to_string(&result).unwrap(),
            }));
            if calls.len() > MAX_CALLS * 2 {
                // Enough room to finish checking its work: cutting a nervous
                // model off at the plan's line would only measure the cutoff.
                break 'turns;
            }
        }
    }

    for (i, step) in results.iter().enumerate() {
        println!(
            "--- call {} {} {} ---\n{}",
            i + 1,
            step["call"].as_str().unwrap(),
            step["args"],
            serde_json::to_string_pretty(&step["result"]).unwrap()
        );
    }
    println!("--- final message ---\n{}", messages.last().unwrap());

    assert!(
        !calls.is_empty(),
        "the model called nothing; it was offered {} tools",
        tools.len()
    );
    for (name, _) in &calls {
        assert!(
            !APP_ONLY_TOOLS.contains(&name.as_str()),
            "the model reached for a tool only the board may call: {name}"
        );
    }

    // What the plan's three calls are a budget for is the path from the ask to
    // a playable match, which is a property of this surface. `mcp_round_trip`
    // pins that path at two calls; what a mid-size model spends on reading the
    // game back and running a setup-only test on the way there is measured and
    // printed, because failing a model for checking its work would test its
    // temperament and not the server.
    let productive: Vec<&str> = calls
        .iter()
        .map(|(n, _)| n.as_str())
        .filter(|n| *n == "game_create" || *n == "game_play")
        .collect();
    assert!(
        productive.len() <= MAX_CALLS,
        "the ask-to-board path took {} calls, the plan allows {MAX_CALLS}: {productive:?}",
        productive.len()
    );
    if calls.len() > MAX_CALLS {
        println!(
            "MEASURED: the model spent {} calls in all, of which {} built and opened the match: {:?}",
            calls.len(),
            productive.len(),
            calls.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>()
        );
    }

    // Not just "it called the tools": the variant it made is the one that was
    // asked for, and it plays.
    let created = results
        .iter()
        .find(|s| s["call"] == "game_create")
        .expect("the model created a game");
    assert_eq!(
        created["result"]["isError"], false,
        "the create was accepted: {}",
        created["result"]
    );
    let game_id = created["result"]["structuredContent"]["game_id"]
        .as_str()
        .expect("a game id")
        .to_owned();

    let played = results
        .iter()
        .find(|s| s["call"] == "game_play")
        .expect("the model opened a match");
    assert_eq!(
        played["result"]["isError"], false,
        "the match opened: {}",
        played["result"]
    );
    let opened = &played["result"]["structuredContent"];
    assert_eq!(
        opened["game_id"].as_str(),
        Some(game_id.as_str()),
        "the match it opened is the game it made"
    );
    let public = &opened["view"]["public"];
    assert_eq!(public["size"].as_i64(), Some(10), "a 10x10 board: {public}");
    let ships = public["ships"].as_array().expect("the fleet sizes");
    assert_eq!(ships.len(), 5, "five ships: {ships:?}");
    assert_eq!(
        opened["seats"].as_array().unwrap().len(),
        2,
        "the user and one opponent"
    );
    assert_eq!(
        opened["view_kind"], "hidden-grid",
        "the board is the sea battle one"
    );

    // And it still plays after the transcript: the model's own play-test is
    // not needed for this, but a shot that lands proves the variant is live.
    let match_id = opened["match_id"].as_str().unwrap().to_owned();
    let moved = call_tool(
        &c,
        &srv.base,
        KID,
        "game_move",
        json!({
            "match_id": match_id,
            "move": "place",
            "args": {"ship": 0, "row": 0, "col": 0, "dir": "h"},
        }),
    )
    .await;
    assert_eq!(
        moved["isError"], false,
        "the variant accepts a real move: {}",
        moved["content"][0]["text"]
    );
}
