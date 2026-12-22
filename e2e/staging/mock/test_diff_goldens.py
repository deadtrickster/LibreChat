"""The mock's file-change completions against head-api's goldens.

The expectations are main's `~/parity-fixtures/main` files, kept here as they are: a tool fence
that changed a file carries `edits` (a path, counts, hunks of context/add/del lines numbered on
each side), the turn ends with one `letibot-files` fence that lists what the cards showed, and
for a prompt naming the change the mock replays the whole stream event for event.
"""

import json
import pathlib
import re
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

OWNER = "Bearer e2e-token"
MODEL = "e2e-session@staging"
# The file-change goldens; the media goldens have their own suite.
GOLDENS = {marker: name for marker, name in server.COMPLETION_GOLDENS.items() if marker.startswith("e2e-diff-")}
FENCE = re.compile(r"```letibot-(tool|files)\n(.*?)\n```", re.S)
FALLBACK = "<!-- letibot:fallback:start -->"

SERVER = None
BASE = None


def setUpModule():
    global SERVER, BASE
    SERVER = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=SERVER.serve_forever, daemon=True).start()
    BASE = f"http://127.0.0.1:{SERVER.server_address[1]}"
    call("/_mock/head/reset", "POST")


def tearDownModule():
    SERVER.shutdown()
    SERVER.server_close()


def call(path, method="GET", body=None, stream=False):
    """One request to the mock as the fork's custom endpoint makes it: bearer in, JSON or SSE out."""
    request = urllib.request.Request(BASE + path, method=method)
    request.add_header("Authorization", OWNER)
    request.add_header("Content-Type", "application/json")
    data = None if body is None else json.dumps(body).encode()
    try:
        with urllib.request.urlopen(request, data) as response:
            raw = response.read().decode()
            return response.status, (raw if stream else json.loads(raw or "{}"))
    except urllib.error.HTTPError as error:
        return error.code, error.read().decode()


def prompt(marker, **rest):
    return {
        "model": MODEL,
        "stream": True,
        "messages": [{"role": "user", "content": f"please {marker} now"}],
        **rest,
    }


def events(sse):
    """The SSE events of one streaming completion: every `data:` line but `[DONE]`, parsed."""
    return [json.loads(line[6:]) for line in sse.split("\n") if line.startswith("data: ") and line != "data: [DONE]"]


def golden_events(name):
    """The golden's events with its placeholders filled here, apart from the mock's own filling."""
    body = (
        server.golden_body(name)
        .replace("chatcmpl-<id>", "chatcmpl-test")
        .replace("<created>", "1")
        .replace("<model>", MODEL)
    )
    return events(body)


def fences(text):
    """The golden's fences in order: (tag, JSON)."""
    return [(tag, json.loads(raw)) for tag, raw in FENCE.findall(text)]


