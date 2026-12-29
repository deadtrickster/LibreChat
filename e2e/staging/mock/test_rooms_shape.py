"""The mock's room routes answer in head-api's own shapes, with the room's own refusals.

The goldens under `fixtures/head_api/` are head-api's real answers. The mock builds its list and its
reads from the state a spec seeds, so these tests hold them to the goldens: the same keys, the same
window semantics, the same sentence for a line over the cap, and the same silence about a cursor
that no read moves.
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
# A valid key the head does not mark owner: the rooms area is not its to read.
VIEWER = "Bearer e2e-viewer-key"
PROJECT_ROOM = "project/a156c9c34c8e"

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


def golden(name):
    """A head-api golden as (status, body): line 1 is `HTTP/1.1 <status>`, the rest is the body.
    The read golden's `<ts>` is the volatile clock reading, filled with one of its own."""
    status, _, body = (FIXTURES / name).read_text(encoding="utf-8").partition("\n")
    return int(status.split()[1]), json.loads(body.replace("<ts>", "1766412345"))


def seed(rooms=None, foreign=None, unreachable=False):
    status, body = call(
        "/_mock/head/rooms",
        method="POST",
        auth=None,
        body={"rooms": rooms or [], "foreign": foreign or [], "unreachable": unreachable},
    )
    assert status == 200, body
    return body


def room_lines(count, **over):
    """`count` lines said by an outside seat, the newest last, as a spec seeds them."""
    return [{"text": f"line {index}", **over} for index in range(1, count + 1)]


def reset():
    return call("/_mock/head/reset", method="POST", auth=None, body={})


