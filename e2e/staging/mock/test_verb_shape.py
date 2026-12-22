"""The mock's verb answers keep head-api's shape, per the parity fixtures beside this file.

The fixtures are head-api's real answers (`crates/bridge/tests/head_api.rs`); the mock replays
them, and this test keeps the two from drifting and pins the rules the fixtures state: the list
leads with the head-side verbs, a run answers with the daemon's own text, and a verb a chat may
not run is refused with a code.
"""

import json
import pathlib
import sys
import unittest

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

FIXTURES = HERE / "fixtures" / "head_api"


def load_fixture(name):
    """A fixture's `(status, body)`, exactly as the file spells it."""
    status, _, body = (FIXTURES / name).read_text().partition("\n")
    return int(status.split()[1]), json.loads(body)


class VerbFixtures(unittest.TestCase):
    def test_the_mock_reads_the_same_fixtures(self):
        self.assertEqual(load_fixture("verbs-list.json"), (server.HEAD_VERBS_STATUS, server.HEAD_VERBS))

    def test_the_list_leads_with_the_head_side_verbs(self):
        words = [entry["verb"] for entry in server.HEAD_VERBS["verbs"]]
        self.assertEqual(words[:4], ["compact", "rename", "archive", "close"])

    def test_every_verb_has_the_three_fields(self):
        for entry in server.HEAD_VERBS["verbs"]:
            self.assertEqual(sorted(entry), ["about", "args", "verb"])
            self.assertTrue(all(isinstance(value, str) for value in entry.values()))

    def test_the_operators_own_commands_are_not_offered(self):
        words = {entry["verb"] for entry in server.HEAD_VERBS["verbs"]}
        self.assertNotIn("login", words)
        # A word the daemon knows is refused below, so it must not be in both sets.
        self.assertFalse(words & server.HEAD_DENIED_VERBS)


class VerbRun(unittest.TestCase):
    def test_compact_answers_with_the_fixture_bytes(self):
        status, body = load_fixture("verb-run-compact.json")
        self.assertEqual(server.head_verb_run("e2e-session@staging", "/compact"), (status, body))

    def test_bare_effort_answers_with_the_fixture_bytes(self):
        status, body = load_fixture("verb-run-effort.json")
        self.assertEqual(server.head_verb_run("e2e-session@staging", "/effort"), (status, body))

    def test_effort_with_a_level_keeps_the_shape_and_says_the_level(self):
        status, payload = server.head_verb_run("e2e-session@staging", "/effort low")
        self.assertEqual(status, 200)
        self.assertEqual(sorted(payload), sorted(load_fixture("verb-run-effort.json")[1]))
        self.assertEqual(payload["verb"], "effort")
        self.assertTrue(payload["ok"])
        self.assertIn("low", payload["text"])

    def test_a_verb_a_chat_may_not_run_is_refused_with_head_api_sentence(self):
        status, expected = load_fixture("verb-refused.json")
        self.assertEqual(
            server.head_verb_run("e2e-session@staging", "/login chat"), (status, expected)
        )

    def test_a_word_nobody_knows_is_unknown(self):
        status, payload = server.head_verb_run("e2e-session@staging", "/frobnicate")
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "unknown_verb")

    def test_every_run_is_recorded_so_a_spec_can_tell_it_from_a_prompt(self):
        before = len(server.HEAD_VERBS_RUN)
        server.head_verb_run("verbs@staging", "/archive")
        self.assertEqual(len(server.HEAD_VERBS_RUN), before + 1)
        self.assertEqual(server.HEAD_VERBS_RUN[-1]["model"], "verbs@staging")
        self.assertEqual(server.HEAD_VERBS_RUN[-1]["line"], "/archive")


class VerbPaths(unittest.TestCase):
    def test_the_two_paths_are_the_session_ones(self):
        paths = (
            "/head/v1/sessions/e2e-session@staging/verbs",
            "/head/v1/sessions/e2e-session@staging/verb",
        )
        for path in paths:
            match = server.HEAD_VERB_PATH.match(path)
            self.assertIsNotNone(match, path)
            self.assertEqual(match.group(1), "e2e-session@staging")
        self.assertIsNone(server.HEAD_VERB_PATH.match("/head/v1/cards"))


if __name__ == "__main__":
    unittest.main()
