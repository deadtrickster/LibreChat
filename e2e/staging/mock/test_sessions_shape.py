"""The mock's session routes answer in head-api's own shapes, read from its own goldens.

The fixtures are head-api's real answers with the volatile parts as placeholders. The mock replays
the host list and the not-owner refusal verbatim, and builds every row through `head_session()`, so
a row the panel reads has the keys, the order and the value types head-api sends.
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
# A valid key the head does not mark owner: the panel's refusal state is seeded with it.
VIEWER = "Bearer e2e-viewer-key"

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
    """One request to the mock, as the fork's routes make it: bearer in, JSON out."""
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
    """A golden as (status, body text): line 1 is `HTTP/1.1 <status>`, the rest is the body."""
    status, _, body = (FIXTURES / name).read_text().partition("\n")
    return int(status.strip().split()[1]), body.strip()


def shape(value):
    """A value's type shape, so a nested dict or list is compared field by field."""
    if isinstance(value, dict):
        return {key: shape(inner) for key, inner in sorted(value.items())}
    if isinstance(value, list):
        return [shape(inner) for inner in value]
    return type(value).__name__


def fixture_rows():
    """`sessions-list.json` with every placeholder filled the way the mock fills it."""
    _, body = fixture("sessions-list.json")
    body = body.replace("<session>", "s-head-live")
    body = body.replace("<model_id>", "e2e-session@staging")
    body = body.replace("<workspace>", server.HEAD_WORKSPACE)
    body = body.replace("<last_activity_ms>", "0")
    rows = json.loads(body)["sessions"]
    for index, row in enumerate(rows):
        # The golden lists one activity stamp for both rows; a real answer is ordered by it.
        row["last_activity_ms"] = 1734567890000 - index * 60000
    return rows


def fixture_json(name):
    """A golden with no placeholders left in it, as the mock sends it."""
    status, body = fixture(name)
    return status, json.loads(body)


def seed(rows):
    status, _ = call("/_mock/head/sessions", "POST", auth=None, body={"sessions": rows})
    assert status == 200, status


def seeded_row(row):
    """A fixture row handed to the control route the way a spec hands it."""
    return {
        "id": row["id"],
        "title": row["title"],
        "model_id": row["model_id"],
        "llm": row["llm"],
        "workspace": row["workspace"],
        "host": row["host"],
        "state": row["state"],
        "live": row["live"],
        "remote_control": row["remote_control"],
        "last_activity_ms": row["last_activity_ms"],
        "open_cards": row["open_cards"],
        "held": row["held"],
    }