class RoomsShape(unittest.TestCase):
    def setUp(self):
        reset()

    def tearDown(self):
        reset()

    def test_the_list_row_has_the_golden_keys(self):
        seed([{"room": "host", "members": 1, "lines": [{"text": "a seat says hello"}]}])
        _, expected = golden("rooms-list.json")
        status, body = call("/head/v1/rooms")
        self.assertEqual(status, 200)
        self.assertEqual(list(body), list(expected))
        self.assertEqual(list(body["rooms"][0]), list(expected["rooms"][0]))
        row = dict(body["rooms"][0])
        self.assertGreater(row.pop("last_ts"), 0)
        self.assertEqual(
            row,
            {
                "room": "host",
                "members": 1,
                "last_seq": 1,
                "unread": 1,
                "kind": "host",
                "project": "",
                "label": "",
            },
        )

    def test_dm_is_not_listed_and_is_read_by_its_name(self):
        seed([{"room": "dm", "members": 2, "lines": [{"text": "a word for you"}]}])
        _, listed = call("/head/v1/rooms")
        self.assertEqual([row["room"] for row in listed["rooms"]], [])
        status, body = call("/head/v1/rooms/dm/messages")
        self.assertEqual(status, 200)
        self.assertEqual(body["messages"][0]["text"], "a word for you")

    def test_a_read_has_the_golden_row_keys_oldest_first_with_last_seq(self):
        seed([{"room": "host", "members": 1, "lines": room_lines(3, unread=False)}])
        _, expected = golden("rooms-read.json")
        status, body = call("/head/v1/rooms/host/messages?last=50")
        self.assertEqual(status, 200)
        self.assertEqual(list(body), list(expected))
        self.assertEqual(list(body["messages"][0]), list(expected["messages"][0]))
        self.assertEqual([row["seq"] for row in body["messages"]], [1, 2, 3])
        self.assertEqual(body["last_seq"], 3)

    def test_since_reads_after_a_seq_and_last_is_the_newest_of_the_rest(self):
        seed([{"room": "host", "members": 1, "lines": room_lines(10, unread=False)}])
        _, tail = call("/head/v1/rooms/host/messages?since=7")
        self.assertEqual([row["seq"] for row in tail["messages"]], [8, 9, 10])
        _, window = call("/head/v1/rooms/host/messages?since=2&last=3")
        self.assertEqual([row["seq"] for row in window["messages"]], [8, 9, 10])
        # The window is the newest of what `since` left, and `last_seq` is the room's own newest.
        self.assertEqual(window["last_seq"], 10)
        _, whole = call("/head/v1/rooms/host/messages?last=4")
        self.assertEqual([row["seq"] for row in whole["messages"]], [7, 8, 9, 10])

    def test_before_reads_the_newest_page_under_a_seq(self):
        seed([{"room": "host", "members": 1, "lines": room_lines(10, unread=False)}])
        _, page = call("/head/v1/rooms/host/messages?before=7&last=3")
        self.assertEqual([row["seq"] for row in page["messages"]], [4, 5, 6])
        self.assertEqual(page["last_seq"], 10)
        _, top = call("/head/v1/rooms/host/messages?before=1&last=3")
        self.assertEqual(top["messages"], [])

    def test_an_older_head_answers_the_newest_lines_whatever_before_says(self):
        status, _ = call(
            "/_mock/head/rooms",
            method="POST",
            auth=None,
            body={"rooms": [{"room": "host", "lines": room_lines(10)}], "no_before": True},
        )
        self.assertEqual(status, 200)
        _, page = call("/head/v1/rooms/host/messages?before=7&last=3")
        self.assertEqual([row["seq"] for row in page["messages"]], [8, 9, 10])

    def test_a_thread_is_the_root_and_the_replies_under_it(self):
        seed(
            [
                {
                    "room": "host",
                    "members": 3,
                    "lines": [
                        {"text": "the gate is red"},
                        {"text": "say it again", "thread": 1},
                        {"text": "and once more", "thread": 1},
                        {"text": "something else"},
                    ],
                }
            ]
        )
        _, body = call("/head/v1/rooms/host/messages?thread=1")
        self.assertEqual([row["seq"] for row in body["messages"]], [1, 2, 3])
        self.assertEqual([row["thread"] for row in body["messages"]], [None, 1, 1])
        self.assertEqual(body["last_seq"], 4)

    def test_reading_moves_no_unread(self):
        seed([{"room": "host", "members": 1, "lines": room_lines(4)}])
        _, before = call("/head/v1/rooms")
        self.assertEqual(before["rooms"][0]["unread"], 4)
        for _ in range(3):
            status, _read = call("/head/v1/rooms/host/messages?last=50")
            self.assertEqual(status, 200)
        _, after = call("/head/v1/rooms")
        self.assertEqual(after["rooms"][0]["unread"], 4)

    def test_a_said_line_is_the_operator_s_and_answers_with_its_seq(self):
        seed([{"room": "host", "members": 1, "lines": [{"text": "first", "unread": False}]}])
        _, expected = golden("rooms-post-201.json")
        status, body = call(
            "/head/v1/rooms/host/messages", method="POST", body={"text": "second", "kind": "fyi"}
        )
        self.assertEqual(status, 201)
        self.assertEqual(list(body), list(expected))
        _, read = call("/head/v1/rooms/host/messages?last=50")
        newest = read["messages"][-1]
        self.assertEqual(newest["seq"], 2)
        self.assertEqual(newest["author"], "operator")
        self.assertEqual(newest["kind"], "operator")
        self.assertEqual(newest["text"], "second")
        self.assertEqual(newest["seq"], body["seq"])
        # The seat that said a line has read it: the unread count is the lines it has not.
        _, listed = call("/head/v1/rooms")
        self.assertEqual(listed["rooms"][0]["unread"], 0)

    def test_a_line_over_the_cap_is_the_room_s_own_refusal(self):
        seed([{"room": "host", "members": 1, "lines": []}])
        status, body = call(
            "/head/v1/rooms/host/messages", method="POST", body={"text": "x" * 4001}
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["error"]["code"], "chat_too_long")
        self.assertEqual(
            body["error"]["message"],
            "a message is at most 4000 bytes and this is 4001 - say it shorter, "
            "or file the long part as a row and send its id",
        )
        # Four thousand bytes is the last line the room takes, and a four-byte emoji counts as four.
        _, ok = call("/head/v1/rooms/host/messages", method="POST", body={"text": "x" * 4000})
        self.assertEqual(ok["seq"], 1)
        status, over = call("/head/v1/rooms/host/messages", method="POST", body={"text": "\U0001f642" * 1001})
        self.assertEqual(status, 400)
        self.assertIn("this is 4004", over["error"]["message"])

    def test_a_kind_that_is_not_one_of_theirs_is_refused_before_anything_is_said(self):
        seed([{"room": "host", "members": 1, "lines": [{"text": "only line", "unread": False}]}])
        status, body = call(
            "/head/v1/rooms/host/messages", method="POST", body={"text": "shout", "kind": "yell"}
        )
        self.assertEqual(status, 400)
        self.assertEqual(body["error"]["code"], "invalid_kind")
        _, read = call("/head/v1/rooms/host/messages?last=50")
        self.assertEqual([row["seq"] for row in read["messages"]], [1])

    def test_a_room_that_is_not_there_is_the_room_s_own_sentence_naming_it(self):
        seed([{"room": "host", "members": 1, "lines": []}])
        _, expected = golden("rooms-read-404.json")
        status, body = call("/head/v1/rooms/nowhere/messages")
        self.assertEqual(status, 404)
        self.assertEqual(body["error"]["code"], "unknown_chat_room")
        self.assertEqual(body["error"]["message"], expected["error"]["message"])

    def test_a_room_of_another_box_is_not_yours_to_read(self):
        seed([{"room": "host", "members": 1, "lines": []}], foreign=["project/deadbeef"])
        status, body = call("/head/v1/rooms/project/deadbeef/messages")
        self.assertEqual(status, 404)
        self.assertEqual(body["error"]["code"], "not_your_room")

    def test_no_coordinator_is_answered_and_never_an_empty_list(self):
        seed([{"room": "host", "members": 1, "lines": [{"text": "one"}]}], unreachable=True)
        for path in ("/head/v1/rooms", "/head/v1/rooms/host/messages"):
            status, body = call(path)
            self.assertEqual(status, 503, path)
            self.assertEqual(body["error"]["code"], "room_unreachable", path)
            self.assertIn("/run/letibot/room.sock", body["error"]["message"], path)
        status, body = call("/head/v1/rooms/host/messages", method="POST", body={"text": "hello"})
        self.assertEqual(status, 503)
        self.assertEqual(body["error"]["code"], "room_unreachable")

    def test_a_key_that_is_not_the_owner_s_reads_nothing(self):
        seed([{"room": "host", "members": 1, "lines": [{"text": "operator's mail"}]}])
        for method, body in (("GET", None), ("POST", {"text": "as the operator"})):
            status, refusal = call("/head/v1/rooms/host/messages", method=method, auth=VIEWER, body=body)
            self.assertEqual(status, 403, method)
            self.assertEqual(refusal["error"]["code"], "not_owner", method)
        status, refusal = call("/head/v1/rooms", auth=VIEWER)
        self.assertEqual(status, 403)
        self.assertEqual(refusal["error"]["code"], "not_owner")
        status, refusal = call("/head/v1/rooms/events", auth=VIEWER)
        self.assertEqual(status, 403)
        _, read = call("/head/v1/rooms/host/messages")
        self.assertEqual([row["seq"] for row in read["messages"]], [1])

    def test_a_to_is_a_dm_and_not_a_line_in_the_room_it_was_addressed_from(self):
        seed([{"room": "host", "members": 3, "lines": [{"text": "first", "unread": False}]}])
        status, body = call(
            "/head/v1/rooms/host/messages",
            method="POST",
            body={"text": "a word for you", "to": "writer@box2"},
        )
        self.assertEqual(status, 201)
        # The room answers a seq from its own counter and keeps its log to itself.
        self.assertEqual(body["seq"], 2)
        _, read = call("/head/v1/rooms/host/messages?last=50")
        self.assertEqual([row["seq"] for row in read["messages"]], [1])
        # The next line in the room takes the seq after the one the DM used.
        _, next_line = call("/head/v1/rooms/host/messages", method="POST", body={"text": "next"})
        self.assertEqual(next_line["seq"], 3)

    def test_a_dm_lands_in_the_dm_room_whichever_room_it_was_said_from(self):
        seed([{"room": "host", "members": 3, "lines": []}])
        call("/head/v1/rooms/dm/messages", method="POST", body={"text": "hi", "to": "letibot@box1"})
        call("/head/v1/rooms/host/messages", method="POST", body={"text": "yo", "to": "s-a@box1"})
        _, read = call("/head/v1/rooms/dm/messages?last=50")
        self.assertEqual(
            [(row["text"], row["to"], row["author"]) for row in read["messages"]],
            [("hi", "letibot@box1", "operator"), ("yo", "s-a@box1", "operator")],
        )

    def test_read_marks_count_others_lines_since_each_mark(self):
        seed(
            [
                {"room": "host", "members": 2, "lines": room_lines(5, unread=False)},
                {"room": PROJECT_ROOM, "label": "letibot", "lines": room_lines(2, unread=False)},
            ]
        )
        call("/head/v1/rooms/host/messages", method="POST", body={"text": "mine"})
        marks = urllib.parse.quote(f"host:3,{urllib.parse.quote(PROJECT_ROOM, safe='')}:2")
        _, listed = call(f"/head/v1/rooms?read={marks}")
        rows = {row["room"]: row for row in listed["rooms"]}
        # Lines 4 and 5 are another seat's; the operator's own line after them is not mail.
        self.assertEqual(rows["host"]["unread_since_read"], 2)
        self.assertEqual(rows[PROJECT_ROOM]["unread_since_read"], 0)
        self.assertEqual(rows[PROJECT_ROOM]["label"], "letibot")
        _, plain = call("/head/v1/rooms")
        self.assertNotIn("unread_since_read", plain["rooms"][0])

    def test_who_lists_the_seeded_seats_and_an_older_head_has_no_route(self):
        call(
            "/_mock/head/rooms",
            method="POST",
            auth=None,
            body={"rooms": [], "seats": [{"name": "letibot@box1", "kind": "external"}]},
        )
        status, body = call("/head/v1/rooms/who")
        self.assertEqual(status, 200)
        self.assertEqual(body["you"], "operator")
        self.assertEqual(body["seats"][0]["name"], "letibot@box1")
        self.assertEqual(body["seats"][0]["box"], "box1")
        call("/_mock/head/rooms", method="POST", auth=None, body={"rooms": [], "no_who": True})
        status, _ = call("/head/v1/rooms/who")
        self.assertEqual(status, 404)

    def test_a_room_id_holding_a_slash_is_read_percent_encoded(self):
        seed([{"room": PROJECT_ROOM, "members": 4, "lines": [{"text": "in the project room"}]}])
        status, body = call(
            f"/head/v1/rooms/{urllib.parse.quote(PROJECT_ROOM, safe='')}/messages?last=50"
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["messages"][0]["text"], "in the project room")

    def test_a_line_said_while_a_stream_is_open_reaches_it_as_one_row(self):
        seed([{"room": "host", "members": 2, "lines": [{"text": "before", "unread": False}]}])
        request = urllib.request.Request(BASE + "/head/v1/rooms/events")
        request.add_header("Authorization", OWNER)
        stream = urllib.request.urlopen(request)
        try:
            status, body = call(
                "/head/v1/rooms/host/messages",
                method="POST",
                body={"text": "said while you were watching", "thread": 1},
            )
            self.assertEqual(status, 201)
            header = stream.readline().decode().strip()
            data = stream.readline().decode().strip()
            self.assertEqual(header, "event: message")
            self.assertTrue(data.startswith("data: "))
            row = json.loads(data[len("data: ") :])
            # One row of the read shape: the same seven keys a read answers with, and no room key.
            _, expected = golden("rooms-read.json")
            self.assertEqual(list(row), list(expected["messages"][0]))
            self.assertEqual(row["seq"], body["seq"])
            self.assertEqual(row["text"], "said while you were watching")
            self.assertEqual(row["thread"], 1)
            self.assertEqual(row["kind"], "operator")
            self.assertEqual(stream.readline().decode(), "\n")
        finally:
            stream.close()

    def test_a_line_said_by_another_seat_is_not_the_operator_s(self):
        seed([{"room": "host", "members": 2, "lines": []}])
        status, body = call(
            "/_mock/head/rooms/say",
            method="POST",
            auth=None,
            body={"room": "host", "text": "from the writer", "author": "writer@box2"},
        )
        self.assertEqual(status, 201)
        _, read = call("/head/v1/rooms/host/messages?last=50")
        self.assertEqual(read["messages"][0]["author"], "writer@box2")
        self.assertEqual(read["messages"][0]["kind"], "session")
        # A line the seat never said is unread mail, whatever a read did after it.
        _, listed = call("/head/v1/rooms")
        self.assertEqual(listed["rooms"][0]["unread"], 1)

    def test_a_picture_is_stored_named_by_a_line_and_read_back_by_id(self):
        seed([{"room": "host", "members": 2, "lines": []}])
        picture = server.png(8, 6)
        request = urllib.request.Request(BASE + "/head/v1/rooms/blobs", method="POST", data=picture)
        request.add_header("Authorization", OWNER)
        request.add_header("Content-Type", "application/octet-stream")
        request.add_header("X-Filename", "shot%20one.png")
        with urllib.request.urlopen(request) as response:
            self.assertEqual(response.status, 201)
            row = json.loads(response.read())
        self.assertEqual(row["mime"], "image/png")
        self.assertEqual(row["name"], "shot one.png")
        self.assertEqual((row["w"], row["h"]), (8, 6))
        status, _ = call("/head/v1/rooms/host/messages", method="POST", body={"text": "look", "attachments": [row["id"]]})
        self.assertEqual(status, 201)
        _, read = call("/head/v1/rooms/host/messages?last=1")
        line = read["messages"][0]
        self.assertEqual(line["attachments"], [row])
        self.assertEqual(line["text"], f"look\n![picture](blob:{row['id']})")
        request = urllib.request.Request(BASE + f"/head/v1/rooms/blobs/{row['id']}")
        request.add_header("Authorization", OWNER)
        with urllib.request.urlopen(request) as response:
            self.assertEqual(response.read(), picture)
            self.assertEqual(response.headers["Content-Type"], "image/png")
        status, body = call("/head/v1/rooms/host/messages", method="POST", body={"text": "x", "attachments": ["0" * 64]})
        self.assertEqual((status, body["error"]["code"]), (404, "unknown_blob"))

    def test_text_named_txt_is_stored_as_text_and_binary_under_that_name_is_refused(self):
        seed([{"room": "host", "members": 2, "lines": []}])

        def upload(data, name):
            request = urllib.request.Request(BASE + "/head/v1/rooms/blobs", method="POST", data=data)
            request.add_header("Authorization", OWNER)
            request.add_header("Content-Type", "application/octet-stream")
            request.add_header("X-Filename", name)
            try:
                with urllib.request.urlopen(request) as response:
                    return response.status, json.loads(response.read())
            except urllib.error.HTTPError as error:
                return error.code, json.loads(error.read())

        status, row = upload("URL: https://example.org/\n\n\u00e9t\u00e9\n".encode(), "page.txt")
        self.assertEqual((status, row["mime"], row["name"]), (201, "text/plain", "page.txt"))
        for data, name in ((b"words", "page.md"), (b"bad \xff utf-8", "page.txt"), (b"nul\0", "page.txt")):
            status, body = upload(data, name)
            self.assertEqual((status, body["error"]["code"]), (415, "bad_mime"), name)

    def test_a_seeded_line_carries_real_pictures(self):
        seed([{"room": "host", "lines": [{"text": "two", "pictures": [{"w": 40, "h": 30}, {"w": 30, "h": 40}]}]}])
        _, read = call("/head/v1/rooms/host/messages?last=1")
        pictures = read["messages"][0]["attachments"]
        self.assertEqual([(p["w"], p["h"]) for p in pictures], [(40, 30), (30, 40)])
        self.assertIn(f"blob:{pictures[1]['id']}", read["messages"][0]["text"])


