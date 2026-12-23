"""The games turn is two calls, and the second carries the first's answer.

The games service is the real one, so what staging pins without a browser is the model's half: a
create from the template the prompt names, then a play that carries the id the create answered with
and the board size and fleet as lobby options — and a turn that ends once the match is open, so the
frame is the only thing left that can move a piece.
"""

import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

GAMES_TOOLS = [
    {"type": "function", "function": {"name": "game_create_mcp_games"}},
    {"type": "function", "function": {"name": "game_get_mcp_games"}},
    {"type": "function", "function": {"name": "game_play_mcp_games"}},
]
GAME_ID = "0f0d3a9b1c2d4e5f6a7b8c9d0e1f2a3b"
CREATED = f"created Sea battle version 1 as game_id {GAME_ID} from template hidden-grid"
CREATED_JSON = f'{{"game_id": "{GAME_ID}", "version": 1}}'
OPENED = "opened match 7a1b of Sea battle version 1: p0 is Alex; p1 is Computer"


def body(user, tool_results=()):
    messages = [
        {"role": "system", "content": "You are Game maker."},
        {"role": "user", "content": user},
    ]
    messages += [{"role": "tool", "tool_call_id": f"c{i}", "content": r} for i, r in enumerate(tool_results)]
    return {"messages": messages, "tools": GAMES_TOOLS}


class GamePlan(unittest.TestCase):
    def test_the_first_call_creates_the_template_the_prompt_names(self):
        _, _, call = server.reply_plan(body("e2e-game a 10x10 sea battle with five ships"))
        self.assertEqual(call, ("game_create_mcp_games", {"title": "Sea battle", "template": "hidden-grid"}))

    def test_chess_is_the_other_template(self):
        _, _, call = server.reply_plan(body("e2e-game open a game of chess"))
        self.assertEqual(call[1], {"title": "Chess", "template": "chess"})

    def test_the_second_call_plays_the_game_the_first_answered_with(self):
        _, _, call = server.reply_plan(body("e2e-game a 10x10 sea battle with five ships", [CREATED]))
        self.assertEqual(call[0], "game_play_mcp_games")
        self.assertEqual(call[1]["game_id"], GAME_ID)
        self.assertEqual(call[1]["options"], {"size": 10, "ships": [4, 3, 3, 2, 2]})

    def test_a_json_tool_result_is_read_as_well_as_the_sentence(self):
        _, _, call = server.reply_plan(body("e2e-game a 6x6 battle with three ships", [CREATED_JSON]))
        self.assertEqual(call[1]["game_id"], GAME_ID)
        self.assertEqual(call[1]["options"], {"size": 6, "ships": [4, 3, 2]})

    def test_a_plain_ask_opens_the_match_with_no_options(self):
        _, _, call = server.reply_plan(body("e2e-game sea battle", [CREATED]))
        self.assertEqual(call[1], {"game_id": GAME_ID})

    def test_the_turn_ends_once_the_match_is_open(self):
        _, text, call = server.reply_plan(body("e2e-game a 10x10 sea battle", [CREATED, OPENED]))
        self.assertIsNone(call, "a third call would open a second match")
        self.assertIn("Game on screen", text)

    def test_any_other_turn_still_answers_its_tool_result_generically(self):
        _, text, call = server.reply_plan(body("hello", ["image generated: img-e2e-1"]))
        self.assertIsNone(call)
        self.assertEqual(text, "Tool finished: e2e tool result received.")


if __name__ == "__main__":
    unittest.main()
