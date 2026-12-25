"""The mock's seats routes and long-turn completions answer in head-api's own shapes.

The goldens under `fixtures/head_api/` are head-api's real answers. The mock builds its roster,
boards, DM threads and turn_continues completions from the state a spec seeds, so these tests hold
them to the goldens: the same keys, the same refusal codes, the same stream events, and the same
follow-on a long turn names.
"""

import json
import pathlib
import sys
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import ThreadingHTTPServer

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

FIXTURES = HERE / "fixtures" / "head_api"
OWNER = "Bearer e2e-token"
VIEWER = "Bearer e2e-viewer-key"
CC_SEAT = server.SEAT_CC
SESSION_SEAT = server.SEAT_SESSION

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


def golden(name, values=None):
    """A head-api golden as (status, body), its `<placeholders>` filled the way head-api sent them."""
    status, _, body = (FIXTURES / name).read_text(encoding="utf-8").partition("\n")
    for placeholder, value in (values or {}).items():
        body = body.replace(placeholder, str(value))
    return int(status.split()[1]), json.loads(body)


def seed(**payload):
    status, body = call("/_mock/head/seats", method="POST", auth=None, body=payload)
    assert status == 200, body
    return body


def reset():
    return call("/_mock/head/reset", method="POST", auth=None, body={})


def sse_frames(path, body):
    """The `data:` payloads one streaming completion sends, `[DONE]` last."""
    request = urllib.request.Request(BASE + path, method="POST")
    request.add_header("Authorization", OWNER)
    request.add_header("Content-Type", "application/json")
    data = json.dumps(body).encode()
    frames = []
    with urllib.request.urlopen(request, data) as response:
        for raw in response.read().decode().splitlines():
            if raw.startswith("data: "):
                frames.append(raw[6:])
    return frames


