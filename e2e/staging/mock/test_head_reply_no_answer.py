"""The session turns that leave nothing to read, and the one that leaves only a notice.

`e2e-no-reply` answers with no text, no tool fence and no card: that is the turn the client names
with its own line rather than a blank bubble (`com_ui_letibot_no_reply`). `e2e-notice-only` leaves
the notice and nothing else, which is not a reply either. e2e/specs/staging/90-reflow.spec.ts
shoots both rows.
"""

import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402


def body(text, model="e2e-session@staging"):
    return {"model": model, "messages": [{"role": "user", "content": text}]}


class HeadReplyWithoutAnAnswer(unittest.TestCase):
    def test_no_reply_holds_nothing_a_bubble_could_show(self):
        reply = server.head_reply(body("nothing to read e2e-no-reply"))
        self.assertEqual(reply, "")

    def test_notice_only_is_a_notice_and_nothing_else(self):
        reply = server.head_reply(body("only a notice e2e-notice-only", model="notes@staging"))
        self.assertIn("```letibot-notice", reply)
        self.assertNotIn("letibot-tool", reply)
        self.assertNotIn("letibot-card", reply)

    def test_an_ordinary_turn_still_carries_its_tool_row(self):
        reply = server.head_reply(body("the usual question"))
        self.assertIn("letibot-tool", reply)


if __name__ == "__main__":
    unittest.main()
