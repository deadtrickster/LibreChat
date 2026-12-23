"""The mock's media: the goldens it replays, the ids it derives, the bytes and refusals its media
route answers, and the two media fences it builds itself.

The expectations are main's `~/parity-fixtures/main` files, kept here as they are: a tool fence,
then its call's `letibot-media` fence naming the items with no byte inline, then the fallback
lines between the comment markers.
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
GOLDENS = dict(server.COMPLETION_GOLDENS)
FENCE = re.compile(r"```letibot-(tool|media|files)\n(.*?)\n```", re.S)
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


def call(path, method="GET", body=None, stream=False, token=OWNER):
    """One request to the mock as the fork's custom endpoint makes it: bearer in, JSON, SSE or bytes
    out. Answers (status, body, headers)."""
    request = urllib.request.Request(BASE + path, method=method)
    if token is not None:
        request.add_header("Authorization", token)
    request.add_header("Content-Type", "application/json")
    data = None if body is None else json.dumps(body).encode()
    try:
        with urllib.request.urlopen(request, data) as response:
            raw = response.read()
            headers = {k.lower(): v for k, v in response.headers.items()}
            if stream:
                return response.status, raw.decode(), headers
            ctype = headers.get("content-type", "")
            if ctype.startswith("application/json"):
                return response.status, json.loads(raw or b"{}"), headers
            return response.status, raw, headers
    except urllib.error.HTTPError as error:
        raw = error.read()
        error.close()
        return error.code, raw, {k.lower(): v for k, v in error.headers.items()}


def prompt(marker, **rest):
    return {
        "model": MODEL,
        "stream": True,
        "messages": [{"role": "user", "content": f"please {marker}"}],
        **rest,
    }


def fences(content):
    return [(tag, json.loads(body)) for tag, body in FENCE.findall(content)]


def media_path(model, media_id):
    from urllib.parse import quote

    return f"/head/v1/sessions/{quote(model, safe='')}/media/{media_id}"


class TheGoldens(unittest.TestCase):
    def test_each_media_golden_is_a_tool_fence_then_its_calls_media_fence_with_no_byte_inline(self):
        for marker in ("e2e-media-image", "e2e-media-files"):
            name = GOLDENS[marker]
            content = server.golden_content(name, MODEL)
            parsed = fences(content)
            kinds = [tag for tag, _ in parsed]
            self.assertTrue(kinds.index("media") > 0, name)
            for index, (tag, body) in enumerate(parsed):
                if tag != "media":
                    continue
                self.assertEqual(kinds[index - 1], "tool", f"{name}: a media fence follows its tool fence")
                self.assertEqual(body["version"], 1)
                tool = parsed[index - 1][1]
                self.assertEqual(body["call_id"], tool["id"])
                self.assertEqual(server.MEDIA_PLACEHOLDER in json.dumps(body), False, "the id is derived")
                for item in body["items"]:
                    self.assertIn(item["kind"], ("image", "model", "video", "file"))
                    self.assertRegex(item["id"], r"^m-[0-9a-f]{24}$")
                    self.assertNotIn("/", item["name"])
                    for key in item:
                        self.assertNotIn(key, ("data", "bytes_inline", "path"))
                # The fallback says the same in one line per item, between the markers.
                after = content.split("```letibot-media", 1)[1].split("```", 1)[1]
                fallback = after.split(FALLBACK, 1)[1].split("<!-- letibot:fallback:end -->", 1)[0]
                self.assertEqual(fallback.count("> media:"), len(body["items"]), name)
            self.assertLess(len(content), 20_000, "no media rides inside the completion")

    def test_the_image_golden_names_a_png_with_its_shape_and_size(self):
        content = server.golden_content(GOLDENS["e2e-media-image"], MODEL)
        media = next(body for tag, body in fences(content) if tag == "media")
        self.assertEqual(len(media["items"]), 1)
        item = media["items"][0]
        self.assertEqual(
            [item["kind"], item["mime"], item["name"], item["bytes"], item["width"], item["height"]],
            ["image", "image/png", "shot.png", 332, 8, 8],
        )
        self.assertEqual(media["call_id"], "call_read_pic")

    def test_the_file_golden_names_a_model_and_a_video_each_after_its_own_call(self):
        content = server.golden_content(GOLDENS["e2e-media-files"], MODEL)
        parsed = fences(content)
        media = [(index, body) for index, (tag, body) in enumerate(parsed) if tag == "media"]
        self.assertEqual([body["call_id"] for _, body in media], ["call_write_stl", "call_write_mp4"])
        first, second = (body["items"][0] for _, body in media)
        self.assertEqual([first["kind"], first["mime"], first["name"], first["bytes"]], ["model", "model/stl", "cube.stl", 128])
        self.assertEqual([second["kind"], second["mime"], second["name"], second["bytes"]], ["video", "video/mp4", "clip.mp4", 29])
        for item in (first, second):
            self.assertNotIn("width", item)
        # The ids differ by their call, and the same call in another session has another id.
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(first["id"], server.media_id(MODEL, "call_write_stl", 0))
        self.assertNotEqual(server.media_id(MODEL, "call_write_stl", 0), server.media_id("other@staging", "call_write_stl", 0))
        self.assertNotEqual(server.media_id(MODEL, "call_write_stl", 0), server.media_id(MODEL, "call_write_stl", 1))
        self.assertEqual(parsed[-1][0], "files")


class TheReplay(unittest.TestCase):
    def test_a_prompt_naming_the_media_is_answered_with_the_golden_event_for_event(self):
        for marker in ("e2e-media-image", "e2e-media-files"):
            name = GOLDENS[marker]
            server.HEAD_MEDIA.clear()
            status, text, _ = call(
                "/head/v1/chat/completions",
                "POST",
                prompt(marker, letibot={"fences": ["letibot-media"]}),
                stream=True,
            )
            self.assertEqual(status, 200)
            mine = [line[6:] for line in text.split("\n") if line.startswith("data: ")]
            self.assertEqual(mine, server.golden_lines(name, MODEL), marker)
            self.assertEqual(mine[-1], "[DONE]")
            # Every item the fences named is kept for the media route, under its session.
            with server.MEDIA_LOCK:
                kept = server.HEAD_MEDIA.get(MODEL, {})
            items = [
                item
                for _, body in fences(server.golden_content(name, MODEL))
                if "items" in body
                for item in body["items"]
            ]
            self.assertEqual(sorted(kept), sorted(item["id"] for item in items))

    def test_a_turn_that_did_not_list_the_media_fence_gets_the_plain_line(self):
        for marker in ("e2e-media-image", "e2e-media-files"):
            server.HEAD_MEDIA.clear()
            status, text, _ = call("/head/v1/chat/completions", "POST", prompt(marker), stream=True)
            self.assertEqual(status, 200)
            self.assertNotIn("```letibot-media", text, marker)
            self.assertNotIn("<!-- letibot:fallback:start -->\n> media:", text, marker)
            self.assertIn("> media:", text, marker)
            # The item is still kept: the fence is a way of sending it, not a way of making it.
            with server.MEDIA_LOCK:
                kept = server.HEAD_MEDIA.get(MODEL, {})
            self.assertTrue(kept, marker)

    def test_a_media_id_is_derived_from_the_call_before_it_and_its_slot(self):
        # Escaped as an SSE line carries it, and plain as a saved message does.
        for quote in ('"', '\\"'):
            line = (
                f'{{"version":1,{quote}call_id{quote}:{quote}call_a{quote},'
                f'{quote}items{quote}:[{{"id":"m-<media_id>"}},{{"id":"m-<media_id>"}}]}}\n'
                f'x\n{{"version":1,{quote}call_id{quote}:{quote}call_b{quote},'
                f'{quote}items{quote}:[{{"id":"m-<media_id>"}}]}}'
            )
            expected = line
            for call_id, slot in (("call_a", 0), ("call_a", 1), ("call_b", 0)):
                expected = expected.replace(server.MEDIA_PLACEHOLDER, server.media_id(MODEL, call_id, slot), 1)
            self.assertEqual(server.fill_media_ids(line, MODEL), expected)


class TheMediaRoute(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        call("/_mock/head/reset", "POST")
        for marker in ("e2e-media-image", "e2e-media-files", "e2e-media-pictures", "e2e-media-errors"):
            status, text, _ = call("/head/v1/chat/completions", "POST", prompt(marker), stream=True)
            assert status == 200, marker
        with server.MEDIA_LOCK:
            cls.kept = {model: dict(items) for model, items in server.HEAD_MEDIA.items()}[MODEL]

    def item(self, name):
        return next(item for item in self.kept.values() if item["name"] == name)

    def test_the_picture_is_answered_as_a_png_of_the_fenced_size_uncached_with_the_user_key_seen(self):
        item = self.item("shot.png")
        status, data, headers = call(media_path(MODEL, item["id"]))
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "image/png")
        self.assertEqual(int(headers["content-length"]), len(data))
        self.assertEqual(len(data), item["bytes"], "the fence measured the file: that many bytes")
        self.assertTrue(data.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(headers["cache-control"], "no-store")
        self.assertEqual(headers["content-disposition"], 'inline; filename="shot.png"')
        # The read reached the log with the bearer it came under.
        _, log, _ = call("/_log")
        reads = [entry for entry in log if entry["path"] == media_path(MODEL, item["id"])]
        self.assertTrue(reads)
        self.assertEqual(reads[-1]["bearer"], "e2e-token")

    def test_the_stl_is_the_files_own_ascii_and_the_clip_the_fixture(self):
        cube = self.item("cube.stl")
        status, data, headers = call(media_path(MODEL, cube["id"]))
        self.assertEqual((status, headers["content-type"], len(data)), (200, "model/stl", 128))
        self.assertTrue(data.startswith(b"solid tetra\n"))
        clip = self.item("clip.mp4")
        status, data, headers = call(media_path(MODEL, clip["id"]))
        self.assertEqual((status, headers["content-type"]), (200, "video/mp4"))
        self.assertEqual(data, server.media_fixture("clip.mp4"))
        self.assertGreater(len(data), 1000, "a clip the browser can decode, not the fence's 29 bytes")

    def test_a_pdf_and_the_built_pictures_are_answered_by_their_kind(self):
        report = self.item("report.pdf")
        status, data, headers = call(media_path(MODEL, report["id"]))
        self.assertEqual((status, headers["content-type"]), (200, "application/pdf"))
        self.assertTrue(data.startswith(b"%PDF-"))
        for name in ("wide-shot.png", "square-shot.png", "tall-shot.png"):
            item = self.item(name)
            status, data, headers = call(media_path(MODEL, item["id"]))
            self.assertEqual((status, headers["content-type"], len(data)), (200, "image/png", item["bytes"]), name)

    def test_the_refusals_are_head_api_own_goldens(self):
        expected = {
            "outside-shot.png": ("media-403-outside.json", "outside_workspace"),
            "gone-clip.mp4": ("media-404-no-media.json", "no_media"),
            "huge-take.mp4": ("media-413-too-large.json", "too_large"),
        }
        for name, (golden, code) in expected.items():
            status, body, _ = call(media_path(MODEL, self.item(name)["id"]))
            golden_status, golden_body = server.head_fixture(golden)
            self.assertEqual(status, golden_status, name)
            self.assertEqual(body.decode(), golden_body, name)
            self.assertEqual(json.loads(body)["error"]["code"], code)

    def test_an_id_the_session_holds_no_media_for_is_the_golden_404_and_no_token_is_a_401(self):
        status, body, _ = call(media_path(MODEL, "m-" + "0" * 24))
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(body)["error"]["code"], "no_media")
        self.assertEqual(call(media_path(MODEL, "m-" + "0" * 24), token=None)[0], 401)
        self.assertEqual(call(media_path("nowhere@staging", "m-" + "0" * 24))[0], 404)
        self.assertEqual(call(f"/head/v1/sessions/{MODEL}/media/shot.png")[0], 404)


class TheBuiltReplies(unittest.TestCase):
    def test_the_pictures_reply_is_the_call_and_three_pictures_then_a_long_text_one_without_a_shape(self):
        status, text, _ = call(
            "/head/v1/chat/completions",
            "POST",
            prompt("e2e-media-pictures", letibot={"fences": ["letibot-media"]}),
            stream=True,
        )
        self.assertEqual(status, 200)
        content = "".join(
            json.loads(line[6:])["choices"][0]["delta"].get("content", "")
            for line in text.split("\n")
            if line.startswith("data: ") and line != "data: [DONE]"
        )
        self.assertEqual(content.count("Paragraph "), 30)
        parsed = fences(content)
        self.assertEqual([tag for tag, _ in parsed], ["tool", "media"])
        tool, media = parsed[0][1], parsed[1][1]
        self.assertEqual(media["call_id"], tool["id"])
        self.assertEqual([item["name"] for item in media["items"]], ["wide-shot.png", "square-shot.png", "tall-shot.png"])
        self.assertEqual([item["id"] for item in media["items"]], [server.media_id(MODEL, tool["id"], slot) for slot in range(3)])
        self.assertIn("width", media["items"][0])
        self.assertNotIn("width", media["items"][2])
        for item in media["items"]:
            self.assertEqual(item["bytes"], len(server.media_bytes(item)[0]))
        # The long text comes after the fences: a chat opens at its end, so the row starts above
        # the fold and nothing is fetched until the reader scrolls back up to it.
        self.assertLess(content.index("```letibot-media"), content.index("Paragraph 1 "))
        self.assertTrue(content.rstrip().endswith("described."))

    def test_the_errors_reply_names_a_file_and_three_refused_items(self):
        content = server.head_reply(prompt("e2e-media-errors"))
        media = next(body for tag, body in fences(content) if tag == "media")
        self.assertEqual(
            [(item["kind"], item["name"], item["bytes"]) for item in media["items"]],
            [
                ("file", "report.pdf", 18432),
                ("image", "outside-shot.png", 332),
                ("video", "gone-clip.mp4", 29),
                ("video", "huge-take.mp4", server.MEDIA_CAP + 1),
            ],
        )

    def test_the_reset_keeps_what_a_session_made_and_an_unknown_id_is_still_a_404(self):
        # The reset is for seeded state; the items a completion named stay answerable, or another
        # spec's reset would empty every media chat on the stack.
        call("/head/v1/chat/completions", "POST", prompt("e2e-media-pictures"), stream=True)
        wide = server.media_id(MODEL, "call_screen_shots", 0)
        self.assertEqual(call("/_mock/head/reset", "POST")[0], 200)
        self.assertEqual(call(media_path(MODEL, wide))[0], 200)
        self.assertEqual(call(media_path(MODEL, "m-" + "f" * 24))[0], 404)


if __name__ == "__main__":
    unittest.main()