class TheGoldens(unittest.TestCase):
    def test_a_turn_that_changed_a_file_is_a_tool_fence_with_edits_then_the_files_fence(self):
        self.assertEqual(sorted(GOLDENS.values()), ["completion-edit-diff.sse", "completion-write-new-file.sse"])
        for name in GOLDENS.values():
            with self.subTest(golden=name):
                text = server.golden_content(name)
                blocks = fences(text)
                self.assertEqual([tag for tag, _ in blocks][-1], "files")
                # A turn may read before it edits: only a tool fence that carries `edits` draws a card.
                tools = [payload for tag, payload in blocks if tag == "tool"]
                changed = [tool for tool in tools if "edits" in tool]
                self.assertGreaterEqual(len(tools), 1)
                self.assertGreaterEqual(len(changed), 1)
                # Every fence is followed by its readable fallback, for a client that parses no JSON.
                self.assertEqual(text.count(FALLBACK), len(blocks))
                files = next(payload for tag, payload in blocks if tag == "files")
                # Version 2 adds the call's arguments and the sizes of what was cut; the edits are the same.
                edits = []
                for tool in changed:
                    self.assertIn(tool["version"], (1, 2))
                    self.assertGreaterEqual(len(tool["edits"]), 1)
                    for edit in tool["edits"]:
                        self.check_edit(edit)
                    edits.extend(tool["edits"])
                self.check_summary(files, edits)

    def check_edit(self, edit):
        """One file's change as head-api sends it: counts off the lines, each side numbered where it has one."""
        self.assertTrue(edit["path"])
        self.assertIsInstance(edit["created"], bool)
        self.assertIsInstance(edit["truncated"], bool)
        self.assertGreaterEqual(len(edit["hunks"]), 1)
        added = removed = 0
        for hunk in edit["hunks"]:
            self.assertGreaterEqual(len(hunk["lines"]), 1)
            for line in hunk["lines"]:
                self.assertIn(line["op"], ("context", "add", "del"))
                self.assertEqual(line["old"] is None, line["op"] == "add")
                self.assertEqual(line["new"] is None, line["op"] == "del")
                self.assertIsInstance(line["text"], str)
                for side in ("old", "new"):
                    if line[side] is not None:
                        self.assertGreaterEqual(line[side], 1)
                added += line["op"] == "add"
                removed += line["op"] == "del"
        # Truncated hunks carry less than the whole change; whole ones carry exactly the counts.
        if not edit["truncated"]:
            self.assertEqual((edit["added"], edit["removed"]), (added, removed))
        self.assertGreaterEqual(edit["added"], added)
        self.assertGreaterEqual(edit["removed"], removed)
        if edit["created"]:
            # A new file reads -0,0 +1,N on its one hunk, the way `diff -u /dev/null f` prints it.
            first = edit["hunks"][0]
            self.assertEqual((first["old_start"], first["old_lines"]), (0, 0))
            self.assertEqual(first["new_start"], 1)
            self.assertEqual({line["op"] for line in first["lines"]}, {"add"})
        if edit.get("note"):
            # A note says the call did not apply: the two sides are a proposal.
            self.assertIsInstance(edit["note"], str)

    def check_summary(self, files, edits):
        """The turn's summary: each file once, in first-change order, with the cards' counts."""
        self.assertEqual(files["version"], 1)
        self.assertEqual([row["path"] for row in files["files"]], [edit["path"] for edit in edits])
        for row, edit in zip(files["files"], edits):
            self.assertEqual(
                {key: row[key] for key in ("added", "removed", "created")},
                {key: edit[key] for key in ("added", "removed", "created")},
            )

    def test_each_golden_is_a_whole_sse_body_that_ends_on_done(self):
        for name in GOLDENS.values():
            with self.subTest(golden=name):
                body = server.golden_body(name).rstrip()
                self.assertTrue(body.endswith("data: [DONE]"))
                self.assertEqual(body.count("data: [DONE]"), 1)
                parsed = golden_events(name)
                self.assertEqual(parsed[-1]["choices"][0]["finish_reason"], "stop")
                self.assertEqual(parsed[-1]["choices"][0]["delta"], {})
                self.assertTrue(all(event["choices"][0]["finish_reason"] is None for event in parsed[:-1]))


class TheReplay(unittest.TestCase):
    def setUp(self):
        call("/_mock/head/reset", "POST")

    def test_a_prompt_naming_the_change_is_answered_with_the_golden_event_for_event(self):
        for marker, name in GOLDENS.items():
            with self.subTest(marker=marker):
                status, body = call(
                    "/head/v1/chat/completions", "POST", prompt(marker, stream=True), stream=True
                )
                self.assertEqual(status, 200)
                self.assertTrue(body.endswith("data: [DONE]\n\n"), body[-40:])
                mine = events(body)
                theirs = golden_events(name)
                # What the client reads is the deltas and their finish, in the golden's order.
                self.assertEqual(
                    [event["choices"] for event in mine], [event["choices"] for event in theirs]
                )
                self.assertEqual([event["object"] for event in mine], [event["object"] for event in theirs])
                # The placeholders the golden leaves are filled with this request's own values.
                self.assertEqual({event["model"] for event in mine}, {MODEL})
                self.assertEqual({event["created"] for event in mine}, {int(server.GOLDEN_VALUES["<created>"])})
                self.assertEqual(len({event["id"] for event in mine}), 1)
                self.assertNotIn("<", "".join(event["id"] for event in mine))
                self.assertEqual(server.golden_content(name, MODEL), "".join(
                    event["choices"][0]["delta"].get("content", "") for event in mine
                ))

    def test_the_same_prompt_unstreamed_is_one_message_with_the_goldens_text(self):
        for marker, name in GOLDENS.items():
            with self.subTest(marker=marker):
                status, body = call(
                    "/head/v1/chat/completions", "POST", prompt(marker, stream=False)
                )
                self.assertEqual(status, 200)
                self.assertEqual(body["choices"][0]["message"]["content"], server.golden_content(name, MODEL))
                self.assertEqual(body["choices"][0]["finish_reason"], "stop")

    def test_any_other_prompt_is_not_answered_from_a_golden(self):
        status, body = call(
            "/head/v1/chat/completions", "POST", prompt("e2e-letibot"), stream=True
        )
        self.assertEqual(status, 200)
        text = "".join(event["choices"][0]["delta"].get("content", "") for event in events(body))
        self.assertNotIn("letibot-files", text)
        self.assertNotIn('"edits"', text)
        self.assertEqual(server.completion_golden("e2e-diff"), None)


if __name__ == "__main__":
    unittest.main()
