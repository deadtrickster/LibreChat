//! The MCP App document: the board the user sees in the chat.
//!
//! One resource, `ui://games/board`, assembled at read time from a shell and
//! one renderer per template. The shape is forced by the host: it binds a view
//! to a TOOL (`_meta.ui.resourceUri` on the tool declaration), not to a
//! result, so `game_play` cannot point at a different URI per game. The
//! document therefore picks its renderer from `view_kind` in the tool result
//! the host hands it — which keeps the per-template views genuinely separate
//! files, and keeps one URI.
//!
//! What every renderer is held to, and what `tests/mcp_app_view.rs` checks:
//!
//! * the handshake the fork's bridge answers (`ui/initialize`, then
//!   `ui/notifications/initialized` and `ui/notifications/size-changed`), and
//!   the theme the host names in `hostContext` — an App that reads only the
//!   style tokens paints a light box in a dark chat;
//! * moves go out as `tools/call` with the RAW tool name (`game_move`,
//!   `game_state`), because that is what the host validates against the
//!   server's own tool list;
//! * no network of any kind: the frame is served with `connect-src 'none'`, so
//!   a `fetch` would only fail in staging.

/// The shell: the handshake, the bridge, the board builder, the CSS.
const SHELL: &str = include_str!("../app/shell.html");
/// three.js, the subset the 3D boards use, built by `app/vendor/build.sh`. The
/// frame has no origin to load a script from, so the engine travels inline.
const THREE_JS: &str = include_str!("../app/vendor/three.bundle.js");
const THREE_SLOT: &str = "/* __THREE__ */";
/// One renderer per template, concatenated in this order into the shell.
const RENDERERS: &[(&str, &str)] = &[
    ("hidden-grid", include_str!("../app/view-hidden-grid.js")),
    ("grid-turns", include_str!("../app/view-grid-turns.js")),
    ("chess", include_str!("../app/view-chess.js")),
    ("grid-push", include_str!("../app/view-grid-push.js")),
    (
        "realtime-maze and plain",
        include_str!("../app/view-maze-and-plain.js"),
    ),
];

const SLOT: &str = "/* __RENDERERS__ */";

/// The document `resources/read` answers with, ready to be dropped into the
/// sandboxed frame.
pub fn board_document() -> String {
    let mut all = String::new();
    for (name, src) in RENDERERS {
        all.push_str(&format!("\n// ---- renderer: {name} ----\n"));
        all.push_str(src.trim());
        all.push('\n');
    }
    SHELL
        .replace(THREE_SLOT, THREE_JS.trim())
        .replace(SLOT, &all)
}

/// Every renderer key the document can draw, so a test can hold it to the
/// template slugs. `plain` is the fallback for a game with no template.
pub fn renderer_kinds() -> Vec<&'static str> {
    vec![
        "hidden-grid",
        "grid-turns",
        "chess",
        "grid-push",
        "realtime-maze",
        "plain",
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_document_is_the_shell_plus_every_renderer() {
        let doc = board_document();
        assert!(!doc.contains(SLOT), "the renderer slot was not filled");
        assert!(!doc.contains(THREE_SLOT), "the engine slot was not filled");
        assert!(
            doc.contains("REVISION:\"187\""),
            "three.js is inlined, at the version SOURCES pins"
        );
        for kind in renderer_kinds() {
            assert!(
                doc.contains(&format!("renderers['{kind}']")),
                "no renderer for {kind}"
            );
        }
    }

    #[test]
    fn the_document_talks_to_the_host_and_never_to_a_network() {
        let doc = board_document();
        for needle in [
            "ui/initialize",
            "ui/notifications/initialized",
            "ui/notifications/tool-result",
            "ui/notifications/size-changed",
            "ui/notifications/host-context-changed",
            "context.theme === 'dark'",
            "document.documentElement.style.colorScheme",
            "window.parent.postMessage",
            "'game_move'",
            "'game_state'",
        ] {
            assert!(doc.contains(needle), "the bridge is missing {needle}");
        }
        for forbidden in [
            "fetch(",
            "XMLHttpRequest",
            "WebSocket",
            "import(",
            "src=http",
        ] {
            assert!(
                !doc.contains(forbidden),
                "the frame reaches out with {forbidden}"
            );
        }
    }

    #[test]
    fn a_renderer_that_throws_still_leaves_a_board() {
        let doc = board_document();
        assert!(
            doc.contains("renderers.plain.draw(api, game)"),
            "a throwing renderer must fall back to the state itself"
        );
    }
}
