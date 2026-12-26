"""The mock's history over record rows against head-api's turn reading: a wake turn is its own turn.

The record is the touch-scroll session's tail: the operator's prompt and its answer, then a
restart, deliveries and the replies the model gave them. head-api (`Turns` in head_api.rs, its
goldens in crates/bridge/tests/fixtures/head_api) opens a turn on each delivery after a finished
answer or a restart row and marks that row `wake`; a delivery inside a running turn keeps it.
"""

import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

T = "s-mock#t0"
RECORD = [
    {"seq": 0, "kind": "user", "speaker": "operator", "text": "check touch scroll"},
    {"seq": 1, "kind": "assistant", "text": "Reading.", "calls": 1},
    {"seq": 2, "kind": "tool_result", "text": "ok"},
    {"seq": 3, "kind": "user", "speaker": "agent", "text": "[meanwhile] 1 room message while you worked"},
    {"seq": 4, "kind": "assistant", "text": "Touch scroll report."},
    {"seq": 5, "kind": "user", "speaker": "agent", "text": "[restart] daemon restarted"},
    {"seq": 6, "kind": "user", "speaker": "agent", "text": "[meanwhile] 2 room messages while you worked"},
    {"seq": 7, "kind": "reasoning", "text": "nothing to do"},
    {"seq": 8, "kind": "assistant", "text": "Standing by."},
    {"seq": 9, "kind": "notice", "text": "[monitor] beyond the ask: wrote x.js"},
    {"seq": 10, "kind": "user", "speaker": "agent", "text": "#7305 [host] from a@b (s) to all\n> stack 8"},
    {"seq": 11, "kind": "assistant", "text": "Nothing pending."},
]


class WakeTurns(unittest.TestCase):
    def test_each_wake_opens_its_own_turn(self):
        items = {i["seq"]: i for i in server.record_items(RECORD, T)}
        self.assertEqual(sorted(items), [0, 1, 3, 4, 5, 6, 8, 9, 10, 11])
        turns = {seq: (i["turn_id"], i.get("wake", False)) for seq, i in items.items()}
        self.assertEqual(turns[3], (f"{T}#0", False))
        self.assertEqual(turns[4], (f"{T}#0", False))
        self.assertEqual(turns[5], (f"{T}#5", True))
        # After a restart row, whatever the session is handed is new work: its own wake turn.
        self.assertEqual(turns[6], (f"{T}#6", True))
        self.assertEqual(turns[8], (f"{T}#6", False))
        self.assertEqual(turns[9], (f"{T}#6", False))
        self.assertEqual(turns[10], (f"{T}#10", True))
        self.assertEqual(turns[11], (f"{T}#10", False))

    def test_agent_rows_are_notices_with_their_kind(self):
        items = {i["seq"]: i for i in server.record_items(RECORD, T)}
        self.assertEqual(items[5]["role"], "notice")
        self.assertEqual(items[5]["of"], "restart")
        self.assertEqual(items[10]["of"], "room")
        self.assertEqual(items[0]["role"], "user")
        self.assertNotIn("wake", items[0])

    def test_pages_by_seq_and_counts_every_row(self):
        page = server.history_page(RECORD, 4, None)
        self.assertEqual([i["seq"] for i in page["items"]], [8, 9, 10, 11])
        self.assertEqual(page["before"], 8)
        self.assertEqual(page["total"], len(RECORD))
        older = server.history_page(RECORD, 4, 8)
        self.assertEqual([i["seq"] for i in older["items"]], [4, 5, 6])
        self.assertTrue(older["items"][1]["wake"])

    def test_seeded_items_page_as_before(self):
        rows = [{"seq": n, "role": "assistant", "text": str(n), "ts": 0, "turn_id": "t#0"} for n in range(3)]
        page = server.history_page(rows, 2, None)
        self.assertEqual([i["seq"] for i in page["items"]], [1, 2])
        self.assertEqual(page["before"], 1)


if __name__ == "__main__":
    unittest.main()
