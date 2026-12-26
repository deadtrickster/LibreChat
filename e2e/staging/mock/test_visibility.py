"""What the mock answers for protocol 95: the `priority` row on the status route, and `/priority`.

`priority` is a setting word and `batch` the wire word for a session nobody is looking at, and under
`auto` there is nothing to claim: what the daemon does next is a reading of who is looking, which the
head cannot see, so `effective` is only named when a person named the word. A word the daemon does
not take is still a 200 — the line ran, the answer says no in its own text.
"""

import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

SESSION = "visibility@staging"


class PriorityRow(unittest.TestCase):
    def tearDown(self):
        server.SESSION_RUN.clear()
        server.HEAD_VERBS_RUN.clear()

    def test_an_untouched_session_is_auto_with_nothing_to_claim(self):
        self.assertEqual(server.session_run(SESSION)["priority"], "auto")
        self.assertEqual(server.head_status(SESSION)["priority"], {"set": "auto", "effective": None})

    def test_background_is_the_setting_and_batch_the_wire_word(self):
        self.assertEqual(
            server.head_priority_row("background"), {"set": "background", "effective": "batch"}
        )
        self.assertEqual(
            server.head_priority_row("interactive"),
            {"set": "interactive", "effective": "interactive"},
        )

    def test_a_word_that_is_not_one_of_the_three_reads_as_auto(self):
        self.assertEqual(server.head_priority_row("frontmost"), {"set": "auto", "effective": None})
        self.assertEqual(server.head_priority_row(None), {"set": "auto", "effective": None})


class PriorityVerb(unittest.TestCase):
    def tearDown(self):
        server.SESSION_RUN.clear()
        server.HEAD_VERBS_RUN.clear()

    def test_the_line_sets_the_word_and_the_status_reads_it_back(self):
        status, payload = server.head_verb_run(SESSION, "/priority background")
        self.assertEqual(status, 200)
        self.assertEqual(payload, {"verb": "priority", "ok": True, "text": "priority: background"})
        self.assertEqual(server.head_status(SESSION)["priority"], {"set": "background", "effective": "batch"})

    def test_auto_gives_the_session_back_to_the_daemon(self):
        server.head_verb_run(SESSION, "/priority interactive")
        status, payload = server.head_verb_run(SESSION, "/priority auto")
        self.assertEqual(status, 200)
        self.assertTrue(payload["ok"])
        self.assertEqual(server.head_status(SESSION)["priority"], {"set": "auto", "effective": None})

    def test_a_word_the_daemon_does_not_take_answers_200_saying_no(self):
        status, payload = server.head_verb_run(SESSION, "/priority frontmost")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])
        self.assertEqual(payload["verb"], "priority")
        # The session's word did not move, and the row still says so.
        self.assertEqual(server.head_status(SESSION)["priority"], {"set": "auto", "effective": None})

    def test_a_bare_priority_is_not_a_word(self):
        status, payload = server.head_verb_run(SESSION, "/priority")
        self.assertEqual(status, 200)
        self.assertFalse(payload["ok"])

    def test_the_line_is_recorded_so_a_spec_can_tell_a_pick_from_a_typed_prompt(self):
        server.head_verb_run(SESSION, "/priority background")
        self.assertEqual(
            server.HEAD_VERBS_RUN,
            [{"model": SESSION, "line": "/priority background", "verb": "priority", "status": 200}],
        )

    def test_the_golden_verbs_list_still_does_not_offer_it(self):
        # The mock accepts `/priority` without the fixture knowing: the golden predates protocol 95
        # and `test_verb_shape.py` compares its bytes. An unknown verb stays unknown, too.
        words = {entry["verb"] for entry in server.HEAD_VERBS["verbs"]}
        self.assertNotIn("priority", words)
        self.assertEqual(server.head_verb_run(SESSION, "/nosuchverb")[0], 400)


if __name__ == "__main__":
    unittest.main()