if __name__ == "__main__":
    unittest.main()


class MarksAndAttention(unittest.TestCase):
    """The read marks the head keeps and the "waiting on me" list, in head-api's shapes."""

    def setUp(self):
        reset()
        seed(rooms=[{"room": "host", "lines": room_lines(5)}])
        call("/_mock/head/attention", method="POST", auth=None, body={"items": []})

    def test_a_kept_mark_counts_unread_and_never_moves_back(self):
        status, body = call("/head/v1/rooms/read", method="POST", body={"marks": {"host": 3}})
        self.assertEqual(status, 200, body)
        self.assertEqual(body, {"marks": {"host": 3}})
        call("/head/v1/rooms/read", method="POST", body={"marks": {"host": 1}})
        self.assertEqual(call("/head/v1/rooms/read")[1], {"marks": {"host": 3}})
        _, listed = call("/head/v1/rooms")
        row = listed["rooms"][0]
        self.assertEqual((row["unread_since_read"], row["read_seq"]), (2, 3))
        self.assertEqual(call("/head/v1/rooms/read", auth=VIEWER)[0], 403)

    def test_a_blocker_is_listed_until_the_operator_answers_in_its_thread(self):
        blocker = {"kind": "blocker", "id": "blocker:host:2", "seq": 2, "since_ms": 5,
                   "title": "a is blocked", "body": "which port?", "answer": "room", "room": "host"}
        call("/_mock/head/attention", method="POST", auth=None, body={"items": [blocker]})
        _, listed = call("/head/v1/attention")
        self.assertEqual([i["id"] for i in listed["items"]], ["blocker:host:2"])
        status, _ = call("/head/v1/rooms/host/messages", method="POST", body={"text": "8531", "thread": 2})
        self.assertEqual(status, 201)
        self.assertEqual(call("/head/v1/attention")[1]["items"], [])
        self.assertEqual(call("/head/v1/attention", auth=VIEWER)[0], 403)