class SeatsShape(unittest.TestCase):
    def setUp(self):
        reset()

    def tearDown(self):
        reset()

    def test_the_seat_row_has_the_golden_keys(self):
        _, expected = golden(
            "seats-list.json",
            {
                "<session>": "s-head-seats",
                "<last_activity_ms>": 1766412345000,
                "<updated_ms>": 1766412345000,
            },
        )
        status, body = call("/head/v1/seats")
        self.assertEqual(status, 200)
        self.assertEqual(list(body), list(expected))
        self.assertEqual(len(body["seats"]), 2)
        for row, wanted in zip(body["seats"], expected["seats"]):
            self.assertEqual(set(row), set(wanted), row)
        cc = next(s for s in body["seats"] if s["kind"] == "cc-seat")
        self.assertEqual(cc["open_rows"][0]["content"], "review the routes")
        self.assertEqual(cc["open_rows"][0]["by"], "operator")
        sess = next(s for s in body["seats"] if s["kind"] == "session")
        self.assertEqual(sess["open_rows"][0]["status"], "in_progress")

    def test_a_seat_on_another_box_has_no_board_rather_than_an_empty_one(self):
        seed(
            seats=[
                {"id": CC_SEAT, "name": "cc@box2", "kind": "cc-seat", "box": "box2"},
                {"id": "lab9/s-remote", "name": "remote@lab9", "kind": "session", "box": "lab9"},
            ],
            boards={CC_SEAT: [server.seat_todo("local row")]},
        )
        _, body = call("/head/v1/seats")
        remote = next(s for s in body["seats"] if s["id"] == "lab9/s-remote")
        self.assertIsNone(remote["open_rows"])
        status, refusal = call(f"/head/v1/seats/{urllib.parse.quote('lab9/s-remote', safe='')}/todos")
        self.assertEqual(status, 404)
        self.assertEqual(refusal["error"]["code"], "no_board")

    def test_the_board_has_the_golden_keys_and_finished_rows_need_all(self):
        _, expected = golden("seats-todos.json", {"<updated_ms>": 1766412345000})
        seed(
            seats=[{"id": CC_SEAT, "name": "cc@box2", "kind": "cc-seat", "box": "box2"}],
            boards={
                CC_SEAT: [
                    server.seat_todo("review the routes", "in_progress", "model"),
                    server.seat_todo("write the doc", "completed", "operator"),
                ]
            },
        )
        status, body = call(f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/todos")
        self.assertEqual(status, 200)
        self.assertEqual(list(body), list(expected))
        self.assertEqual(list(body["rows"][0]), list(expected["rows"][0]))
        self.assertEqual([row["content"] for row in body["rows"]], ["review the routes"])
        _, all_rows = call(f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/todos?all=1")
        self.assertEqual(len(all_rows["rows"]), 2)

    def answer(self, body, seat=CC_SEAT):
        return call(
            f"/head/v1/seats/{urllib.parse.quote(seat, safe='')}/todos/answer",
            method="POST",
            body=body,
        )

    def move(self, body, seat=CC_SEAT):
        return call(
            f"/head/v1/seats/{urllib.parse.quote(seat, safe='')}/todos", method="PATCH", body=body
        )

    def seed_question(self):
        seed(
            seats=[{"id": CC_SEAT, "name": "cc@box2", "kind": "cc-seat", "box": "box2"}],
            boards={
                CC_SEAT: [
                    server.seat_todo(
                        "deploy",
                        "pending",
                        "model",
                        [{"kind": "operator", "question": "which database?", "options": ["postgres", "sqlite"]}],
                    ),
                    server.seat_todo("write the doc", "pending", "operator"),
                ]
            },
        )

    def test_an_answer_settles_the_question_with_head_apis_keys_and_words(self):
        self.seed_question()
        status, body = self.answer({"content": "deploy", "question": "which database?", "choice": 2})
        self.assertEqual(status, 200)
        self.assertEqual(
            list(body), ["seat", "content", "question", "answered", "already", "reply"]
        )
        self.assertEqual(body["reply"], 'the operator chose "sqlite"')
        self.assertFalse(body["already"])
        _, board = call(f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/todos")
        self.assertEqual(
            board["rows"][0]["needs"],
            [{"kind": "answered", "question": "which database?", "reply": body["reply"], "ask": None}],
        )
        again, repeat = self.answer({"content": "deploy", "question": "which database?", "text": "x"})
        self.assertEqual((again, repeat["already"], repeat["reply"]), (200, True, body["reply"]))

    def test_an_answer_is_refused_by_head_apis_codes(self):
        self.seed_question()
        cases = [
            ({"content": "deploy", "question": "which database?"}, 400, "invalid_request"),
            ({"content": "deploy", "question": "which database?", "choice": 1, "text": "x"}, 400, "invalid_request"),
            ({"content": "deploy", "question": "which database?", "choice": 3}, 400, "invalid_answer"),
            ({"content": "ship", "question": "which database?", "text": "x"}, 404, "no_row"),
            ({"content": "deploy", "question": "which cloud?", "text": "x"}, 409, "no_question"),
        ]
        for body, status, code in cases:
            got, refusal = self.answer(body)
            self.assertEqual((got, refusal["error"]["code"]), (status, code), body)
        got, refusal = self.answer({"content": "deploy", "question": "q", "text": "x"}, seat="box9/nobody")
        self.assertEqual((got, refusal["error"]["code"]), (404, "no_seat"))
        self.assertEqual(server.HEAD_SEAT_ANSWERS, [])

    def test_a_move_takes_only_the_operators_row_and_answers_202(self):
        self.seed_question()
        status, body = self.move({"content": "write the doc", "status": "completed"})
        self.assertEqual(status, 202)
        self.assertEqual(
            body,
            {
                "accepted": True,
                "changed": True,
                "seat": CC_SEAT,
                "content": "write the doc",
                "status": "completed",
                "by": "operator",
            },
        )
        _, again = self.move({"content": "write the doc", "status": "completed"})
        self.assertFalse(again["changed"])
        refused, why = self.move({"content": "deploy", "status": "completed"})
        self.assertEqual((refused, why["error"]["code"]), (403, "not_yours"))
        bad, why = self.move({"content": "write the doc", "status": "done"})
        self.assertEqual((bad, why["error"]["code"]), (400, "bad_status"))
        missing, why = self.move({"content": "nothing", "status": "pending"})
        self.assertEqual((missing, why["error"]["code"]), (404, "no_row"))

    def test_a_model_row_on_a_claude_code_seat_is_set_aside_and_put_back(self):
        self.seed_question()
        status, body = self.move({"content": "deploy", "status": "postponed"})
        self.assertEqual((status, body["changed"]), (202, True))
        status, _ = self.move({"content": "deploy", "status": "pending"})
        self.assertEqual(status, 202)
        refused, why = self.move({"content": "deploy", "status": "pending"})
        self.assertEqual((refused, why["error"]["code"]), (403, "not_yours"))

    def test_a_dm_thread_is_the_operators_own_in_both_directions(self):
        seed(
            seats=[{"id": CC_SEAT, "name": "cc@box2", "kind": "cc-seat", "box": "box2"}],
            boards={CC_SEAT: []},
        )
        status, posted = call(
            f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/messages",
            method="POST",
            body={"text": "the gate is green"},
        )
        self.assertEqual(status, 201)
        self.assertEqual(posted, {"seq": 1})
        said = call(
            "/_mock/head/seat-message",
            method="POST",
            auth=None,
            body={"seat": CC_SEAT, "text": "the board is clear"},
        )
        self.assertEqual(said[0], 201)
        status, body = call(
            f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/messages?since=0"
        )
        self.assertEqual(status, 200)
        _, expected = golden("seats-messages.json", {"<ts>": 1766412345})
        self.assertEqual(list(body), list(expected))
        self.assertEqual([row["text"] for row in body["messages"]], ["the gate is green", "the board is clear"])
        self.assertEqual(body["messages"][0]["author"], "operator")
        self.assertEqual(body["messages"][0]["to"], "cc@box2")
        self.assertEqual(body["messages"][1]["to"], "operator")
        self.assertEqual(body["last_seq"], 2)

    def test_a_seat_nobody_knows_is_no_seat(self):
        for path in ("/head/v1/seats/nowhere/todos", "/head/v1/seats/nowhere/messages"):
            status, body = call(path)
            self.assertEqual(status, 404, path)
            self.assertEqual(body["error"]["code"], "no_seat", path)
        status, body = call(
            "/head/v1/seats/nowhere/messages", method="POST", body={"text": "hi"}
        )
        self.assertEqual(status, 404)
        self.assertEqual(body["error"]["code"], "no_seat")

    def test_a_key_that_is_not_the_owner_s_reads_nothing(self):
        for method, path, body in (
            ("GET", "/head/v1/seats", None),
            ("GET", f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/todos", None),
            ("GET", f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/messages", None),
            ("POST", f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/messages", {"text": "hi"}),
            ("GET", "/head/v1/seats/events", None),
        ):
            status, refusal = call(path, method=method, auth=VIEWER, body=body)
            self.assertEqual(status, 403, f"{method} {path}")
            self.assertEqual(refusal["error"]["code"], "not_owner", f"{method} {path}")

    def test_no_coordinator_is_room_unreachable(self):
        seed(unreachable=True)
        for path in ("/head/v1/seats", "/head/v1/seats/events"):
            status, body = call(path)
            self.assertEqual(status, 503, path)
            self.assertEqual(body["error"]["code"], "room_unreachable", path)

    def test_the_stream_carries_a_dm_and_a_board_change(self):
        seed(
            seats=[{"id": CC_SEAT, "name": "cc@box2", "kind": "cc-seat", "box": "box2"}],
            boards={CC_SEAT: [server.seat_todo("first row")]},
        )
        request = urllib.request.Request(BASE + "/head/v1/seats/events")
        request.add_header("Authorization", OWNER)
        stream = urllib.request.urlopen(request)
        try:
            call(
                f"/head/v1/seats/{urllib.parse.quote(CC_SEAT, safe='')}/messages",
                method="POST",
                body={"text": "a line from the chat"},
            )
            header = stream.readline().decode().strip()
            data = stream.readline().decode().strip()
            self.assertEqual(header, "event: message")
            row = json.loads(data[len("data: ") :])
            self.assertEqual(row["room"], "dm")
            self.assertEqual(row["text"], "a line from the chat")
            self.assertEqual(stream.readline().decode(), "\n")

            call(
                "/_mock/head/seat-board",
                method="POST",
                auth=None,
                body={
                    "seat": CC_SEAT,
                    "rows": [
                        server.seat_todo("first row", "completed"),
                        server.seat_todo("second row", "in_progress"),
                    ],
                },
            )
            header = stream.readline().decode().strip()
            data = stream.readline().decode().strip()
            self.assertEqual(header, "event: board")
            board = json.loads(data[len("data: ") :])
            self.assertEqual(board["seat"], CC_SEAT)
            self.assertEqual([r["content"] for r in board["rows"]], ["second row"])
        finally:
            stream.close()


class LongTurn(unittest.TestCase):
    """R734: a turn past the deadline ends on the notice and a follow picks the rest up."""

    def setUp(self):
        reset()

    def tearDown(self):
        reset()

    def test_a_turn_continues_ends_on_the_notice_and_a_follow_picks_it_up(self):
        frames = sse_frames(
            "/head/v1/chat/completions",
            {
                "model": "e2e-session@staging",
                "stream": True,
                "messages": [{"role": "user", "content": "start e2e-turn-continues"}],
            },
        )
        content = "".join(
            json.loads(frame)["choices"][0]["delta"].get("content", "")
            for frame in frames
            if frame != "[DONE]"
        )
        self.assertIn("before-the-deadline", content)
        notice = json.loads(content.split("```letibot-notice\n", 1)[1].split("\n```", 1)[0])
        self.assertEqual(notice["code"], "turn_continues")
        self.assertEqual(notice["level"], "info")
        self.assertEqual(notice["follow"]["method"], "POST")
        self.assertEqual(notice["follow"]["path"], "/v1/chat/completions")
        self.assertEqual(notice["follow"]["body"], {"stream": True, "letibot": {"follow": True}})
        self.assertEqual(frames[-1], "[DONE]")
        last = json.loads(frames[-2])
        self.assertEqual(last["choices"][0]["finish_reason"], "stop")

        follow = sse_frames(
            "/head/v1/chat/completions",
            {
                "model": "e2e-session@staging",
                "stream": True,
                "letibot": {"follow": True},
            },
        )
        rest = "".join(
            json.loads(frame)["choices"][0]["delta"].get("content", "")
            for frame in follow
            if frame != "[DONE]"
        )
        self.assertEqual(rest, "after-the-deadline")

    def test_a_turn_that_continues_twice_needs_two_follows(self):
        frames = sse_frames(
            "/head/v1/chat/completions",
            {
                "model": "e2e-session@staging",
                "stream": True,
                "messages": [{"role": "user", "content": "start e2e-turn-continues-twice"}],
            },
        )
        first = "".join(
            json.loads(f)["choices"][0]["delta"].get("content", "") for f in frames if f != "[DONE]"
        )
        self.assertIn("part-one", first)
        self.assertIn("turn_continues", first)

        follow = {
            "model": "e2e-session@staging",
            "stream": True,
            "letibot": {"follow": True},
        }
        second = "".join(
            json.loads(f)["choices"][0]["delta"].get("content", "")
            for f in sse_frames("/head/v1/chat/completions", follow)
            if f != "[DONE]"
        )
        self.assertIn("part-two", second)
        self.assertIn("turn_continues", second)

        third = "".join(
            json.loads(f)["choices"][0]["delta"].get("content", "")
            for f in sse_frames("/head/v1/chat/completions", follow)
            if f != "[DONE]"
        )
        self.assertEqual(third, "part-three")


if __name__ == "__main__":
    unittest.main()
