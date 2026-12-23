//! The five shipped templates, embedded in the binary.
//!
//! `game_create {template}` hands these out so a model starts from a game
//! that already plays instead of writing one from nothing. They are embedded
//! rather than read from disk so the container needs no data directory to
//! serve them, and the tests that play them read the same files — the copy a
//! template tool hands out is the copy `tests/sea_battle_e2e.rs` drives.

pub struct Template {
    /// The slug `game_create` takes: the directory name under `templates/`.
    pub slug: &'static str,
    pub name: &'static str,
    /// Which MCP App renderer draws this game's state. A game built without a
    /// template gets `plain`, which shows the seat's state and nothing else.
    pub view_kind: &'static str,
    /// One sentence the model reads when choosing. The move names are in it
    /// because those are what a first `game_test` needs.
    pub blurb: &'static str,
    pub rules_js: &'static str,
    pub view_js: &'static str,
}

pub const TEMPLATES: &[Template] = &[
    Template {
        slug: "grid-turns",
        name: "Checkers",
        view_kind: "grid-turns",
        blurb: "English draughts on 8x8, two seats: moves are `move` with from and to as [row, col], \
                a jump is forced while one is on, and a chain must be finished with the same piece.",
        rules_js: include_str!("../templates/grid-turns/rules.js"),
        view_js: include_str!("../templates/grid-turns/view.js"),
    },
    Template {
        slug: "hidden-grid",
        name: "Sea battle",
        view_kind: "hidden-grid",
        blurb: "Two fleets on a grid, each visible only to its own seat, two seats: `place` with \
                ship, row, col, dir then `fire` with row and col. Board size and the ship lengths \
                are match options, so a variant like 10x10 with five ships is an option, not a rewrite.",
        rules_js: include_str!("../templates/hidden-grid/rules.js"),
        view_js: include_str!("../templates/hidden-grid/view.js"),
    },
    Template {
        slug: "chess",
        name: "Chess",
        view_kind: "chess",
        blurb: "Chess, two seats, p0 white: `move` with from and to as squares (\"e2\", \"e4\") and an \
                optional promotion, plus `resign`. The position is a FEN in public.fen and a cpu \
                seat plays up to level 4.",
        rules_js: include_str!("../templates/chess/rules.js"),
        view_js: include_str!("../templates/chess/view.js"),
    },
    Template {
        slug: "grid-push",
        name: "Grid push",
        view_kind: "grid-push",
        blurb: "Sokoban, one seat: `step` with dir up/down/left/right, plus `undo`, `restart` and \
                `next`. Five levels ship in the file; a new one is a string array in LEVELS.",
        rules_js: include_str!("../templates/grid-push/rules.js"),
        view_js: include_str!("../templates/grid-push/view.js"),
    },
    Template {
        slug: "realtime-maze",
        name: "Maze chase",
        view_kind: "realtime-maze",
        blurb: "A maze with 1-4 seats and `move` with dir: the shape of a realtime game. The tick \
                itself is a later package, so today it plays turn by turn.",
        rules_js: include_str!("../templates/realtime-maze/rules.js"),
        view_js: include_str!("../templates/realtime-maze/view.js"),
    },
];

pub fn find(slug: &str) -> Option<&'static Template> {
    TEMPLATES.iter().find(|t| t.slug == slug)
}

/// Every slug, in the order a refusal should name them.
pub fn slugs() -> Vec<&'static str> {
    TEMPLATES.iter().map(|t| t.slug).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_template_carries_both_halves_and_a_kind() {
        assert_eq!(TEMPLATES.len(), 5);
        for t in TEMPLATES {
            assert!(!t.rules_js.trim().is_empty(), "{} has no rules", t.slug);
            assert!(!t.view_js.trim().is_empty(), "{} has no view", t.slug);
            assert!(!t.blurb.contains('\n'), "{}: a blurb is one line", t.slug);
            // The renderer key is the slug, so the app needs no second table.
            assert_eq!(t.view_kind, t.slug);
        }
        assert_eq!(
            slugs(),
            vec![
                "grid-turns",
                "hidden-grid",
                "chess",
                "grid-push",
                "realtime-maze"
            ]
        );
    }

    #[test]
    fn a_slug_finds_its_template_and_a_stranger_does_not() {
        assert_eq!(find("chess").map(|t| t.name), Some("Chess"));
        assert!(find("poker").is_none(), "an unknown slug is not a template");
        assert!(find("").is_none(), "an empty slug is not a template");
    }
}
