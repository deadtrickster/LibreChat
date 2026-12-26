"""The mock's drawer routes keep head-api's shape, per the parity fixtures beside this file.

The fixtures are head-api's real answers (`crates/bridge/tests/head_api.rs`); the mock replays
their shape with the rows a spec seeded, and this test keeps the two from drifting and pins the
rules the contract states: a child is `{id, title, state, model, started_ms,
last_message_preview}`, a transcript page is the newest rows below `before` with a cursor that
walks the ordinals, and a board write is 202 queued with its own refusals by code.
"""

import json
import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

FIXTURES = HERE / "fixtures" / "head_api"
SESSION = "drawers@staging"


def load_fixture(name):
    """A fixture's `(status, body)`, exactly as the file spells it."""
    status, _, body = (FIXTURES / name).read_text().partition("\n")
    return int(status.split()[1]), json.loads(body)


def golden(name, **values):
    """A fixture whose `<placeholders>` stand where a number belongs, filled as head-api sent it."""
    text = (FIXTURES / name).read_text()
    status, _, body = text.partition("\n")
    for placeholder, value in values.items():
        body = body.replace(placeholder, str(value))
    return int(status.split()[1]), json.loads(body)


TOOL_BLOCK = golden("child-transcript-200.json", **{"<ts>": 1})[1]["rows"][2]["block"]


def rows_of(count, first=0):
    """`count` alternating rows from ordinal `first`, each with a distinct text."""
    out = []
    for i in range(first, first + count):
        if i % 3 == 2:
            out.append({"kind": "tool", "call_id": f"call_{i}", "block": TOOL_BLOCK, "i": i, "ts": 1})
        elif i % 3 == 1:
            out.append({"kind": "assistant", "text": f"step {i}", "truncated": False, "i": i, "ts": 1})
        else:
            out.append({"kind": "user", "speaker": "agent", "text": f"prompt {i}", "i": i, "ts": 1})
    return out


class ChildrenFixtures(unittest.TestCase):
    def setUp(self):
        server.seed_head_children([])
        server.seed_head_todos({})

    def test_the_golden_child_has_the_six_keys_in_head_api_order(self):
        _, body = golden("children-200.json", **{"<started_ms>": 1})
        child = body["children"][0]
        self.assertEqual(
            list(child),
            ["id", "title", "state", "model", "started_ms", "last_message_preview"],
        )
        self.assertEqual(child["state"], "done")
        # The mock's row is that shape, and nothing else.
        seeded = server.head_child("s-1", title="t", state="running", model="m", started_ms=5)
        self.assertEqual(list(server.head_child_row(seeded)), list(child))

    def test_the_states_are_head_api_five_words(self):
        self.assertEqual(
            server.CHILD_STATES, ("running", "done", "stopped mid-turn", "idle", "stopped")
        )
        self.assertEqual(server.head_child("s-1", state="paused")["state"], "done")

    def test_a_session_with_no_children_lists_none(self):
        self.assertEqual(server.head_children(SESSION), [])

    def test_a_child_is_listed_without_its_transcript_rows(self):
        server.seed_head_children(
            [{"parent": SESSION, "id": "s-kid", "title": "fix the fence", "rows": rows_of(4)}]
        )
        listed = server.head_children(SESSION)
        self.assertEqual(len(listed), 1)
        self.assertEqual(listed[0]["title"], "fix the fence")
        self.assertNotIn("rows", listed[0])
        # Another session does not list it.
        self.assertEqual(server.head_children("other@staging"), [])

    def test_a_child_without_a_parent_or_an_id_is_nobody_s(self):
        server.seed_head_children([{"id": "s-orphan"}, {"parent": SESSION}])
        self.assertEqual(server.head_children(SESSION), [])


