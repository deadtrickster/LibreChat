"""The mock's cards, answers, interrupt and completions against head-api's goldens.

The expectations are main's `~/parity-fixtures/main` files, spelled here with neutral names: a
card says whose it is, an own permission card lists its always-allow rung and never says it hides
it, a pattern rides that rung only, an interrupt answers 202, 200 or head-api's own 404, a
follow-on streams one empty delta, and a turn ends on the card it raised.
"""

import json
import pathlib
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import server  # noqa: E402

OWNER = "Bearer e2e-token"
MODEL = "artifacts@staging"
RUNG = {"index": 2, "label": "Always allow `out.txt` (written to ~/.config/letibot/permission.json)"}
OWN_PERMISSION = {
    "req_id": "adj-1",
    "kind": "permission",
    "title": "The session needs permission",
    "body": "`write` wants write access to `out.txt`",
    "choices": [{"index": 1, "label": "Allow this one"}, {**RUNG, "kind": "allow_always", "rule": "out.txt"}, {"index": 3, "label": "Deny"}],
    "free_reply": False,
}
BOARD_QUESTION = {
    "req_id": "seat-ask:1",
    "kind": "question",
    "title": "Board question from sam@box1",
    "body": "Ship the card dock: pin board questions too?",
    "choices": ["pin them", "stream them"],
    "owner": "board",
    "seat": "sam@box1",
    "board_row": "Ship the card dock",
}
OWN_QUESTION = {"req_id": "q-1", "title": "The session asks a question", "choices": ["postgres", "sqlite"]}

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


def call(path, method="GET", body=None, auth=OWNER):
    """One request to the mock: bearer in, JSON out, as the fork's routes make it."""
    request = urllib.request.Request(BASE + path, method=method)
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


def events(payload):
    """The SSE events of one streaming completion: every `data:` line but `[DONE]`, parsed."""
    request = urllib.request.Request(BASE + "/head/v1/chat/completions", method="POST", data=json.dumps(payload).encode())
    request.add_header("Authorization", OWNER)
    request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request) as response:
        lines = response.read().decode().split("\n")
    return [json.loads(line[6:]) for line in lines if line.startswith("data: ") and line != "data: [DONE]"]


def cards():
    return call(f"/head/v1/cards?model={MODEL}")[1]["cards"]


def answer(req_id, **rest):
    return call("/head/v1/cards/answer", "POST", {"model": MODEL, "req_id": req_id, **rest})


class CardsAsHeadApiListsThem(unittest.TestCase):
    def setUp(self):
        call("/_mock/head/reset", "POST")
        call("/_mock/head/cards", "POST", {MODEL: [BOARD_QUESTION, OWN_PERMISSION, OWN_QUESTION]})

    def test_a_board_card_says_whose_it_is_and_hides_the_rung(self):
        board = cards()[0]
        self.assertEqual(board["owner"], "board")
        self.assertTrue(board["allow_always_hidden"])
        self.assertEqual((board["seat"], board["board_row"]), ("sam@box1", "Ship the card dock"))
        self.assertEqual(board["choices"][0], {"index": 1, "label": "pin them"})

    def test_an_own_permission_card_offers_the_rung_and_never_says_it_hides_it(self):
        own = cards()[1]
        self.assertNotIn("allow_always_hidden", own)
        self.assertEqual(own["choices"][1], {**RUNG, "kind": "allow_always", "rule": "out.txt"})
        self.assertNotIn("allow_always_hidden", cards()[2])


class AnswersAsHeadApiTakesThem(unittest.TestCase):
    def setUp(self):
        call("/_mock/head/reset", "POST")
        call("/_mock/head/cards", "POST", {MODEL: [OWN_PERMISSION, {**OWN_QUESTION, "follow": True}]})

    def test_a_choice_out_of_range_is_refused_and_the_card_stays(self):
        self.assertEqual(answer("adj-1", choice=9), (400, {"error": "choice out of range"}))
        self.assertEqual([card["req_id"] for card in cards()], ["adj-1", "q-1"])

    def test_a_pattern_rides_the_rung_only(self):
        self.assertEqual(answer("adj-1", choice=1, pattern="*.txt"), (400, {"error": "pattern_not_allowed"}))
        self.assertEqual(answer("adj-1", choice=2, pattern=" *.txt ")[0], 200)
        recorded = call("/_mock/head/state")[1]["answers"][-1]
        self.assertEqual((recorded["choice"], recorded["pattern"]), (2, " *.txt "))

    def test_the_answer_says_whether_the_turn_went_on(self):
        self.assertEqual(answer("adj-1", choice=1), (200, {"answered": True, "follow": False}))
        self.assertEqual(answer("q-1", choice=1), (200, {"answered": True, "follow": True}))

    def test_an_answered_card_is_stale_to_a_second_answer(self):
        answer("q-1", choice=1)
        self.assertEqual(answer("q-1", choice=1), (409, {"error": "stale"}))


