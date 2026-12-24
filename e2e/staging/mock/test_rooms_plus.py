"""The mock's pins, reactions, search, filing and seat capability answer in head-api's shapes.

These are the additive keys and routes the gap review asked for: a line's refs, reactions and pin,
the pins list, a reaction toggle, a room search, a row filed on a seat's board from a room line with
the thread reply that links back, and a seat's derived state on `who` and `seats`.
"""

import json
import unittest
import urllib.parse
import urllib.request

import test_rooms_shape
from test_rooms_shape import OWNER, call, reset, seed, setUpModule, tearDownModule  # noqa: F401

SEAT = "box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab"


def room_path(room, tail):
    return f"/head/v1/rooms/{urllib.parse.quote(room, safe='')}/{tail}"


def open_stream():
    request = urllib.request.Request(test_rooms_shape.BASE + "/head/v1/rooms/events")
    request.add_header("Authorization", OWNER)
    return urllib.request.urlopen(request, timeout=5)


def next_event(stream):
    """One event off the stream as (name, data)."""
    header = stream.readline().decode().strip()
    data = stream.readline().decode().strip()
    assert stream.readline().decode() == "\n"
    assert header.startswith("event: ") and data.startswith("data: "), (header, data)
    return header[len("event: ") :], json.loads(data[len("data: ") :])