class TranscriptPaging(unittest.TestCase):
    def setUp(self):
        server.seed_head_children(
            [
                {
                    "parent": SESSION,
                    "id": "s-kid",
                    "title": "fix the fence",
                    "rows": rows_of(7),
                    "open_cards": [],
                }
            ]
        )

    def test_the_golden_page_keeps_head_api_keys_and_order(self):
        _, body = golden("child-transcript-200.json", **{"<ts>": 1})
        self.assertEqual(list(body), ["child", "rows", "total", "dropped", "next_before"])
        self.assertEqual([row["i"] for row in body["rows"]], [0, 1, 2, 3])
        self.assertEqual(body["rows"][1]["calls"], [{"id": "call_kid_read", "name": "read"}])
        self.assertEqual(body["rows"][2]["kind"], "tool")
        self.assertIn('"version":2', body["rows"][2]["block"])
        # The mock's page is the same shape.
        status, page = server.head_child_transcript(SESSION, "s-kid")
        self.assertEqual(status, 200)
        self.assertEqual(list(page), ["child", "rows", "total", "dropped", "next_before"])
        self.assertEqual(page["total"], 7)
        self.assertEqual([row["i"] for row in page["rows"]], list(range(7)))
        self.assertIsNone(page["next_before"])

    def test_a_page_is_the_newest_rows_below_before_and_the_cursor_walks_back(self):
        # 7 rows, 3 per page: the newest 3 are 4..6, the cursor is the oldest of them.
        _, page = server.head_child_transcript(SESSION, "s-kid", limit=3)
        self.assertEqual([row["i"] for row in page["rows"]], [4, 5, 6])
        self.assertEqual(page["next_before"], 4)
        _, page = server.head_child_transcript(SESSION, "s-kid", limit=3, before=4)
        self.assertEqual([row["i"] for row in page["rows"]], [1, 2, 3])
        self.assertEqual(page["next_before"], 1)
        # The last page reaches the top: no cursor, though it is shorter than the limit.
        _, page = server.head_child_transcript(SESSION, "s-kid", limit=3, before=1)
        self.assertEqual([row["i"] for row in page["rows"]], [0])
        self.assertIsNone(page["next_before"])

    def test_limit_is_clamped_to_head_api_bounds_and_a_word_is_the_default(self):
        _, page = server.head_child_transcript(SESSION, "s-kid", limit="9999")
        self.assertEqual(len(page["rows"]), 7)
        _, page = server.head_child_transcript(SESSION, "s-kid", limit="many")
        self.assertEqual(len(page["rows"]), 7)
        _, page = server.head_child_transcript(SESSION, "s-kid", limit="0")
        self.assertEqual([row["i"] for row in page["rows"]], [6])

    def test_a_child_of_another_session_is_the_404_golden_s_code(self):
        status, expected = load_fixture("child-transcript-404.json")
        got_status, payload = server.head_child_transcript(SESSION, "s-foreign")
        self.assertEqual(got_status, status)
        self.assertEqual(payload["error"]["code"], expected["error"]["code"])
        self.assertIn("s-foreign", payload["error"]["message"])

    def test_open_cards_ride_the_page_only_when_the_child_has_any(self):
        _, page = server.head_child_transcript(SESSION, "s-kid")
        self.assertNotIn("open_cards", page)
        server.seed_head_children(
            [
                {
                    "parent": SESSION,
                    "id": "s-kid",
                    "rows": rows_of(1),
                    "open_cards": [{"req_id": "r1", "kind": "question"}],
                }
            ]
        )
        _, page = server.head_child_transcript(SESSION, "s-kid")
        self.assertEqual(page["open_cards"], [{"req_id": "r1", "kind": "question"}])