class SessionRoutes(unittest.TestCase):
    def setUp(self):
        call("/_mock/head/reset", "POST", auth=None)

    def test_a_seeded_row_has_head_apis_own_key_set(self):
        for expected in fixture_rows():
            actual = server.head_session(
                expected["id"],
                expected["model_id"],
                title=expected["title"],
                llm=expected["llm"],
                workspace=expected["workspace"],
                host=expected["host"],
                state=expected["state"],
                live=expected["live"],
                remote_control=expected["remote_control"],
                last_activity_ms=expected["last_activity_ms"],
                open_cards=expected["open_cards"],
                held=expected["held"],
            )
            self.assertEqual(list(actual), list(expected), "the row's keys or their order differ")
            self.assertEqual(shape(actual), shape(expected))

    def test_the_list_answers_the_seeded_rows_newest_activity_first(self):
        seed([seeded_row(row) for row in fixture_rows()])
        status, payload = call("/head/v1/sessions")
        self.assertEqual(status, 200)
        self.assertEqual(list(payload), ["sessions"])
        rows = payload["sessions"]
        self.assertEqual([row["id"] for row in rows], [row["id"] for row in fixture_rows()])
        self.assertEqual([row["state"] for row in rows], ["stopped", "idle"])
        for served, expected in zip(rows, fixture_rows()):
            self.assertEqual(served, expected)

    def test_archived_rows_come_only_when_they_are_asked_for(self):
        rows = [seeded_row(row) for row in fixture_rows()]
        rows[1]["archived"] = True
        seed(rows)
        _, listed = call("/head/v1/sessions")
        self.assertEqual([row["id"] for row in listed["sessions"]], [rows[0]["id"]])
        _, with_archived = call("/head/v1/sessions?archived=1")
        self.assertEqual(len(with_archived["sessions"]), 2)

    def test_a_key_that_is_not_owner_meets_the_fixtures_refusal(self):
        seed([seeded_row(row) for row in fixture_rows()])
        expected_status, expected_body = fixture_json("sessions-403-not-owner.json")
        for path in ("/head/v1/sessions", "/head/v1/hosts", "/head/v1/folders"):
            status, body = call(path, auth=VIEWER)
            self.assertEqual((status, body), (expected_status, expected_body), path)
        stopped = next(row for row in fixture_rows() if row["state"] == "stopped")
        status, body = call(
            f"/head/v1/sessions/{stopped['id']}/wake", "POST", auth=VIEWER, body={}
        )
        self.assertEqual((status, body), (expected_status, expected_body))
        # A refused wake wakes nothing.
        _, listed = call("/head/v1/sessions")
        self.assertFalse(next(row for row in listed["sessions"] if row["id"] == stopped["id"])["live"])

    def test_a_woken_session_is_live_and_its_model_is_offered(self):
        rows = [seeded_row(row) for row in fixture_rows()]
        stored = "switcher-stopped@staging"
        rows[0]["model_id"] = stored
        seed(rows)
        _, models_before = call("/head/v1/models")
        self.assertNotIn(stored, [m["id"] for m in models_before["data"]])

        status, payload = call(f"/head/v1/sessions/{rows[0]['id']}/wake", "POST", body={})
        self.assertEqual(status, 200)
        self.assertEqual(list(payload), list(rows[0]))
        self.assertTrue(payload["live"])
        self.assertEqual(payload["state"], "idle")
        self.assertEqual(payload["model_id"], stored)

        _, models_after = call("/head/v1/models")
        self.assertIn(stored, [m["id"] for m in models_after["data"]])
        _, listed = call("/head/v1/sessions")
        woken = next(row for row in listed["sessions"] if row["id"] == rows[0]["id"])
        self.assertTrue(woken["live"])

    def test_a_wake_that_names_a_model_wakes_it_on_that_one(self):
        rows = [seeded_row(row) for row in fixture_rows()]
        seed(rows)
        status, payload = call(
            f"/head/v1/sessions/{rows[0]['id']}/wake", "POST", body={"model": "glm/glm-5.3-flash"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["model_id"], "glm/glm-5.3-flash")
        _, models = call("/head/v1/models")
        self.assertIn("glm/glm-5.3-flash", [m["id"] for m in models["data"]])

    def test_a_session_held_elsewhere_or_not_stored_is_refused_by_code(self):
        rows = [seeded_row(row) for row in fixture_rows()]
        rows[0]["held"] = True
        seed(rows)
        status, body = call(f"/head/v1/sessions/{rows[0]['id']}/wake", "POST", body={})
        self.assertEqual(status, 409)
        self.assertEqual(body["error"]["code"], "held_elsewhere")
        status, body = call("/head/v1/sessions/s-never-seen/wake", "POST", body={})
        self.assertEqual(status, 404)
        self.assertEqual(body["error"]["code"], "not_in_store")

    def test_a_held_row_names_its_holder_and_its_wake_is_refused(self):
        rows = [seeded_row(row) for row in fixture_rows()]
        rows[0]["held"] = True
        rows[1]["held"] = {"box": "box3", "head": None, "pid": 77}
        seed(rows)
        _, listed = call("/head/v1/sessions")
        held = {row["id"]: row["held"] for row in listed["sessions"]}
        first = held[rows[0]["id"]]
        self.assertEqual(list(first), ["box", "head", "pid", "since_ms"])
        self.assertEqual((first["box"], first["head"]), ("box1", server.HEAD_WORKSPACE))
        self.assertIsInstance(first["since_ms"], int)
        second = held[rows[1]["id"]]
        self.assertEqual((second["box"], second["head"], second["pid"]), ("box3", None, 77))
        status, _ = call(f"/head/v1/sessions/{rows[0]['id']}/wake", "POST", body={})
        self.assertEqual(status, 409)

    def test_a_reset_puts_the_store_and_the_model_list_back(self):
        rows = [seeded_row(row) for row in fixture_rows()]
        rows[0]["model_id"] = "switcher-stopped@staging"
        seed(rows)
        call(f"/head/v1/sessions/{rows[0]['id']}/wake", "POST", body={})
        call("/_mock/head/reset", "POST", auth=None)
        _, listed = call("/head/v1/sessions")
        self.assertEqual(listed["sessions"], [])
        _, models = call("/head/v1/models")
        self.assertNotIn("switcher-stopped@staging", [m["id"] for m in models["data"]])

    def test_hosts_come_from_their_own_golden(self):
        _, expected = fixture_json("hosts.json")
        status, payload = call("/head/v1/hosts")
        self.assertEqual((status, payload["hosts"]), (200, expected["hosts"]))
        seed([dict(seeded_row(fixture_rows()[0]), host="box3")])
        _, with_extra = call("/head/v1/hosts")
        self.assertEqual(with_extra["hosts"], expected["hosts"] + ["box3"])

    def test_folders_are_the_workspace_roots_newest_first(self):
        rows = [seeded_row(row) for row in fixture_rows()]
        rows[1]["workspace"] = "/home/alex/other"
        seed(rows)
        status, payload = call("/head/v1/folders")
        self.assertEqual((status, list(payload)), (200, ["folders"]))
        self.assertEqual(payload["folders"], [rows[0]["workspace"], rows[1]["workspace"]])


if __name__ == "__main__":
    unittest.main()
