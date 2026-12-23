//! The public/secret/hidden view convention.
//!
//! A seat receives `public` plus its own `secret` entry and nothing else;
//! a spectator receives `public` only; `hidden` never leaves the process.
//! There is no per-game view function in v1, so a game cannot leak by
//! mistake — the only serializer a client ever sees is the one here.

use serde_json::{json, Map, Value};

/// The per-seat view of a snapshot, as the `view` SSE frame carries it.
pub fn view_for(snapshot: &Value, you: Option<&str>, seq: i64) -> Value {
    let mut view = Map::new();
    view.insert(
        "you".into(),
        match you {
            Some(p) => Value::String(p.to_owned()),
            None => Value::Null,
        },
    );
    view.insert("seq".into(), json!(seq));
    view.insert(
        "public".into(),
        snapshot.get("public").cloned().unwrap_or(Value::Null),
    );
    // Only the caller's own secret entry is ever picked out of the state.
    let secret = match you {
        Some(p) => snapshot
            .get("secret")
            .and_then(|s| s.get(p))
            .cloned()
            .unwrap_or(Value::Null),
        None => Value::Null,
    };
    view.insert("secret".into(), secret);
    Value::Object(view)
}

/// True once the state says the match is over: `public.over` truthy.
pub fn is_over(snapshot: &Value) -> bool {
    snapshot
        .get("public")
        .and_then(|p| p.get("over"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
}

/// The winner as the `over` frame carries it: `public.winner`, which a
/// game sets to a player id or `"draw"`, or null when it left none.
pub fn winner_of(snapshot: &Value) -> Value {
    snapshot
        .get("public")
        .and_then(|p| p.get("winner"))
        .cloned()
        .unwrap_or(Value::Null)
}

/// The `seats` frame: id, name, kind, online. A cpu seat is always
/// online; a human seat counts as online once it is claimed (live
/// presence tracking is a later package).
pub fn seats_frame(seats: &[crate::store::Seat]) -> Value {
    let list: Vec<Value> = seats
        .iter()
        .map(|s| {
            json!({
                "id": s.player,
                "name": s.name,
                "kind": s.kind,
                "online": s.kind == "cpu" || s.user_id.is_some(),
            })
        })
        .collect();
    Value::Array(list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_seat_gets_public_and_its_own_secret_only() {
        let snap = json!({
            "public": {"turn": "p0"},
            "secret": {"p0": {"fleet": [1, 2]}, "p1": {"fleet": [3, 4]}},
            "hidden": {"deck": [9]},
        });
        let v = view_for(&snap, Some("p0"), 3);
        assert_eq!(v["you"], "p0");
        assert_eq!(v["seq"], 3);
        assert_eq!(v["public"]["turn"], "p0");
        assert_eq!(v["secret"], json!({"fleet": [1, 2]}));
        // The serialized view carries no trace of the other fleet or the deck.
        let wire = v.to_string();
        assert!(!wire.contains("3, 4") && !wire.contains("[3,4]"));
        assert!(!wire.contains("deck"));
        assert!(!wire.contains("hidden"));
    }

    #[test]
    fn a_spectator_gets_public_only() {
        let snap = json!({
            "public": {"turn": "p0"},
            "secret": {"p0": {"fleet": [1]}},
            "hidden": {"deck": [9]},
        });
        let v = view_for(&snap, None, 0);
        assert_eq!(v["you"], Value::Null);
        assert_eq!(v["secret"], Value::Null);
        assert!(!v.to_string().contains("fleet"));
        assert!(!v.to_string().contains("deck"));
    }
}