class RoomsPlus(unittest.TestCase):
    def setUp(self):
        reset()

    def tearDown(self):
        reset()

    def test_a_seeded_line_carries_refs_reactions_and_pin_and_a_plain_one_none(self):
        seed(
            [
                {
                    "room": "host",
                    "lines": [
                        {
                            "text": "decided",
                            "refs": [{"kind": "todo", "id": "box2/cc-1#row"}, {"kind": "say", "id": "fyi"}],
                            "reactions": {"\u2705": ["operator", "writer@box2"]},
                            "pinned": {"by": "operator", "ms": 5},
                        },
                        {"text": "plain"},
                    ],
                }
            ]
        )
        status, body = call("/head/v1/rooms/host/messages")
        self.assertEqual(status, 200)
        first, second = body["messages"]
        self.assertEqual(first["refs"], [{"kind": "todo", "id": "box2/cc-1#row"}])
        self.assertEqual(
            first["reactions"],
            [{"emoji": "\u2705", "count": 2, "by": ["operator", "writer@box2"], "mine": True}],
        )
        self.assertEqual(first["pinned"], {"by": "operator", "ms": 5})
        # A plain line has the read keys and empty refs, as head-api sends them, and no marks.
        self.assertEqual(
            sorted(second),
            ["author", "kind", "refs", "room", "say", "seq", "text", "thread", "to", "ts"],
        )
        self.assertEqual(second["refs"], [])

    def test_pin_lists_newest_first_and_unpin_takes_it_off(self):
        seed([{"room": "project/abc", "lines": [{"text": "one"}, {"text": "two"}]}])
        for seq in (1, 2):
            status, body = call(room_path("project/abc", "pins"), method="POST", body={"seq": seq})
            self.assertEqual((status, body["pinned"]), (200, True))
        status, body = call(room_path("project/abc", "pins"))
        self.assertEqual(status, 200)
        self.assertEqual([p["seq"] for p in body["pins"]], [2, 1])
        self.assertEqual(
            sorted(body["pins"][0]), ["author", "by", "ms", "say", "seq", "text", "ts"]
        )
        call(room_path("project/abc", "pins"), method="POST", body={"seq": 2, "on": False})
        _, body = call(room_path("project/abc", "pins"))
        self.assertEqual([p["seq"] for p in body["pins"]], [1])
        status, body = call(room_path("project/abc", "pins"), method="POST", body={"seq": 99})
        self.assertEqual((status, body["error"]["code"]), (404, "no_message"))

    def test_a_reaction_toggles_the_operators_own_and_refuses_what_is_no_emoji(self):
        seed([{"room": "host", "lines": [{"text": "green"}]}])
        status, body = call(
            room_path("host", "reactions"), method="POST", body={"seq": 1, "emoji": "\U0001F44D"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(body["reactions"][0]["mine"], True)
        _, body = call(
            room_path("host", "reactions"),
            method="POST",
            body={"seq": 1, "emoji": "\U0001F44D", "on": False},
        )
        self.assertEqual(body["reactions"], [])
        status, body = call(
            room_path("host", "reactions"), method="POST", body={"seq": 1, "emoji": "a b"}
        )
        self.assertEqual((status, body["error"]["code"]), (400, "bad_emoji"))

    def test_search_is_newest_first_and_an_empty_one_is_refused(self):
        seed([{"room": "host", "lines": [{"text": "gate red"}, {"text": "other"}, {"text": "Gate green"}]}])
        status, body = call(room_path("host", "search") + "?q=gate")
        self.assertEqual(status, 200)
        self.assertEqual([m["text"] for m in body["messages"]], ["Gate green", "gate red"])
        status, body = call(room_path("host", "search") + "?q=")
        self.assertEqual((status, body["error"]["code"]), (400, "invalid_query"))

    def test_a_row_filed_from_a_line_links_both_ways(self):
        seed([{"room": "host", "lines": [{"text": "the gate is red"}]}])
        status, body = call(
            f"/head/v1/seats/{urllib.parse.quote(SEAT, safe='')}/todos",
            method="POST",
            body={"content": "rerun the gate", "room": "host", "seq": 1},
        )
        self.assertEqual(status, 201)
        self.assertEqual(body["content"], "rerun the gate (from host#1)")
        self.assertEqual(body["seat"], SEAT)
        _, read = call("/head/v1/rooms/host/messages")
        reply = read["messages"][-1]
        self.assertEqual(reply["seq"], body["line_seq"])
        self.assertEqual(reply["thread"], 1)
        self.assertEqual(reply["refs"], [{"kind": "todo", "id": f"{SEAT}#rerun the gate (from host#1)"}])
        _, board = call(f"/head/v1/seats/{urllib.parse.quote(SEAT, safe='')}/todos")
        self.assertIn("rerun the gate (from host#1)", [r["content"] for r in board["rows"]])
        status, body = call(
            f"/head/v1/seats/{urllib.parse.quote(SEAT, safe='')}/todos",
            method="POST",
            body={"content": "rerun the gate", "room": "host", "seq": 1},
        )
        self.assertEqual((status, body["error"]["code"]), (409, "already_there"))

    def test_capability_rides_who_and_seats_as_seeded(self):
        status, body = call(
            "/_mock/head/rooms",
            method="POST",
            auth=None,
            body={
                "rooms": [],
                "seats": [
                    {"name": "a@box1", "state": "rate_limited", "can_act": False, "until_ms_in": 60000},
                    {"name": "cc@box1", "kind": "external", "state": None, "can_act": None},
                ],
            },
        )
        self.assertEqual(status, 200)
        _, who = call("/head/v1/rooms/who")
        self.assertEqual(who["seats"][0]["state"], "rate_limited")
        self.assertGreater(who["seats"][0]["until_ms"], 0)
        self.assertNotIn("until_ms_in", who["seats"][0])
        self.assertIsNone(who["seats"][1]["state"])
        call(
            "/_mock/head/seats",
            method="POST",
            auth=None,
            body={"seats": [{"id": "box1/s-1", "name": "s@box1", "state": "provider_error", "can_act": False, "error": "529"}]},
        )
        _, seats = call("/head/v1/seats")
        self.assertEqual(seats["seats"][0]["error"], "529")

    def test_a_mark_made_elsewhere_reaches_every_stream_with_the_pinned_words(self):
        seed([{"room": "host", "lines": [{"text": "first"}, {"text": "decided", "author": "cc@box2"}]}])
        streams = [open_stream(), open_stream()]
        try:
            status, body = call(
                "/_mock/head/rooms/mark",
                method="POST",
                auth=None,
                body={"room": "host", "seq": 2, "pin": True, "by": "tui@box1"},
            )
            self.assertEqual(status, 200)
            for stream in streams:
                name, data = next_event(stream)
                self.assertEqual(name, "mark")
                self.assertEqual(
                    sorted(data), ["event", "pinned", "reactions", "room", "seq"]
                )
                self.assertEqual((data["event"], data["room"], data["seq"]), ("mark", "host", 2))
                self.assertEqual(sorted(data["pinned"]), ["author", "by", "ms", "text", "ts"])
                self.assertEqual(data["pinned"]["by"], "tui@box1")
                self.assertEqual(data["pinned"]["author"], "cc@box2")
                self.assertEqual(data["pinned"]["text"], "decided")
                self.assertEqual(data["reactions"], [])
            self.assertEqual(body["pinned"]["text"], "decided")
            _, pins = call(room_path("host", "pins"))
            self.assertEqual([(p["seq"], p["by"]) for p in pins["pins"]], [(2, "tui@box1")])

            call(
                "/_mock/head/rooms/mark",
                method="POST",
                auth=None,
                body={"room": "host", "seq": 2, "by": "tui@box1", "react": {"emoji": "+1"}},
            )
            _, data = next_event(streams[0])
            self.assertEqual(
                data["reactions"], [{"emoji": "+1", "count": 1, "by": ["tui@box1"], "mine": False}]
            )
            self.assertEqual(data["pinned"]["by"], "tui@box1")
            call(
                "/_mock/head/rooms/mark",
                method="POST",
                auth=None,
                body={"room": "host", "seq": 2, "pin": False, "react": {"emoji": "+1", "on": False}, "by": "tui@box1"},
            )
            _, data = next_event(streams[0])
            self.assertIsNone(data["pinned"])
            self.assertEqual(data["reactions"], [])
            _, read = call("/head/v1/rooms/host/messages")
            self.assertNotIn("pinned", read["messages"][1])
            self.assertNotIn("reactions", read["messages"][1])
        finally:
            for stream in streams:
                stream.close()
        status, body = call(
            "/_mock/head/rooms/mark", method="POST", auth=None, body={"room": "host", "seq": 9, "pin": True}
        )
        self.assertEqual((status, body["error"]["code"]), (404, "no_message"))

    def test_the_chats_own_pin_fans_the_same_mark(self):
        seed([{"room": "host", "lines": [{"text": "decided"}]}])
        stream = open_stream()
        try:
            call(room_path("host", "pins"), method="POST", body={"seq": 1})
            name, data = next_event(stream)
            self.assertEqual(name, "mark")
            self.assertEqual(data["pinned"]["by"], "operator")
            self.assertEqual(data["pinned"]["text"], "decided")
        finally:
            stream.close()


if __name__ == "__main__":
    unittest.main()
