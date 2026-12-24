"""The mock's answers for the gap rows 4, 5 and 6: a pushed room row names its room, pinned
`announce` lines are listed as banners until unpinned, and a key head-api no longer knows is its 401
on every head route.
"""

import json
import unittest
import urllib.request

import test_rooms_shape as shape
from test_rooms_shape import call, reset, seed, setUpModule, tearDownModule  # noqa: F401


class Gaps(unittest.TestCase):
    def setUp(self):
        reset()

    def tearDown(self):
        reset()

    def test_a_pushed_row_names_its_room_and_its_kind(self):
        seed([{"room": "project/abc", "members": 2, "lines": []}])
        request = urllib.request.Request(shape.BASE + "/head/v1/rooms/events")
        request.add_header("Authorization", shape.OWNER)
        stream = urllib.request.urlopen(request)
        try:
            status, _ = call(
                "/_mock/head/rooms/say",
                method="POST",
                auth=None,
                body={"room": "project/abc", "text": "maintenance at noon", "say": "announce"},
            )
            self.assertEqual(status, 201)
            self.assertEqual(stream.readline().decode().strip(), "event: message")
            row = json.loads(stream.readline().decode().strip()[len("data: ") :])
            self.assertEqual(row["room"], "project/abc")
            self.assertEqual(row["say"], "announce")
        finally:
            stream.close()

    def test_a_pinned_announce_is_a_banner_until_it_is_unpinned(self):
        seed(
            [
                {
                    "room": "host",
                    "lines": [
                        {"text": "lab reboots at noon", "say": "announce"},
                        {"text": "a plain line"},
                        {"text": "old news", "say": "announce"},
                    ],
                },
                {
                    "room": "project/gone",
                    "archived_ms": 5,
                    "lines": [{"text": "archived", "say": "announce", "pinned": {"by": "operator", "ms": 9}}],
                },
            ]
        )
        status, body = call("/head/v1/rooms/announcements")
        self.assertEqual((status, body), (200, {"announcements": []}))
        for seq in (1, 2):
            call("/head/v1/rooms/host/pins", method="POST", body={"seq": seq})
        status, body = call("/head/v1/rooms/announcements")
        self.assertEqual(status, 200)
        self.assertEqual([a["seq"] for a in body["announcements"]], [1])
        self.assertEqual(
            sorted(body["announcements"][0]), ["author", "by", "ms", "room", "seq", "text", "ts"]
        )
        self.assertEqual(body["announcements"][0]["room"], "host")
        call("/head/v1/rooms/host/pins", method="POST", body={"seq": 1, "on": False})
        _, body = call("/head/v1/rooms/announcements")
        self.assertEqual(body["announcements"], [])

    def test_announcements_are_the_owners(self):
        status, _ = call("/head/v1/rooms/announcements", auth=shape.VIEWER)
        self.assertEqual(status, 403)

    def test_a_rejected_key_is_head_apis_401_everywhere_until_reset(self):
        status, body = call("/_mock/head/key", method="POST", auth=None, body={"rejected": True})
        self.assertEqual((status, body), (200, {"rejected": True}))
        for path in ("/head/v1/rooms", "/head/v1/rooms/announcements", "/head/v1/models"):
            status, body = call(path)
            self.assertEqual(status, 401, path)
            self.assertEqual(body["error"]["message"], "the bearer token is not this server's")
        status, _ = call("/head/v1/rooms/host/messages", method="POST", body={"text": "hi"})
        self.assertEqual(status, 401)
        reset()
        status, _ = call("/head/v1/rooms")
        self.assertEqual(status, 200)


if __name__ == "__main__":
    unittest.main()
