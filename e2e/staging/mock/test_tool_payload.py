"""The mock's tool payload route answers in head-api's own shapes, read from its own goldens.

The goldens are head-api's real answers for a call it cannot read: a spilled file that is gone
(`full: false` with what the row kept) and a call id the session does not hold (`no_call`). The
route is owner-only like the other session routes, and a model no exposed session answers to is
`no_session` under its own code, not the `/v1/models` wording.
"""

import json
import pathlib
import sys
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

FIXTURES = HERE / "fixtures" / "head_api"
OWNER = "Bearer e2e-token"
VIEWER = "Bearer e2e-viewer-key"
MODEL = "e2e-session@staging"

SERVER = None
BASE = None


def setUpModule():
    global SERVER, BASE
    SERVER = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    threading.Thread(target=SERVER.serve_forever, daemon=True).start()
    BASE = f"http://127.0.0.1:{SERVER.server_address[1]}"


def tearDownModule():
    SERVER.shutdown()
    SERVER.server_close()


def call(path, method="GET", auth=OWNER, body=None):
    """One request to the mock, as the fork's route makes it: bearer in, JSON out."""
    request = urllib.request.Request(BASE + path, method=method)
    if auth is not None:
        request.add_header("Authorization", auth)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        request.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(request, data) as response:
            return response.status, json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read() or b"{}")


def fixture(name):
    """A golden's (status, body) as the file spells it."""
    status, _, body = (FIXTURES / name).read_text().partition("\n")
    return int(status.split()[1]), json.loads(body)


def tool_path(model=MODEL, call_id="call_read_1"):
    return f"/head/v1/sessions/{model}/tool/{call_id}"


class ToolFence(unittest.TestCase):
    def test_the_default_fence_is_version_2_with_the_preview_keys(self):
        tool = server.HEAD_TOOL
        self.assertEqual(tool["version"], 2)
        self.assertEqual(tool["args"], {"path": "notes.txt"})
        self.assertEqual(tool["args_bytes"], len('{"path":"notes.txt"}'))
        self.assertEqual(tool["output_bytes"], len(tool["output"]))
        self.assertFalse(tool["args_truncated"])
        self.assertFalse(tool["output_truncated"])
        # The keys a version 1 fence always had keep their meaning beside the new ones.
        for key in ("id", "name", "target", "outcome", "summary", "output"):
            self.assertIn(key, tool)

    def test_reset_puts_the_fence_and_the_seeded_whole_call_back(self):
        call("/_mock/head/tool", "POST", body={"id": "call_other", "name": "bash"})
        call("/_mock/head/tool-full", "POST", body={"id": "call_other", "name": "bash"})
        self.assertEqual(server.HEAD_TOOL["id"], "call_other")
        self.assertIsNotNone(server.HEAD_TOOL_FULL)
        call("/_mock/head/reset", "POST", body={})
        self.assertEqual(server.HEAD_TOOL, server.HEAD_TOOL_DEFAULT)
        self.assertIsNone(server.HEAD_TOOL_FULL)


class ToolPayload(unittest.TestCase):
    def test_the_whole_call_carries_the_route_keys_and_no_spill_when_nothing_spilled(self):
        row = server.tool_payload(server.HEAD_TOOL)
        self.assertEqual(
            sorted(row),
            [
                "args",
                "args_bytes",
                "args_truncated",
                "full",
                "id",
                "name",
                "outcome",
                "output",
                "output_bytes",
                "target",
                "version",
            ],
        )
        self.assertEqual(row["version"], 1)
        self.assertEqual(row["args"], {"path": "notes.txt"})
        self.assertTrue(row["full"])

    def test_a_fence_whose_output_was_cut_is_no_whole_call_and_keeps_its_spill(self):
        row = server.tool_payload(
            {**server.HEAD_TOOL, "output_truncated": True, "spill": "407e653df54b025f"}
        )
        self.assertFalse(row["full"])
        self.assertEqual(row["spill"], "407e653df54b025f")

    def test_a_cut_call_keeps_its_arguments_as_text(self):
        row = server.tool_payload(
            {**server.HEAD_TOOL, "args": '{"command":"cargo test', "args_truncated": True}
        )
        self.assertEqual(row["args"], '{"command":"cargo test')
        self.assertTrue(row["args_truncated"])


class ToolRoute(unittest.TestCase):
    def setUp(self):
        call("/_mock/head/reset", "POST", body={})

    def test_the_fences_own_call_answers_with_the_whole_one(self):
        status, body = call(tool_path())
        self.assertEqual(status, 200)
        self.assertEqual(body, server.tool_payload(server.HEAD_TOOL))

    def test_a_call_nobody_holds_is_no_call_with_head_apis_sentence(self):
        status, body = call(tool_path(call_id="call_nobody_knows"))
        self.assertEqual(status, 404)
        self.assertEqual(body["error"]["code"], "no_call")
        self.assertIn("call_nobody_knows", body["error"]["message"])

    def test_the_missing_spill_golden_is_replayed_byte_for_byte(self):
        status, expected = fixture("tool-missing-spill-200.json")
        got_status, got = call(tool_path(call_id="call_read_spilled"))
        self.assertEqual((got_status, got), (status, expected))
        self.assertFalse(got["full"])
        self.assertEqual(got["spill"], "407e653df54b025f")

    def test_the_no_call_golden_is_replayed_byte_for_byte(self):
        status, expected = fixture("tool-404-no-call.json")
        got_status, got = call(tool_path(call_id="call_read_elses"))
        self.assertEqual((got_status, got), (status, expected))

    def test_a_seeded_whole_call_answers_for_its_own_id_only(self):
        whole = {
            "version": 1,
            "id": "call_cut_args",
            "name": "bash",
            "target": "",
            "outcome": "ok",
            "args": {"command": "cargo test -p x", "note": "the whole call"},
            "args_bytes": 2043,
            "args_truncated": False,
            "output": "412 passed\n",
            "output_bytes": 11,
            "full": True,
        }
        call("/_mock/head/tool-full", "POST", body=whole)
        self.assertEqual(call(tool_path(call_id="call_cut_args")), (200, whole))
        self.assertEqual(call(tool_path(call_id="call_read_1"))[0], 200)
        self.assertEqual(call(tool_path(call_id="call_other"))[0], 404)

    def test_a_model_no_exposed_session_answers_to_is_no_session(self):
        status, body = call(tool_path(model="gone@staging"))
        self.assertEqual(status, 404)
        self.assertEqual(body["error"]["code"], "no_session")
        self.assertIn("gone@staging", body["error"]["message"])

    def test_a_key_that_is_not_an_owner_line_is_refused_as_the_other_session_routes_are(self):
        status, expected = fixture("sessions-403-not-owner.json")
        got_status, got = call(tool_path(), auth=VIEWER)
        self.assertEqual((got_status, got), (status, expected))

    def test_no_token_is_401_before_anything_else(self):
        status, body = call(tool_path(model="gone@staging"), auth=None)
        self.assertEqual(status, 401)
        self.assertEqual(body["error"]["message"], "no token")


if __name__ == "__main__":
    unittest.main()