class Board(unittest.TestCase):
    def setUp(self):
        server.seed_head_todos({})
        server.HEAD_TODO_WRITES.clear()

    def test_the_golden_board_keeps_head_api_words(self):
        _, body = load_fixture("todos-200.json")
        self.assertEqual(list(body), ["todos"])
        row = body["todos"][0]
        self.assertEqual(list(row), ["content", "status", "by", "needs"])
        self.assertEqual(row["status"], "in_progress")
        self.assertEqual(row["needs"], [{"kind": "row", "content": "Write the golden"}])
        server.seed_head_todos({SESSION: body["todos"]})
        with server.DRAWERS_LOCK:
            self.assertEqual(server.HEAD_TODOS[SESSION], body["todos"])

    def test_the_five_statuses_are_the_daemon_s(self):
        self.assertEqual(
            server.TODO_STATUSES, ("pending", "in_progress", "completed", "postponed", "cancelled")
        )

    def test_an_add_is_202_with_the_golden_shape(self):
        status, expected = load_fixture("todos-post-202.json")
        got, payload = server.write_head_todo(SESSION, {"content": "Pin the card dock"})
        self.assertEqual(got, status)
        self.assertEqual(list(payload), list(expected))
        self.assertEqual(payload["by"], "operator")
        self.assertEqual(payload["status"], "pending")
        with server.DRAWERS_LOCK:
            self.assertEqual(server.HEAD_TODOS[SESSION][0]["content"], "Pin the card dock")

    def test_a_move_changes_the_state_of_the_one_row_with_those_words(self):
        server.seed_head_todos({SESSION: [{"content": "Write the golden", "by": "operator"}]})
        status, payload = server.write_head_todo(
            SESSION, {"content": "Write the golden", "status": "completed"}, move=True
        )
        self.assertEqual(status, 202)
        self.assertEqual(payload["status"], "completed")
        with server.DRAWERS_LOCK:
            self.assertEqual(server.HEAD_TODOS[SESSION][0]["status"], "completed")

    def test_a_model_s_row_is_the_403_golden_naming_the_author(self):
        server.seed_head_todos({SESSION: [{"content": "Draft the route", "by": "model"}]})
        status, expected = load_fixture("todos-patch-403-not-yours.json")
        got, payload = server.write_head_todo(
            SESSION, {"content": "Draft the route", "status": "completed"}, move=True
        )
        self.assertEqual(got, status)
        self.assertEqual(payload["error"]["code"], expected["error"]["code"])
        self.assertEqual(payload["error"]["message"], expected["error"]["message"])
        # The row did not move.
        with server.DRAWERS_LOCK:
            self.assertEqual(server.HEAD_TODOS[SESSION][0]["status"], "pending")

    def test_words_no_row_carries_are_no_row_and_the_same_words_twice_are_already_there(self):
        server.seed_head_todos({SESSION: [{"content": "a", "by": "operator"}]})
        status, payload = server.write_head_todo(SESSION, {"content": "b", "status": "pending"}, move=True)
        self.assertEqual((status, payload["error"]["code"]), (404, "no_row"))
        status, payload = server.write_head_todo(SESSION, {"content": "a"})
        self.assertEqual((status, payload["error"]["code"]), (409, "already_there"))

    def test_no_words_or_a_sixth_status_is_refused_by_code(self):
        for content in ("", "   ", None, 5):
            status, payload = server.write_head_todo(SESSION, {"content": content})
            self.assertEqual((status, payload["error"]["code"]), (400, "no_content"))
        status, payload = server.write_head_todo(SESSION, {"content": "x", "status": "done"})
        self.assertEqual((status, payload["error"]["code"]), (400, "bad_status"))

    def test_every_write_is_recorded_so_a_spec_can_read_it_back(self):
        server.write_head_todo(SESSION, {"content": "a"})
        server.write_head_todo(SESSION, {"content": "a", "status": "completed"}, move=True)
        writes = list(server.HEAD_TODO_WRITES)
        self.assertEqual([w["move"] for w in writes], [False, True])
        self.assertEqual(writes[1]["status"], "completed")


class DrawerPaths(unittest.TestCase):
    def test_the_transcript_path_is_the_session_one(self):
        match = server.HEAD_TRANSCRIPT_PATH.match(
            "/head/v1/sessions/drawers%40staging/children/s-kid/transcript"
        )
        self.assertIsNotNone(match)
        self.assertEqual(match.group(2), "s-kid")
        self.assertIsNone(server.HEAD_TRANSCRIPT_PATH.match("/head/v1/sessions/x/children"))
        self.assertIsNone(server.HEAD_TRANSCRIPT_PATH.match("/head/v1/sessions/x/children/a/b"))


if __name__ == "__main__":
    unittest.main()