class InterruptAsHeadApiAnswersIt(unittest.TestCase):
    def setUp(self):
        call("/_mock/head/reset", "POST")

    def test_an_idle_session_answers_200(self):
        self.assertEqual(call(f"/head/v1/sessions/{MODEL}/interrupt", "POST", {}), (200, {"interrupting": False}))

    def test_an_unknown_session_answers_head_apis_own_404(self):
        status, body = call("/head/v1/sessions/nobody@nowhere/interrupt", "POST", {})
        self.assertEqual(status, 404)
        self.assertEqual(body["error"]["type"], "invalid_request_error")
        self.assertEqual(
            body["error"]["message"],
            "no exposed session `nobody@nowhere`; `GET /v1/models` lists the sessions with `/remote-control on`",
        )

    def test_a_running_turn_answers_202_with_its_id_and_ends_on_stopped(self):
        streamed = []

        def stream():
            streamed.extend(events({"model": MODEL, "stream": True, "messages": [{"role": "user", "content": "e2e-slow"}]}))

        thread = threading.Thread(target=stream, daemon=True)
        thread.start()
        for _ in range(100):
            if MODEL in call("/_mock/head/state")[1]["running"]:
                break
            time.sleep(0.02)
        status, body = call(f"/head/v1/sessions/{MODEL}/interrupt", "POST", {})
        self.assertEqual(status, 202)
        self.assertTrue(body["interrupting"])
        self.assertTrue(body["turn_id"])
        thread.join(timeout=10)
        contents = [event["choices"][0]["delta"].get("content") for event in streamed]
        self.assertEqual(contents[-2], "\n\n_Stopped._")
        self.assertEqual(streamed[-1]["choices"][0]["finish_reason"], "stop")


class CompletionsAsHeadApiStreamsThem(unittest.TestCase):
    def setUp(self):
        call("/_mock/head/reset", "POST")

    def test_a_follow_on_an_idle_session_is_one_empty_delta_then_stop(self):
        streamed = events({"model": MODEL, "stream": True, "letibot": {"follow": True}})
        self.assertEqual([event["choices"][0]["delta"] for event in streamed], [{"content": ""}, {}])
        self.assertEqual([event["choices"][0]["finish_reason"] for event in streamed], [None, "stop"])

    def test_a_follow_that_is_not_streamed_is_refused(self):
        self.assertEqual(
            call("/head/v1/chat/completions", "POST", {"model": MODEL, "letibot": {"follow": True}}),
            (400, {"error": "follow_needs_stream"}),
        )

    def test_the_follow_after_an_answer_that_freed_a_turn_streams_its_rest_once(self):
        call("/_mock/head/cards", "POST", {MODEL: [{**OWN_QUESTION, "follow": True}]})
        self.assertEqual(answer("q-1", choice=1)[1], {"answered": True, "follow": True})
        follow = {"model": MODEL, "stream": True, "letibot": {"follow": True}}
        self.assertEqual(events(follow)[0]["choices"][0]["delta"], {"content": "after-the-card"})
        self.assertEqual(events(follow)[0]["choices"][0]["delta"], {"content": ""})

    def test_the_turn_ends_on_the_card_it_raised(self):
        streamed = events({"model": MODEL, "stream": True, "messages": [{"role": "user", "content": "e2e-card"}]})
        contents = [event["choices"][0]["delta"].get("content") for event in streamed if event["choices"][0]["delta"].get("content")]
        card = contents[-1]
        self.assertTrue(card.startswith("```letibot-card\n"), card[:40])
        self.assertTrue(card.rstrip().endswith("<!-- letibot:fallback:end -->"), card[-40:])
        self.assertEqual([event["choices"][0]["finish_reason"] for event in streamed[-2:]], [None, "stop"])
        listed = cards()
        self.assertEqual([entry["req_id"] for entry in listed], ["req-e2e-1"])
        self.assertNotIn("allow_always_hidden", listed[0])


if __name__ == "__main__":
    unittest.main()
