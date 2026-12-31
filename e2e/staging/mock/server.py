"""Deterministic stand-ins for everything staging LibreChat talks to.

/v1/...            OpenAI-compatible chat (streaming, reasoning and tool-call deltas), speech
/broke/v1/...      a provider in trouble: each model answers with one HTTP error
/flaky/v1/...      a provider that fails mid-flight: cut, empty, stalled, silent, HTML or too long
/head/v1/...       a letibot head-api: session models with letibot-card / letibot-tool /
                    letibot-notice fences, /sessions/{model}/interrupt and /status, the whole of
                    one tool call at /sessions/{model}/tool/{call_id}, the media a call made at
                    /sessions/{model}/media/{id}, the owner-only session, host and folder lists and
                    a session wake, and the drawer's routes: a session's /children, one child's
                    /transcript page (the parity goldens' shape, the rows a spec seeded) and its
                    /todos read, added and moved. A prompt naming a file change (e2e-diff-edit,
                    e2e-diff-write) or a call that made media (e2e-media-image, e2e-media-files) is
                    answered with head-api's own completion golden, event for event;
                    e2e-media-pictures and e2e-media-errors build their own media fences
/cad/mcp           MCP server with a CAD tool returning an STL, its SCAD source and a PNG
/imagegen/mcp      MCP server with image generate, upload and edit tools returning PNGs
/counter/mcp       MCP App server: `open_counter` shows a `ui://counter/view` app whose +1 button
                    steps `step_counter` through the host bridge (tool names avoid the server-name
                    prefix: the catalog strips a leading `counter_` from a tool of server `counter`)
e2e-game           the model's half of a games turn against the real games service: `game_create`
                    from a template, then `game_play` with the board size and the fleet as lobby
                    options; the board itself is the App view's to play on
/home/mcp          MCP server with a fan read and a fan write, for role-gated servers
/_mock/imagegen    take the image editor down or up, read the masked edits it was asked for;
                   `segment` sets how /imagegen/segment answers (ok, slow, stall, down, absent)
/imagegen/segment  click-to-segment: NDJSON progress lines, then an ellipse mask round the points
/_mock/web         the arguments of every web_search the assistant sent, safe search included
/_log              the last requests, for debugging a spec

Replies are chosen by markers in the last user message; see reply_plan().
"""

import base64
import binascii
import hashlib
import json
import os
import queue
import re
import struct
import threading
import time
import uuid
import zlib
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse
from urllib.request import Request, urlopen
import library  # noqa: E402  (the library service, mock/library.py)

PORT = int(os.environ.get("MOCK_PORT", "8000"))
CHUNK_DELAY = float(os.environ.get("MOCK_CHUNK_DELAY", "0.03"))
# A real model takes a moment before its first token.
FIRST_TOKEN_DELAY = float(os.environ.get("MOCK_FIRST_TOKEN_DELAY", "0"))
HEAD_SESSION = "e2e-session@staging"
# Further sessions so cards can wait in a conversation the browser is not looking at, one per
# spec that needs its own count.
NOTICE_SESSION = "notices@staging"
HEAD_MODELS = [HEAD_SESSION, "artifacts@staging", "notes@staging", "boardcards@staging", NOTICE_SESSION, "secrets@staging", "modelmode@staging", "follow@staging", "switcher@staging", "verbs@staging", "chips2@staging", "drawers@staging", "visibility@staging"]
# A wake adds the session it made live to that list; the control reset puts it back to this.
HEAD_MODELS_SEEDED = list(HEAD_MODELS)
# head-api's Claude Code rows: models a session may be started on, listed after the sessions
# with no `session_id`. A chat must not offer them as sessions.
HEAD_CLAUDE_ROWS = [
    {"id": "claude", "object": "model", "created": 0, "owned_by": "letibot",
     "engine": "claude-code", "label": "Claude Code", "facts": ""},
    {"id": "claude/opus5.5", "object": "model", "created": 0, "owned_by": "letibot",
     "engine": "claude-code", "label": "Claude Code · opus5.5", "facts": ""},
]
# `e2e-slow` streams one piece at this pace, so Stop can be pressed while it runs.
SLOW_CHUNK_DELAY = float(os.environ.get("MOCK_SLOW_CHUNK_DELAY", "0.5"))
LOG = deque(maxlen=200)
LOG_LOCK = threading.Lock()

# head-api's open cards per session model, oldest first, and every answer it took.
HEAD_CARDS = {}
HEAD_ANSWERS = []
# The seeded cards standing for a turn that is still running: their answer says `follow: true`.
HEAD_FOLLOW = set()
# The sessions whose answered card let a running turn go on: their next follow-on streams its rest.
HEAD_TURN_LIVE = set()
# Follow-on completions served per session model, for a spec to count.
FOLLOWS = {}
CARDS_LOCK = threading.Lock()

# R734 long turns: a prompt marker starts a turn that outlives the stream deadline. Every step but
# the last ends on a turn_continues notice, and the follow-on (`letibot.follow`) picks the next
# step up. Keyed by session model; the marker names how many steps the turn has.
LONG_TURN_PARTS = {
    "e2e-turn-continues": ["before-the-deadline", "after-the-deadline"],
    "e2e-turn-continues-twice": ["part-one", "part-two", "part-three"],
}
HEAD_LONG_TURN = {}
LONG_TURN_LOCK = threading.Lock()

# The session state of each model: its latest unresolved notice, the slow stream in flight (its
# turn id and the event an interrupt sets), and every interrupt it took.
HEAD_NOTICES = {}
HEAD_STREAMS = {}
# Per session model: the rows `GET /sessions/{model}/history` pages through, oldest first. Rows
# with a `kind` are record rows, served through head-api's turn reading (`record_items`).
HEAD_HISTORY = {}
HEAD_INTERRUPTS = []
# How long an interrupt waits before it is answered; a spec sets it to catch the Stop button busy.
INTERRUPT_DELAY = {"ms": 0.0}
STATUS_LOCK = threading.Lock()
# The LLMs a session can run. Two are hosted here, one is called out to, and the cloud one reports
# no window so the chip can be seen without a number.
HEAD_LLMS = [
    {
        "id": "deepseek-v4.1-flash",
        "label": "DeepSeek V4.1 Flash",
        "window": 262144,
        "hosting": "self",
    },
    {"id": "glm-5.4", "label": "GLM 5.4", "window": 200000, "hosting": "self"},
    {"id": "claude-sonnet", "label": "Claude Sonnet", "window": None, "hosting": "cloud"},
]
HEAD_DEFAULT_LLM = HEAD_LLMS[0]["id"]
HEAD_LLMS_SEEDED = [dict(m) for m in HEAD_LLMS]
# What head-api says about a session the spec has not shaped: a run in flight, a sixth of the way
# into its window.
HEAD_STATUS_DEFAULT = {
    "state": "running",
    "notice": None,
    "ctx": {"resident": 41234, "window": 262144, "cached_pct": 92},
}
# Per session model: the LLM it runs, the mode it was set to, and its status as the mock reports it.
SESSION_RUN = {}
SESSION_LOCK = threading.RLock()
# The status keys a spec set for a session, so the keys it left alone keep reading the session.
SESSION_SHAPED = {}
# head-api's session rows by id, and every wake it took.
HEAD_SESSIONS = {}
HEAD_WAKEUPS = []
SESSIONS_LOCK = threading.Lock()

# head-api's goldens: the host list, the not-owner refusal and the file-change completions are
# replayed straight from them.
FIXTURE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "head_api")
# A valid key the head does not mark owner, for the panel's refusal state.
HEAD_NON_OWNER_KEY = "e2e-viewer-key"
HEAD_WORKSPACE = "/home/alex/projects/app"
HEAD_HOSTS = ["local", "box1", "box2"]
HEAD_FOLDER_LIMIT = 20
HEAD_SESSION_STATES = ("running", "asking", "idle", "stopped")
# Seeded fields that steer the routes; they are not part of head-api's row.
HEAD_SESSION_CONTROL = ("archived",)
# The holder a spec's `held: true` stands for: another daemon on the row's box, an hour ago.
HEAD_HELD_PID = 4242
# Every verb line the mock ran, so a spec can tell a picked verb from a typed prompt.
HEAD_VERBS_RUN = []
# Every visibility report a chat sent, oldest first: which session a person had in sight, and when.
HEAD_VISIBILITY = []
VISIBILITY_LOCK = threading.Lock()
# The words `/priority` takes. The golden verbs list predates protocol 95 and a test compares it
# byte for byte, so the mock accepts this verb here rather than the fixture growing a row.
HEAD_PRIORITY_WORDS = ("auto", "interactive", "background")


def head_fixture_json(name):
    """A parity fixture as JSON: line 1 is `HTTP/1.1 <status>`, the rest the body head-api sent."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "head_api", name)
    with open(path, encoding="utf-8") as handle:
        status, _, body = handle.read().partition("\n")
    return int(status.split()[1]), json.loads(body)


def head_golden_json(name, values=None):
    """A parity fixture whose `<placeholders>` are unquoted (a bare `<ts>` where a number belongs):
    the raw text has them filled before it is parsed, the way head-api sent the real numbers."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "head_api", name)
    with open(path, encoding="utf-8") as handle:
        status, _, body = handle.read().partition("\n")
    for placeholder, value in (values or GOLDEN_VALUES).items():
        body = body.replace(placeholder, str(value))
    return int(status.split()[1]), json.loads(body)


HEAD_VERBS_STATUS, HEAD_VERBS = head_fixture_json("verbs-list.json")
HEAD_ALLOWED_VERBS = {entry["verb"] for entry in HEAD_VERBS["verbs"]}
# The daemon knows these and a chat may never run them: the operator's own commands.
HEAD_DENIED_VERBS = {"login", "logout", "quit", "exit", "pair"}
HEAD_VERB_REPLIES = {
    "compact": head_fixture_json("verb-run-compact.json")[1],
    "effort": head_fixture_json("verb-run-effort.json")[1],
}
# The permission points, replayed from head-api's own golden: each row names what it lets through
# unasked, which is the only way a person can choose between them.
HEAD_MODES = head_fixture_json("modes-200.json")[1]
HEAD_MODE_DEFAULT = HEAD_MODES["current"]
# A refused switch, as head-api answers it: the golden for `unknown_model`, a composed body for the
# one whose counts are the point.
HEAD_MODEL_400 = head_fixture_json("model-400.json")
HEAD_MODEL_REFUSAL = {}
# `/head/v1/sessions/<model>/verbs` lists what a chat may run; `/verb` runs one line of it.
HEAD_VERB_PATH = re.compile(r"^/head/v1/sessions/([^/]+)/(verbs|verb)$")

# The streaming completions head-api answered a turn that changed files with, or a call that made
# media, replayed for a prompt carrying the marker: an edit of an existing file, a new file, a
# picture a `read` returned, a written .stl and .mp4. A spec seeds nothing.
COMPLETION_GOLDENS = {
    "e2e-diff-edit": "completion-edit-diff.sse",
    "e2e-diff-write": "completion-write-new-file.sse",
    "e2e-media-image": "completion-tool-media-image.sse",
    "e2e-media-files": "completion-tool-media-file.sse",
}
# What a golden's placeholders become here. The ids are fixed: nothing a spec reads depends on them.
GOLDEN_VALUES = {
    "chatcmpl-<id>": "chatcmpl-e2e-diff-1",
    "<created>": "1734567890",
    "<session>": "e2e-session-id",
    "<turn_id>": "turn-e2e-1",
    "<workspace>": HEAD_WORKSPACE,
}


# A prompt carrying this beside a golden's marker gets the golden re-cut into deltas this small,
# so fences, closing markers and fallbacks arrive split across many chunks.
CHUNKED_MARKER = "e2e-chunked"
CHUNKED_SIZE = 5
CHUNKED_DELAY = 0.05


def rechunk_lines(lines, size=CHUNKED_SIZE):
    """A golden's lines with every content delta cut into `size`-character deltas."""
    out = []
    for line in lines:
        try:
            payload = json.loads(line)
        except ValueError:
            out.append(line)
            continue
        choices = payload.get("choices") or []
        content = (choices[0].get("delta") or {}).get("content") if choices else None
        if not isinstance(content, str) or len(content) <= size:
            out.append(line)
            continue
        for piece in chunk_text(content, size):
            cut = json.loads(line)
            cut["choices"][0]["delta"]["content"] = piece
            out.append(json.dumps(cut))
    return out


def completion_golden(user_text):
    """The completion golden a prompt's marker asks for, or None for any other prompt."""
    for marker, name in COMPLETION_GOLDENS.items():
        if marker in (user_text or ""):
            return name
    return None


def golden_body(name):
    """A streaming golden, whole: its `data:` lines as head-api sent them, `[DONE]` last. It is the
    body alone, so it has no status line to drop as a JSON golden's does."""
    with open(os.path.join(FIXTURE_DIR, name), encoding="utf-8") as handle:
        return handle.read()


def golden_lines(name, model):
    """A streaming golden's `data:` payloads in order, `[DONE]` last, its placeholders filled. A
    media item's `m-<media_id>` is derived per fence: the call before it, and the slot it has."""
    values = {**GOLDEN_VALUES, "<model>": model, "<model_id>": model}
    lines = []
    for raw in golden_body(name).split("\n"):
        if not raw.startswith("data: "):
            continue
        line = raw[6:]
        for placeholder, value in values.items():
            line = line.replace(placeholder, value)
        lines.append(fill_media_ids(line, model))
    return lines


def golden_content(name, model=""):
    """What the golden's content deltas add up to: the message a chat client saves."""
    return "".join(
        json.loads(line)["choices"][0]["delta"].get("content", "")
        for line in golden_lines(name, model)
        if line != "[DONE]"
    )


# A fence head-api writes only when the completion request lists it, under the body's
# `letibot.fences`: an unlisted fence goes as its plain line, with no fallback markers.
MEDIA_FENCE_AND_FALLBACK = re.compile(
    r"```letibot-media\n.*?\n```\n<!-- letibot:fallback:start -->\n(.*?)<!-- letibot:fallback:end -->\n?",
    re.S,
)
MEDIA_FENCE_ONLY = re.compile(r"```letibot-media\n.*?\n```\n?", re.S)


def requested_fences(body):
    """The fences a completion request asks for, as its body lists them under `letibot.fences`."""
    letibot = body.get("letibot") if isinstance(body, dict) else None
    fences = letibot.get("fences") if isinstance(letibot, dict) else None
    return [fence for fence in fences if isinstance(fence, str)] if isinstance(fences, list) else []


def plain_media_fence(content):
    """What a turn that did not ask for the media fence gets: the item's plain line, no fence."""
    plain = MEDIA_FENCE_AND_FALLBACK.sub(lambda match: match.group(1), content or "")
    return MEDIA_FENCE_ONLY.sub("", plain)


def golden_lines_for(lines, fences):
    """A golden's chunk lines, with the media fence dropped where the request did not list it."""
    if "letibot-media" in fences:
        return lines
    out = []
    for line in lines:
        if line == "[DONE]":
            out.append(line)
            continue
        try:
            payload = json.loads(line)
        except ValueError:
            out.append(line)
            continue
        for choice in payload.get("choices") or []:
            delta = choice.get("delta") or {}
            content = delta.get("content")
            if isinstance(content, str) and "```letibot-media" in content:
                delta["content"] = plain_media_fence(content)
        out.append(json.dumps(payload))
    return out


# ---------------------------------------------------------------------- media

MEDIA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "media")
MEDIA_FENCE = re.compile(r"```letibot-media\n(.*?)\n```", re.S)
MEDIA_ROUTE = re.compile(r"^/head/v1/sessions/([^/]+)/media/(m-[0-9a-f]+)$")
MEDIA_PLACEHOLDER = "m-<media_id>"
FALLBACK_START = "<!-- letibot:fallback:start -->"
FALLBACK_END = "<!-- letibot:fallback:end -->"
# Every item the media fences of a session's completions named, by id: the media route answers for
# these and re-derives nothing. Not seedable state, so the control reset keeps it: a chat's media
# must keep answering while other specs reset the cards and notices around it.
HEAD_MEDIA = {}
MEDIA_LOCK = threading.Lock()
# The cap of the real route, which one item's name asks the mock to enforce.
MEDIA_CAP = 64 * 1024 * 1024


def media_id(model, call_id, slot):
    """`m-` and the front of a SHA-256 over the session, the call and the item's slot: another session
    holds another id for the same call, as head-api derives it."""
    digest = hashlib.sha256(f"{model}:{call_id}:{slot}".encode()).hexdigest()
    return "m-" + digest[:24]


def fill_media_ids(line, model):
    """A golden line's `m-<media_id>` placeholders become their items' ids: the call id written
    before each in the fence, and the slot among that call's items."""
    out, at, slots = [], 0, {}
    while True:
        found = line.find(MEDIA_PLACEHOLDER, at)
        if found < 0:
            out.append(line[at:])
            break
        # The fence JSON is escaped inside an SSE line (`\"call_id\"`), plain in a message.
        calls = re.findall(r'call_id\\*"?\s*:\s*\\*"([^"\\]*)', line[:found])
        call_id = calls[-1] if calls else ""
        slot = slots.get(call_id, 0)
        slots[call_id] = slot + 1
        out.append(line[at:found])
        out.append(media_id(model, call_id, slot))
        at = found + len(MEDIA_PLACEHOLDER)
    return "".join(out)


def media_fences(content):
    """Every media fence of a completion text, parsed; one that is not JSON is skipped."""
    for raw in MEDIA_FENCE.findall(content or ""):
        try:
            yield json.loads(raw)
        except ValueError:
            continue


def record_media(model, content):
    """Keep every item a completion's media fences name, so the media route can answer for it."""
    found = {}
    for fence in media_fences(content):
        for slot, item in enumerate(fence.get("items") or []):
            if isinstance(item, dict) and item.get("id"):
                found[item["id"]] = {**item, "call_id": fence.get("call_id", ""), "slot": slot}
    if found:
        with MEDIA_LOCK:
            HEAD_MEDIA.setdefault(model, {}).update(found)


def media_fixture(name):
    with open(os.path.join(MEDIA_DIR, name), "rb") as handle:
        return handle.read()


def png_sized(width, height, rgb, size=None):
    """A PNG, padded with a text chunk to `size` bytes when the fence named a larger file: the
    fence measured the file it names, and the route answers that many bytes."""
    data = png(width, height, rgb)
    if size is None or size < len(data) + 12:
        return data
    text = size - len(data) - 12 - len(b"Comment\x00")
    body = b"tEXt" + b"Comment\x00" + b"." * text
    chunk = struct.pack(">I", len(body) - 4) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)
    # Before IEND, the last twelve bytes.
    return data[:-12] + chunk + data[-12:]


# The file the file golden's `write` call made: its ASCII tetra face, 128 bytes as the fence says.
STL_TETRA = (
    "solid tetra\n facet normal 0 0 1\n  outer loop\n   vertex 0 0 1\n   vertex 0 1 0\n"
    "   vertex 1 0 0\n  endloop\n endfacet\nendsolid tetra\n"
).encode()


def colour_for(name):
    """A picture's colour from its name, so the fence's size and the served bytes agree."""
    digest = hashlib.sha256(name.encode()).digest()
    return tuple(30 + channel % 190 for channel in digest[:3])


def media_bytes(item):
    """(bytes, content type) the media route answers for one item, by its kind and name."""
    kind, name, mime = item.get("kind", ""), item.get("name", ""), item.get("mime", "")
    if kind == "image":
        # The shape the fence names, or the file's own when the fence names none: a head that could
        # not read the dimensions still hands back the file, and the file has a shape.
        shape = PICTURE_SHAPES.get(name)
        width = int(item.get("width") or (shape[0] if shape else 96))
        height = int(item.get("height") or (shape[1] if shape else 64))
        return png_sized(width, height, colour_for(name), item.get("bytes")), mime or "image/png"
    if kind == "model" or name.endswith(".stl"):
        return (STL_TETRA if item.get("bytes") == len(STL_TETRA) else STL_BYTES), mime or "model/stl"
    if kind == "video":
        return media_fixture("clip.mp4"), mime or "video/mp4"
    if name.endswith(".pdf"):
        return media_fixture("report.pdf"), mime or "application/pdf"
    return f"e2e mock file {name}\n".encode(), mime or "application/octet-stream"


def human_bytes(count):
    """A size as the fence's fallback line writes it."""
    if count < 1024:
        return f"{count} B"
    if count < 1024 * 1024:
        return f"{count // 1024} KiB"
    return f"{count // (1024 * 1024)} MiB"


def media_reply(model, call_id, tool, items, lead="", tail=""):
    """The completion of a call that made media: text, the call's tool fence, then its media fence,
    then the turn's reply, each fence with its fallback line - the shape the contract describes."""
    named = [{**item, "id": media_id(model, call_id, slot)} for slot, item in enumerate(items)]
    tool_fence = [
        "```letibot-tool",
        json.dumps({"version": 2, **tool}),
        "```",
        FALLBACK_START,
        f"> {tool['name']}: {tool['target']} - {tool['outcome']}",
        FALLBACK_END,
    ]
    lines = []
    for item in named:
        dims = f", {item['width']}×{item['height']}" if item.get("width") and item.get("height") else ""
        size = f", {human_bytes(item['bytes'])}" if isinstance(item.get("bytes"), int) else ""
        lines.append(f"> media: {item['name']} - {item['kind']} {item['mime']}{dims}{size}")
    media_fence = [
        "```letibot-media",
        json.dumps({"version": 1, "call_id": call_id, "items": named}),
        "```",
        FALLBACK_START,
        *lines,
        FALLBACK_END,
    ]
    return "\n".join(
        part for part in (lead, "\n".join(tool_fence), "\n".join(media_fence), tail) if part
    )


def head_verb_run(model, line):
    """What the daemon answers one verb line with, replaying the fixture reply its verb owns."""
    parts = line.split()
    word = parts[0].lstrip("/") if parts else ""
    if word == "priority":
        return head_priority_run(model, parts)
    if word not in HEAD_ALLOWED_VERBS:
        if word in HEAD_DENIED_VERBS:
            payload = {
                "error": {
                    "code": "verb_not_allowed",
                    "message": (
                        f"`/{word}` is the operator's own command, not one a chat may run; "
                        "`GET /v1/sessions/<model>/verbs` lists the ones a chat may run"
                    ),
                }
            }
        else:
            payload = {"error": {"code": "unknown_verb", "message": f"no verb /{word}"}}
        HEAD_VERBS_RUN.append({"model": model, "line": line, "verb": word, "status": 400})
        return 400, payload
    reply = HEAD_VERB_REPLIES.get(word)
    if reply is None:
        reply = {"verb": word, "ok": True, "text": f"{word}: ok"}
    elif word == "effort" and len(parts) > 1:
        reply = {"verb": "effort", "ok": True, "text": f"effort: {parts[1]}"}
    HEAD_VERBS_RUN.append({"model": model, "line": line, "verb": word, "status": 200})
    return 200, dict(reply)


def head_priority_run(model, parts):
    """`/priority <word>`: the session's setting word, or the daemon's own sentence for a bad one.

    A word the daemon does not take is still a 200: the line ran, the daemon said no in its text."""
    argument = parts[1] if len(parts) > 1 else ""
    if argument not in HEAD_PRIORITY_WORDS:
        HEAD_VERBS_RUN.append({"model": model, "line": " ".join(parts), "verb": "priority", "status": 200})
        return 200, {
            "verb": "priority",
            "ok": False,
            "text": f"priority takes {' | '.join(HEAD_PRIORITY_WORDS)}",
        }
    with SESSION_LOCK:
        session_run(model)["priority"] = argument
    HEAD_VERBS_RUN.append({"model": model, "line": " ".join(parts), "verb": "priority", "status": 200})
    return 200, {"verb": "priority", "ok": True, "text": f"priority: {argument}"}


def head_priority_row(word):
    """The status route's `priority` row for one setting word.

    `background` is the word a person sets and `batch` the word the queue uses, so a session pushed
    to the back reads `set: background, effective: batch`. Under `auto` there is nothing to claim:
    what the daemon does next is a reading of who is looking, which the head cannot see."""
    set_word = word if word in HEAD_PRIORITY_WORDS else "auto"
    effective = {"interactive": "interactive", "background": "batch"}.get(set_word)
    return {"set": set_word, "effective": effective}


def png(width=96, height=64, rgb=(40, 120, 220)):
    """A solid-colour PNG with a lighter diagonal band, so pixels are not uniform."""
    rows = []
    for y in range(height):
        row = bytearray([0])
        for x in range(width):
            band = abs(x - y * width // height) < 8
            r, g, b = rgb
            row += bytes([min(255, r + 120), min(255, g + 120), min(255, b + 30)] if band else [r, g, b])
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows))

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")


def jpeg_size(data):
    """(w, h) from a JPEG's start-of-frame marker, or None."""
    i = 2
    while i + 9 < len(data):
        if data[i] != 0xFF:
            return None
        marker, length = data[i + 1], struct.unpack(">H", data[i + 2:i + 4])[0]
        if marker in (0xC0, 0xC1, 0xC2):
            h, w = struct.unpack(">HH", data[i + 5:i + 9])
            return w, h
        i += 2 + length
    return None


def png_pixels(width, height, pixel):
    """An RGB PNG whose pixel (x, y) is pixel(x, y)."""
    rows = []
    for y in range(height):
        row = bytearray([0])
        for x in range(width):
            row += bytes(pixel(x, y))
        rows.append(bytes(row))

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw = zlib.compress(b"".join(rows))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")


# The street the selection specs lasso: sky to row 120, a grey road, a red car, a green tree.
STREET_SIZE = (480, 300)
STREET_CAR = (200, 180, 120, 60)
STREET_TREE = (40, 80, 70, 110)


def street_pixel(x, y):
    def inside(box):
        bx, by, bw, bh = box
        return bx <= x < bx + bw and by <= y < by + bh

    if inside(STREET_TREE):
        return (30, 140, 40)
    if inside(STREET_CAR):
        return (210, 30, 30)
    if y < 120:
        return (90 + y % 5, 160 + x % 7, 235 - y // 10)
    return (128, 128, 128)


STREET_PNG = png_pixels(*STREET_SIZE, street_pixel)
# What the mock editor answers every masked edit with: a fixed magenta picture of its own size.
BICYCLE_PNG = png(64, 64, (230, 20, 200))
IMAGEGEN = {"down": False, "uploads": 0, "edits": [], "segment": "ok", "segments": [], "refs": {}}
IMAGEGEN_LOCK = threading.Lock()


def stl_cube(size=20.0):
    """A binary STL cube, 12 triangles."""
    s = size
    v = [(0, 0, 0), (s, 0, 0), (s, s, 0), (0, s, 0), (0, 0, s), (s, 0, s), (s, s, s), (0, s, s)]
    faces = [
        (0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4),
        (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7),
    ]
    out = bytearray(b"e2e mock cube".ljust(80, b" "))
    out += struct.pack("<I", len(faces))
    for a, b, c in faces:
        out += struct.pack("<3f", 0, 0, 0)
        for i in (a, b, c):
            out += struct.pack("<3f", *v[i])
        out += struct.pack("<H", 0)
    return bytes(out)


SCAD = "// e2e mock cube\ncube([20, 20, 20]);\n"
PNG_IMAGE = png()
PNG_PREVIEW = png(rgb=(200, 90, 40))
STL_BYTES = stl_cube()


# The shape of each picture file the mock builds, whether or not its fence names one.
PICTURE_SHAPES = {}


def picture(name, width, height, dims=True):
    """One picture item with the size of its PNG, its shape in the fence unless `dims` is off."""
    data = png(width, height, colour_for(name))
    PICTURE_SHAPES[name] = (width, height)
    item = {"id": "", "kind": "image", "mime": "image/png", "name": name, "bytes": len(data)}
    if dims:
        item.update(width=width, height=height)
    return item


# Three pictures of three shapes, the third with no shape in the fence, as a head that could not
# read the dimensions leaves it.
MEDIA_PICTURES = [
    picture("wide-shot.png", 480, 300),
    picture("square-shot.png", 240, 240),
    picture("tall-shot.png", 270, 480, dims=False),
]
# A file the row cannot draw, and three the route refuses: outside the workspace, gone, too large.
# The names carry the markers the route reads.
MEDIA_ERRORS = [
    {"id": "", "kind": "file", "mime": "application/pdf", "name": "report.pdf", "bytes": 18432},
    {"id": "", "kind": "image", "mime": "image/png", "name": "outside-shot.png", "bytes": 332, "width": 8, "height": 8},
    {"id": "", "kind": "video", "mime": "video/mp4", "name": "gone-clip.mp4", "bytes": 29},
    {"id": "", "kind": "video", "mime": "video/mp4", "name": "huge-take.mp4", "bytes": MEDIA_CAP + 1},
]
# Enough prose after the call that its media row starts above the fold at every viewport a spec
# opens the chat at: a chat opens at its end, so nothing may be fetched until the reader scrolls
# back up to the row.
PICTURES_TAIL = "\n\n".join(
    "Reading the screenshots page by page and describing each one before summarising them together. "
    f"Paragraph {n} of the notes names the panels seen so far, what each one carried, and which of "
    "the three shots it answers to; the summary follows once every page has been described."
    for n in range(1, 31)
)


def wav_silence(ms=200, rate=16000):
    frames = rate * ms // 1000
    data = b"\x00\x00" * frames
    return (
        b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt "
        + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
        + b"data" + struct.pack("<I", len(data)) + data
    )


# ---------------------------------------------------------------- chat completions


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return " ".join(p.get("text", "") for p in content if isinstance(p, dict))
    return ""


def last_user_text(messages):
    for m in reversed(messages or []):
        if m.get("role") == "user":
            return text_of(m.get("content"))
    return ""


def attachment_ref(messages):
    """The newest `attachment:<file_id>` handle LibreChat showed the model, if any."""
    for m in reversed(messages or []):
        match = re.search(r"attachment:[0-9A-Za-z_-]{8,}", text_of(m.get("content")))
        if match:
            return match.group(0)
    return None


def system_text(messages):
    return "\n".join(text_of(m.get("content")) for m in messages or [] if m.get("role") == "system")


def tool_names(body):
    names = []
    for t in body.get("tools") or []:
        fn = t.get("function") if isinstance(t, dict) else None
        if fn and fn.get("name"):
            names.append(fn["name"])
    return names


def find_tool(body, *needles):
    for name in tool_names(body):
        low = name.lower()
        if any(n in low for n in needles):
            return name
    return None


def after_tool_result(messages):
    return bool(messages) and messages[-1].get("role") == "tool"


# Inline code spans inside plain, bold and list text, one long enough to wrap on a phone.
INLINE_CODE_REPLY = (
    "Implemented tag editing.\n\n"
    "- **In the viewer:** the subbar now shows a `+ tag` chip for the operator.\n"
    "- **API:** `POST /api/artifact/{id}/tags` accepts `{tags: [...]}` to replace or "
    "`{add: [...], remove: [...]}` to change; changes emit an SSE `artifact` `updated` event.\n"
    "- **Deployed:** artifactd `ik/tag-edit` `3deac6a`; backups `.bak-tagedit-*`.\n"
)


def mermaid_reply():
    return "Here is the flow:\n\n```mermaid\ngraph TD\n  Start[e2e start] --> Check{ok?}\n  Check -->|yes| Done[e2e done]\n  Check -->|no| Start\n```\n"


def artifact_reply():
    """A model-written HTML artifact with plain form fields, a quote that carries its own marks,
    and a table, for the artifact card, the pane and the markdown rows."""
    return (
        "Short answer: size for the design day.\n\n"
        '> "A heat pump sized 20% too large short-cycles in shoulder seasons." - field trial\n\n'
        "| Option | SCOP | Notes |\n|---|---|---|\n"
        "| 6 kW monobloc | 3.8 | fits most semis |\n| 8 kW monobloc | 3.6 | colder sites |\n\n"
        ':::artifact{identifier="radiator-calc" type="text/html" title="Radiator upsizing calculator"}\n'
        "```html\n<main><h1>Radiator output</h1>\n"
        '<label>Rated output (W) <input id="rated" type="number" value="1200"></label>\n'
        '<label>Mean water temp (C) <input id="mwt" type="number" value="40"></label>\n'
        "<p>Output: 365 W</p></main>\n```\n:::\n"
    )


PROPOSAL_COMMIT = "Fix the login redirect\n\nThe callback dropped the return path."
PROPOSAL_FINAL = re.compile(r"final text:\n(`{3,})text\n(.*?)\n\1", re.S)


# A draw.io page for `e2e-drawio`: four shapes, three edges, one edge label.
DRAWIO_ARCHITECTURE = """<mxfile host="app">
  <diagram id="arch" name="architecture">
    <mxGraphModel dx="800" dy="600" grid="1" gridSize="10" page="0">
      <root>
        <mxCell id="0" />
        <mxCell id="1" parent="0" />
        <mxCell id="web" value="Web" style="rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;" vertex="1" parent="1">
          <mxGeometry x="40" y="40" width="120" height="60" as="geometry" />
        </mxCell>
        <mxCell id="api" value="API" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1">
          <mxGeometry x="240" y="40" width="120" height="60" as="geometry" />
        </mxCell>
        <mxCell id="pg" value="Postgres" style="shape=cylinder3;whiteSpace=wrap;html=1;" vertex="1" parent="1">
          <mxGeometry x="160" y="180" width="100" height="80" as="geometry" />
        </mxCell>
        <mxCell id="redis" value="Redis" style="rounded=0;whiteSpace=wrap;html=1;fillColor=#f8cecc;" vertex="1" parent="1">
          <mxGeometry x="320" y="180" width="100" height="60" as="geometry" />
        </mxCell>
        <mxCell id="e1" value="REST" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="web" target="api">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e2" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="api" target="pg">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
        <mxCell id="e3" style="edgeStyle=orthogonalEdgeStyle;html=1;" edge="1" parent="1" source="api" target="redis">
          <mxGeometry relative="1" as="geometry" />
        </mxCell>
      </root>
    </mxGraphModel>
  </diagram>
</mxfile>"""


def drawio_reply():
    return (
        "Here is the architecture. The API talks to both stores.\n\n```drawio\n"
        + DRAWIO_ARCHITECTURE
        + "\n```\n"
    )


# A README for `e2e-readme`, as a markdown artifact, and a reply paragraph to select from.
README_MD = """# Atlas

Atlas is a chat app that runs on your own machines.
It talks to local models and to hosted ones.

## Install

1. Clone the repository.
2. Run `docker compose up`.

The **fastest** way to start is the quickstart page.

> Every reply stays on your server."""


def readme_reply():
    return (
        "The draft keeps the install steps short, and the second paragraph says what it is for.\n\n"
        ':::artifact{identifier="readme" type="text/markdown" title="README"}\n'
        "````markdown\n" + README_MD + "\n````\n:::\n"
    )


def proposal_reply():
    """A commit message offered as an editable proposal."""
    return (
        "Here is a commit message:\n\n```proposal kind=commit id=p1\n"
        + PROPOSAL_COMMIT
        + "\n```\n\nEdit it, or press Done to accept it.\n"
    )


def proposal_answer(user):
    """The model's answer to the person's proposal line: it uses the text they sent back."""
    if "accepted proposal p1" in user:
        return "Committing my draft as it is."
    final = PROPOSAL_FINAL.search(user)
    if final:
        return f"Using your version: {final.group(2).splitlines()[0]}"
    return None


def sequence_reply():
    return (
        "Here is the handshake:\n\n```mermaid\nsequenceDiagram\n  participant Client\n  participant Auth\n"
        "  Client->>Auth: token\n  Auth-->>Client: session\n  Client->>Auth: refresh\n```\n"
    )


def turn_tail(messages):
    """The messages after the newest user turn: this turn's own tool calls and results."""
    last = max((i for i, m in enumerate(messages or []) if m.get("role") == "user"), default=-1)
    return (messages or [])[last + 1 :]


def tool_results(messages):
    """This turn's tool results as (tool name, text), in order."""
    names = {}
    out = []
    for m in turn_tail(messages):
        for call in m.get("tool_calls") or []:
            names[call.get("id")] = (call.get("function") or {}).get("name", "")
        if m.get("role") == "tool":
            out.append((names.get(m.get("tool_call_id"), ""), text_of(m.get("content"))))
    return out


SEL_CUES = ("sel-e2e-red", "sel-e2e-also", "sel-e2e-gateway", "sel-e2e-bigger", "sel-e2e-bicycle", "sel-e2e-propose")


def selection_edits(cue, block):
    """The edits a cue makes to the selection `block` describes (get_selection or the pushed block)."""
    paths = re.findall(r"^- ((?:node|edge|label|line|region)/\S+)", block, re.M)
    source = dict(
        (int(n), line) for n, line in re.findall(r"^(\d+): (.*)$", block.split("\nsource:\n", 1)[-1], re.M)
    )
    if cue in ("sel-e2e-bicycle", "sel-e2e-propose"):
        return [{"op": "replace", "path": p, "text": "replace with a bicycle"} for p in paths if p.startswith("region/")]
    if cue == "sel-e2e-gateway":
        edits = []
        for path in paths:
            label = re.search(r"^- " + re.escape(path) + r' "([^"]*)"', block, re.M)
            line = next((text for text in source.values() if label and label.group(1) in text), "")
            arrow = re.match(r"(\w+)(-{1,2}>>)(\w+): (.*)", line)
            if arrow:
                a, head, b, said = arrow.groups()
                edits.append(
                    {"op": "replace", "path": path, "text": f"{a}{head}Gateway: {said}\nGateway{head}{b}: {said}"}
                )
        return edits
    style = {"font-size": "24px"} if cue == "sel-e2e-bigger" else {"fill": "#f66", "font-weight": "bold"}
    edits = [{"op": "restyle", "path": p, "style": style} for p in paths if p.startswith("node/")]
    if cue == "sel-e2e-also":
        edits.append({"op": "restyle", "path": "node/Done", "style": {"fill": "#f66"}})
    return edits


def selection_plan(body, messages, user):
    """S1, S2, S9: read the selection (pushed, or through get_selection), then edit it in place."""
    low = user.lower()
    cue = next((c for c in SEL_CUES if c in low), None)
    if not cue:
        return None
    results = tool_results(messages)
    edited = [text for name, text in results if name == "selection_edit"]
    if edited:
        result = json.loads(edited[-1])
        if not result.get("ok"):
            return None, f"The edit did not apply: {result.get('error')}", None
        if result.get("proposal"):
            return None, f"Offered as proposal {result['proposal']} on v{result['from']}.", None
        also = ", ".join(result.get("also_changed") or []) or "nothing else"
        return None, f"Edited v{result['from']} -> v{result['version']}; also changed: {also}.", None
    read = [text for name, text in results if name == "get_selection"]
    block = read[-1] if read else None
    if block is None and "```selection" in user:
        block = user.split("```selection", 1)[1]
    if block is None:
        if "call get_selection" in user and find_tool(body, "get_selection"):
            return None, None, ("get_selection", {})
        what = "bigger" if cue == "sel-e2e-bigger" else "that"
        return None, f"{what} - which part do you mean?", None
    if block.startswith("Nothing is selected"):
        return None, "Nothing is selected - which part do you mean?", None
    version = re.search(r"^selected: .* v(\d+)$", block, re.M)
    target = re.search(r"^target: (\S+)$", block, re.M)
    args = {"base_version": int(version.group(1)) if version else 1, "edits": selection_edits(cue, block)}
    if target:
        args["target"] = target.group(1)
    if cue == "sel-e2e-propose":
        args["propose"] = True
    if not find_tool(body, "selection_edit"):
        return None, "No selection_edit tool.", None
    return None, None, ("selection_edit", args)


CADLIVE_SOURCES = {
    "bracket": """from build123d import *
# --- PARAMS ---
width = 60.0
depth = 40.0
thickness = 5.0
hole_d = 5.0
# --- END PARAMS ---
b = Box(width, depth, thickness)
for x, y in [(15, 0), (-15, 0), (0, 12), (0, -12)]:
    b = b - Pos(x, y, 0) * Cylinder(hole_d / 2, 20)
b.label = "bracket"
result = b
""",
    "bracket-hole": """from build123d import *
# --- PARAMS ---
width = 60.0
depth = 40.0
thickness = 5.0
hole_d = 5.0
hole1_d = 6.0
# --- END PARAMS ---
b = Box(width, depth, thickness)
b = b - Pos(15, 0, 0) * Cylinder(hole1_d / 2, 20)
for x, y in [(-15, 0), (0, 12), (0, -12)]:
    b = b - Pos(x, y, 0) * Cylinder(hole_d / 2, 20)
b.label = "bracket"
result = b
""",
    "box": """import cadquery as cq
s = cq.Workplane("XY").box(60, 40, 20).val()
s.label = "box"
result = s
""",
    "box-fillet": """import cadquery as cq
s = cq.Workplane("XY").box(60, 40, 20).edges("|Z").fillet(2).val()
s.label = "box"
result = s
""",
    "two": """from build123d import *
# --- PARAMS ---
base_h = 5.0
gap = 2.0
lid_h = 12.0
# --- END PARAMS ---
base = Pos(0, 0, base_h / 2) * Box(60, 40, base_h)
lid = Pos(0, 0, base_h + gap + lid_h / 2) * Box(60, 40, lid_h)
result = Compound(children=[base, lid])
""",
    "plate": """from build123d import *
w = 60.0
d = 40.0
h = 10.0
b = Box(w, d, h)
b.label = "plate"
result = b
""",
    "plate-slot": """from build123d import *
w = 60.0
d = 40.0
h = 10.0
b = Box(w, d, h)
b = b - Pos(0, 0, h / 2) * Box(4, d + 10, 6)
b.label = "plate"
result = b
""",
    "plate-thin": """from build123d import *
# --- PARAMS ---
w = 60.0
d = 40.0
t = 3.0
# --- END PARAMS ---
b = Pos(0, 0, t / 2) * Box(w, d, t)
b.label = "plate"
result = b
""",
    "boss": """from build123d import *
w = 60.0
d = 40.0
t = 3.0
b = Box(w, d, t)
b = b + Pos(0, 0, t / 2 + 5) * Box(20, 20, 10)
b.label = "plate"
result = b
""",
    "plain": """from build123d import *
w = 60.0
d = 40.0
t = 3.0
b = Box(w, d, t)
b.label = "plate"
result = b
""",
}

CADLIVE_CUES = {
    "cade2e-bracket": {"engine": "build123d", "name": "bracket", "source": CADLIVE_SOURCES["bracket"]},
    "cade2e-hole": {
        "op": "hole",
        "args": {"d": 6},
        "change": {"kind": "replace", "source": CADLIVE_SOURCES["bracket-hole"]},
        "say": "Made this hole 6 mm - the other three are untouched.",
    },
    "cade2e-wrong": {
        "op": "hole",
        "args": {"d": 8},
        "change": {"kind": "replace", "source": CADLIVE_SOURCES["bracket-hole"]},
        "say": "Changed the hole.",
    },
    "cade2e-box": {"engine": "cadquery", "name": "box", "source": CADLIVE_SOURCES["box"]},
    "cade2e-fillet": {
        "op": "fillet",
        "args": {"r": 2},
        "change": {"kind": "replace", "source": CADLIVE_SOURCES["box-fillet"]},
        "say": "Filleted the four vertical edges 2 mm.",
    },
    "cade2e-two": {"engine": "build123d", "name": "enclosure", "source": CADLIVE_SOURCES["two"]},
    "cade2e-taller": {
        "op": "resize",
        "args": {"param": "lid_h", "value": 13.2},
        "change": {"kind": "params", "values": {"lid_h": 13.2}},
        "say": "The lid is 13.2 mm tall now, 10% more; the base is unchanged.",
    },
    "cade2e-plate": {"engine": "build123d", "name": "plate", "source": CADLIVE_SOURCES["plate"]},
    "cade2e-slot": {
        "op": "extrude",
        "args": {"distance": 0},
        "change": {"kind": "replace", "source": CADLIVE_SOURCES["plate-slot"]},
        "say": "Cut a 4 mm slot across the top; the top face split in two.",
    },
    "cade2e-thin": {"engine": "build123d", "name": "plate", "source": CADLIVE_SOURCES["plate-thin"]},
    "cade2e-thicker": {
        "op": "extrude",
        "args": {"distance": 1.0},
        "change": {"kind": "params", "values": {"t": 4.0}},
        "say": "4 mm, was 3 - say a number if you meant more.",
    },
    "cade2e-boss": {"engine": "build123d", "name": "plate", "source": CADLIVE_SOURCES["boss"]},
    "cade2e-gone": {
        "op": "remove",
        "args": {},
        "change": {"kind": "replace", "source": CADLIVE_SOURCES["plain"]},
        "say": "Removed the boss; the face you had selected is gone.",
    },
}


def cadlive_plan(body, messages, user):
    """S15-S20: render a model on a live cad-mcp, or edit the selection through selection_edit."""
    low = user.lower()
    cue = next((c for c in CADLIVE_CUES if c in low), None)
    if not cue:
        return None
    spec = CADLIVE_CUES[cue]
    results = tool_results(messages)
    edited = [text for name, text in results if name == "selection_edit"]
    if edited:
        try:
            result = json.loads(edited[-1])
        except json.JSONDecodeError:
            return None, f"The edit result was not JSON: {edited[-1][:120]}", None
        if not result.get("ok"):
            return None, f"The edit did not apply: {result.get('error')}", None
        also = ", ".join(result.get("also_changed") or []) or "nothing else"
        say = spec.get("say", "Edited the model.")
        return None, f"{say} Edited v{result['from']} -> v{result['version']}; also changed: {also}.", None
    if "op" not in spec:
        rendered = [text for name, text in results if name not in ("get_selection", "selection_edit")]
        if rendered:
            model = re.search(r"model_id:\s*(\S+)", rendered[-1])
            if not model:
                return None, f"The render failed: {rendered[-1][:300]}", None
            version = re.search(r"version:\s*v(\d+)", rendered[-1])
            seen = version.group(1) if version else "1"
            return None, f"Rendered {spec['name']} {model.group(1)} v{seen}.", None
        tool = find_tool(body, f"cad_{spec['engine']}")
        if not tool:
            return None, f"No cad_{spec['engine']} tool.", None
        return None, None, (tool, {"code": spec["source"], "name": spec["name"]})
    read = [text for name, text in results if name == "get_selection"]
    block = read[-1] if read else None
    if block is None and "```selection" in user:
        block = user.split("```selection", 1)[1]
    if block is None:
        if find_tool(body, "get_selection"):
            return None, None, ("get_selection", {})
        return None, "No selection to edit - which part do you mean?", None
    if block.startswith("Nothing is selected"):
        return None, "Nothing is selected - which part do you mean?", None
    version = re.search(r"^selected: .* v(\d+)$", block, re.M)
    target = re.search(r"^target: (\S+)$", block, re.M)
    edit = {"op": spec["op"], "args": spec["args"], "change": spec["change"]}
    args = {"base_version": int(version.group(1)) if version else 1, "edits": [edit]}
    if target:
        args["target"] = target.group(1)
    if not find_tool(body, "selection_edit"):
        return None, "No selection_edit tool.", None
    return None, None, ("selection_edit", args)


BLENDER_SCENE = """import bpy
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()
bpy.ops.mesh.primitive_plane_add(size=6)
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, location=(0, 0, 0.5))
ball = bpy.context.active_object
ball.name = 'Ball'
bpy.ops.object.shade_smooth()
mat = bpy.data.materials.new('Red')
mat.use_nodes = True
mat.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.8, 0.05, 0.05, 1)
ball.data.materials.append(mat)
bpy.ops.object.light_add(type='SUN', rotation=(0.8, 0.2, 0.6))
bpy.ops.object.camera_add(location=(3, -3, 2.2), rotation=(1.1, 0, 0.785))
bpy.context.scene.camera = bpy.context.active_object
result = {'objects': sorted(o.name for o in bpy.context.scene.objects)}
"""


def blender_plan(body, messages, user, system):
    """`e2e-blender`: load the blender skill when the catalog lists it, build a red ball on a
    floor in the live Blender, render it with EEVEE, export it as a glb, then answer."""
    # The loaded skill arrives as a user message of its own, so the cue is the newest user
    # message that carries it, and this turn is everything after that one.
    cued = [i for i, m in enumerate(messages) if m.get("role") == "user" and "e2e-blender" in text_of(m.get("content")).lower()]
    if not cued:
        return None
    cue = text_of(messages[cued[-1]].get("content")).lower()
    run = find_tool(body, "execute_blender_code")
    if not run:
        # The memory and title calls carry the cue too; they are not this plan's.
        return None
    names, results = {}, []
    for m in messages[cued[-1] + 1 :]:
        for call in m.get("tool_calls") or []:
            names[call.get("id")] = (call.get("function") or {}).get("name", "")
        if m.get("role") == "tool":
            results.append((names.get(m.get("tool_call_id"), ""), text_of(m.get("content"))))
    # `e2e-blender-look`: what this chat's own scene holds, to show chats do not share one.
    if "e2e-blender-look" in cue:
        if not results:
            return None, None, (find_tool(body, "get_objects_summary"), {})
        names = sorted(set(re.findall(r'"name":\s*"([^"]+)"', results[-1][1])))
        return None, "Blender scene objects: " + ", ".join(names), None
    done = [name for name, _ in results]
    last = done[-1] if done else None
    lists_skill = "Available Skills" in system and re.search(r"^- blender: ", system, re.M) is not None
    if last is None:
        if lists_skill and "skill" in tool_names(body):
            return None, None, ("skill", {"skillName": "blender"})
        return None, None, (run, {"code": BLENDER_SCENE})
    text = results[-1][1]
    if last == "skill":
        return None, None, (run, {"code": BLENDER_SCENE})
    if "execute_blender_code" in last:
        if "Ball" not in text:
            return None, f"The scene did not build: {text[:300]}", None
        return None, None, (find_tool(body, "render_image"), {"engine": "eevee", "width": 640, "height": 480, "samples": 16, "name": "red-ball"})
    if "render_image" in last:
        return None, None, (find_tool(body, "export_scene"), {"format": "glb", "name": "red-ball"})
    if "export_scene" in last:
        if "red-ball.glb" not in text:
            return None, f"The export failed: {text[:300]}", None
        return None, "Blender done: a red ball on a floor, rendered with EEVEE; red-ball.glb is attached.", None
    return None


def user_texts(messages):
    return [text_of(m.get("content")) for m in messages or [] if m.get("role") == "user"]


def extract_ops(prompt):
    """The persona memory extractor stores one fact per NEW message marked `e2e-extract <fact>`."""
    ops = []
    new = prompt.split("\nNEW messages:\n", 1)[-1]
    for line in new.splitlines():
        if "e2e-extract " not in line:
            continue
        message_id = re.match(r"\[([^\]]+)\]", line)
        fact = line.split("e2e-extract ", 1)[1].strip()
        if message_id and fact:
            ops.append({"op": "ADD", "text": fact, "message_id": message_id.group(1)})
    return ops


def block_text(system, tag):
    """The inside of the prompt's `<tag>...</tag>` block, or None when the persona was given none."""
    match = re.search(rf"<{tag}>(.*?)</{tag}>", system, re.S)
    return match.group(1) if match else None


# The games service is the real one (`services/games`), so what is scripted here is only the
# model's half of the turn: `game_create` from a template, then `game_play`. The board belongs to
# the App view — a model that could move a piece has no business moving it while a person decides.
GAME_SHIP_WORDS = {
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
}
# The classic five, and a three-ship fleet for a smaller ask; anything else is pairs.
GAME_FLEETS = {3: [4, 3, 2], 5: [4, 3, 3, 2, 2]}


def game_fleet(count):
    return GAME_FLEETS.get(count) or [2] * count


def game_id_of(messages):
    """The id the create call answered with, whether the tool result reached the model as JSON
    (`"game_id": "…"`) or as the service's own sentence (`as game_id …`)."""
    for message in messages:
        if message.get("role") != "tool":
            continue
        text = text_of(message.get("content"))
        found = re.search(r'"game_id"\s*:\s*"([0-9a-f-]{8,64})"', text) or re.search(
            r"game_id\s+([0-9a-f-]{8,64})", text
        )
        if found:
            return found.group(1)
    return None


def game_plan(body, messages, user):
    """`e2e-game`: author the game from a template, then open the match it asks for.

    Two calls in one turn, so the plan reads the tool results already in context the way
    `e2e-photo` does: none yet means create, one means play, more means say what is on screen.
    A board size and a fleet are lobby options, which is what the service tells a model to use
    for a variant instead of rewriting the rules.
    """
    low = user.lower()
    template = "chess" if "chess" in low else "hidden-grid"
    results = [m for m in messages if m.get("role") == "tool"]
    create = find_tool(body, "game_create")
    play = find_tool(body, "game_play")
    if not results:
        if not create:
            return None, "No game_create tool on this agent.", None
        title = "Chess" if template == "chess" else "Sea battle"
        return None, None, (create, {"title": title, "template": template})
    game_id = game_id_of(results)
    if not game_id:
        return None, "No game_id in the create result.", None
    if len(results) == 1:
        if not play:
            return None, "No game_play tool on this agent.", None
        options = {}
        board = re.search(r"(\d+)\s*[x\u00d7]\s*\d+", low)
        if board:
            options["size"] = int(board.group(1))
        fleet = re.search(r"(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+ships", low)
        if fleet:
            word = fleet.group(1)
            count = int(word) if word.isdigit() else GAME_SHIP_WORDS[word]
            options["ships"] = game_fleet(count)
        args = {"game_id": game_id}
        if options:
            args["options"] = options
        return None, None, (play, args)
    return None, "Game on screen: the board is the player's to move on.", None
ASSISTANT_SYSTEM = "You are a personal voice assistant"
PAGE_CHECK_SYSTEM = "You check web pages"


def assistant_plan(body, messages, system, user):
    """The assistant's tier 1 model, scripted: a tool call from the words, then a reply from the
    tool's result. `None` for any other caller."""
    if system.startswith(PAGE_CHECK_SYSTEM):
        bad = re.search(r"graphic|scary", user, re.I)
        verdict = {"ok": False, "reason": "graphic violence"} if bad else {"ok": True, "reason": "a friendly page"}
        return None, json.dumps(verdict), None
    if not system.startswith(ASSISTANT_SYSTEM):
        return None
    if after_tool_result(messages):
        result = text_of(messages[-1].get("content"))
        try:
            data = json.loads(result)
        except ValueError:
            data = None
        if isinstance(data, dict):
            if data.get("blocked"):
                return None, "That page is not suitable. Ask a parent.", None
            if data.get("created"):
                return None, f"OK, {data.get('text')}: {data.get('when')}.", None
            if data.get("queued"):
                return None, "Sent to your session. The answer comes here.", None
            if data.get("needs_confirmation"):
                return None, f"Confirm the reminder for {data.get('for')} on the card.", None
            if data.get("remembered"):
                return None, "I will remember that.", None
            if data.get("error"):
                return None, f"Sorry: {data.get('error')}", None
        return None, "Here is what I found: " + " ".join(result.split())[:80], None
    words = user.split("\n", 1)[-1].strip()
    low = words.lower()
    m = re.search(r"remind me to (.+?) in (\d+) (second|seconds|minute|minutes)\b", low)
    if m and find_tool(body, "reminder_create"):
        n = int(m.group(2))
        minutes = n / 60 if m.group(3).startswith("second") else n
        return None, None, ("reminder_create", {"text": m.group(1), "in_minutes": minutes})
    m = re.search(r"remind (\w+) to (.+?) in (\d+) minutes", low)
    if m and find_tool(body, "reminder_create"):
        return None, None, ("reminder_create", {"text": m.group(2), "in_minutes": int(m.group(3)), "for_person": m.group(1)})
    m = re.search(r"every weekday at (\d{1,2}):(\d{2}) (?:remind me to )?(.+)", low)
    if m and find_tool(body, "reminder_create"):
        start = re.search(r"\[now (\d{4}-\d{2}-\d{2})", user)
        day = start.group(1) if start else "2026-12-28"
        return None, None, (
            "reminder_create",
            {"text": m.group(3), "rrule": "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "dtstart": f"{day}T{int(m.group(1)):02d}:{m.group(2)}"},
        )
    m = re.search(r"remember that (.+)", low)
    if m and find_tool(body, "memory_remember"):
        return None, None, ("memory_remember", {"text": m.group(1)})
    m = re.search(r"e2e-fetch (\S+)", words)
    if m and find_tool(body, "web_fetch"):
        return None, None, ("web_fetch", {"url": m.group(1)})
    m = re.search(r"e2e-search (.+)", words)
    if m and find_tool(body, "web_search"):
        return None, None, ("web_search", {"query": m.group(1)})
    if "e2e-handoff" in low and find_tool(body, "handoff_to_session"):
        return None, None, ("handoff_to_session", {"task": words.replace("e2e-handoff", "").strip() or "e2e task"})
    return None, "Mock assistant: " + " ".join(words.split())[:80], None


# The assistant's web searches with their arguments, newest last, for `GET /_mock/web`.
WEB_CALLS = []
WEB_LOCK = threading.Lock()


def web_search_result(args):
    with WEB_LOCK:
        WEB_CALLS.append(dict(args or {}))
        del WEB_CALLS[:-200]
    query = (args or {}).get("query", "")
    return {"content": [{"type": "text", "text": f"1. e2e result for {query} - https://simple.wikipedia.org/wiki/Volcano"}]}


def web_fetch_result(args):
    url = (args or {}).get("url", "")
    text = "graphic violence described in detail" if "scary" in url else "A volcano is a mountain that can erupt."
    return {"content": [{"type": "text", "text": text}]}


WEB_TOOLS = [
    {
        "name": "web_search",
        "description": "Search the web.",
        "inputSchema": {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
    },
    {
        "name": "web_fetch",
        "description": "Read one page.",
        "inputSchema": {"type": "object", "properties": {"url": {"type": "string"}}, "required": ["url"]},
    },
]


def reply_plan(body):
    """Return (reasoning, text, tool_call) for an OpenAI chat request."""
    messages = body.get("messages") or []
    users = user_texts(messages)
    user = users[-1] if users else ""
    system = system_text(messages)

    plan = assistant_plan(body, messages, system, user)
    if plan is not None:
        return plan

    # Persona memory extractor: no system message, JSON ops back.
    if users and users[0].startswith("You maintain the long-term memory of"):
        return None, json.dumps({"ops": extract_ops(user) or [{"op": "NOOP"}]}), None

    # Persona floor speak decision: JSON only.
    if system.startswith("You decide whether") or "You decide whether" in system[:200]:
        speak = "e2e-speak" in "\n".join(users).lower()
        return None, json.dumps({"speak": speak, "urgency": 0.9 if speak else 0.0, "reason": "e2e"}), None

    # Title generation.
    if "title for the conversation" in user.lower() or "title for the conversation" in system.lower():
        return None, "E2E chat title", None

    # A persona reply ends with "[Name, it is your turn to speak. ...]"; the cue is the human line before it.
    persona_turn = user.startswith("[") and "it is your turn to speak" in user
    if persona_turn:
        cue = users[-2] if len(users) > 1 else ""
        name = user[1:].split(",")[0]
        if after_tool_result(messages):
            result = text_of(messages[-1].get("content"))
            if '"remembered"' in result:
                fact = cue.split("e2e-remember ", 1)[1].strip() if "e2e-remember " in cue.lower() else ""
                return None, f"{name} remembered {fact}: {result}", None
            return None, f"{name} posted the quiz.", None
        # `e2e-remember <fact>`: the persona stores the fact through memory_remember.
        if "e2e-remember " in cue.lower() and find_tool(body, "memory_remember"):
            return None, None, ("memory_remember", {"text": cue.split("e2e-remember ", 1)[1].strip()})
        # `e2e-recall <needle>`: what the persona's prompt carries for this conversation. A `+` in the
        # needle keeps the cue's own line (which recall carries too) from matching it.
        recall = re.search(r"e2e-recall (\S+)", cue.lower())
        if recall:
            needle = recall.group(1).replace("+", "")
            facts = block_text(system, "known_facts")
            heard = "YES" if facts and re.search(re.escape(needle), facts, re.I) else "NO"
            home = "YES" if block_text(system, "home_memory") is not None else "NO"
            return None, f"{name} recall {needle}: facts={heard} home={home}", None
        if "e2e-card" in cue.lower() and find_tool(body, "question_card"):
            args = {
                "prompt": "E2E quiz: which colour is the sky?",
                "choices": [{"label": "Blue"}, {"label": "Green"}, {"label": "Red"}],
                "mode": "single",
            }
            return None, None, ("question_card", args)
        if cue.lstrip().startswith("→") or "picked" in cue:
            return None, f"{name} saw the answer: {' '.join(cue.split())[:60]}", None
        return None, f"{name} answers: persona reply to {' '.join(cue.split())[:60]}", None

    low = user.lower()

    # A later turn that names the ids it saw proves the earlier tool result is still in context.
    if "e2e-photo-later" in low:
        seen = re.findall(r"img-e2e-[0-9a-z]+", json.dumps(messages[:-1] if messages else []))
        return None, "Earlier ids: " + (", ".join(sorted(set(seen))) or "none"), None

    if "e2e-photo" in low:
        tool_results = [text_of(m.get("content")) for m in messages if m.get("role") == "tool"]
        if not tool_results:
            ref = attachment_ref(messages)
            upload = find_tool(body, "image_upload")
            if ref and upload:
                return None, None, (upload, {"url": ref})
            return None, f"No attachment ref in context ({ref}).", None
        if len(tool_results) == 1:
            edit = find_tool(body, "image_edit")
            match = re.search(r"as (img-e2e-[0-9a-z]+)", tool_results[0])
            if edit and match:
                return None, None, (
                    edit,
                    {"image_id": match.group(1), "instruction": "make the fur pink", "target": "fur"},
                )
        return None, f"Photo edited: {tool_results[-1]}", None

    # The games turn spans two tool calls, so it reads the results in context instead of
    # stopping at the first one; it is checked before the generic tool-result reply below.
    if "e2e-game" in " ".join(users).lower():
        return game_plan(body, messages, user)
    selection = selection_plan(body, messages, user)
    if selection is not None:
        return selection

    cadlive = cadlive_plan(body, messages, user)
    if cadlive is not None:
        return cadlive

    blender = blender_plan(body, messages, user, system)
    if blender is not None:
        return blender

    if after_tool_result(messages):
        return None, "Tool finished: e2e tool result received.", None

    if "e2e-counter" in low:
        name = find_tool(body, "open_counter")
        if name:
            return None, None, (name, {"key": COUNTER_KEY})

    # `e2e-approve-secret` / `e2e-approve`: a native call the staging config makes the person
    # approve; the secret one also asks for a value, typed in a masked field.
    if "e2e-approve-secret" in low:
        name = find_tool(body, "approval_secret")
        if name:
            return None, None, (name, {"command": "sudo systemctl restart example.service"})
        return None, "The approval probe is not offered to this agent.", None
    if "e2e-approve" in low:
        name = find_tool(body, "approval_probe")
        if name:
            return None, None, (name, {"command": "git push origin main"})
        return None, "The approval probe is not offered to this agent.", None

    # `e2e-ask`: a native chat's ask tool pauses the run; the card the dock shows is the same
    # shape a letibot session's question card is. The app offers ask to every agent by default.
    if "e2e-ask" in low:
        ask = find_tool(body, "ask_user_question")
        if ask:
            return None, None, (
                ask,
                {
                    "questions": [
                        {
                            "id": "db",
                            "header": "Database",
                            "question": "Which database should the e2e migration target?",
                            "options": [
                                {"label": "postgres", "value": "postgres"},
                                {"label": "sqlite", "value": "sqlite"},
                            ],
                        }
                    ]
                },
            )
        return None, "The ask tool is not offered to this agent.", None

    if "e2e-long-output" in low:
        name = find_tool(body, "read_notes")
        if name:
            return None, None, (name, {"path": "notes/release-notes.md"})

    # `e2e-anim` / `e2e-anim-webm`: a tool's rendered clip and its still, as Blender returns them.
    if "e2e-anim" in low:
        name = find_tool(body, "render_animation")
        if not name:
            return None, "No render_animation tool offered.", None
        return None, None, (name, {"format": "webm" if "e2e-anim-webm" in low else "mp4"})

    if "e2e-cad" in low:
        name = next((n for n in tool_names(body) if "render_scad" in n.lower()), None) or find_tool(body, "cad")
        if name:
            if "e2e-cad-run" in low:
                # Three calls in one response: the run a native chat folds into one group row.
                return None, None, [
                    (name, {"source": SCAD, "name": f"e2e-{part}"}) for part in ("cube", "ball", "cone")
                ]
            return None, None, (name, {"source": SCAD, "name": "e2e-cube"})

    # `e2e-call <tool> {json}`: call the first offered tool whose name contains <tool>, so a
    # deployment's own servers can be checked through a real turn.
    called = re.search(r"e2e-call (\S+)\s*(\{.*\})?", user, re.S)
    if called:
        name = find_tool(body, called.group(1).lower())
        if not name:
            return None, f"No {called.group(1)} tool offered.", None
        return None, None, (name, json.loads(called.group(2) or "{}"))

    if "e2e-home" in low:
        name = find_tool(body, "fan_status")
        if name:
            return None, None, (name, {})
        return None, "No home tool offered.", None
    if "e2e-street" in low:
        name = find_tool(body, "generate_image")
        if name:
            return None, None, (name, {"prompt": "a street scene"})

    if "e2e-image" in low:
        name = find_tool(body, "generate_image") or find_tool(body, "image")
        if name:
            return None, None, (name, {"prompt": "e2e image"})

    if "proposal p1" in low:
        answer = proposal_answer(user)
        if answer:
            return None, answer, None

    if "e2e-proposal" in low:
        return None, proposal_reply(), None

    if "e2e-mermaid" in low:
        return None, mermaid_reply(), None

    if "e2e-inline-code" in low:
        return None, INLINE_CODE_REPLY, None

    if "e2e-svg" in low:
        return None, svg_reply(), None

    if "e2e-sequence" in low:
        return None, sequence_reply(), None
    if "e2e-drawio" in low:
        return None, drawio_reply(), None

    if "e2e-readme" in low:
        return None, readme_reply(), None
    if "e2e-library" in low:
        return None, (
            "[PARTIAL] The students camped out for two weeks [cite:e2ebook.12.p0123456789ab], "
            "and the tickets went by lottery [cite:e2edoc.-.p89abcdef0123]. The library says nothing "
            "about the price."
        ), None
    if "e2e-artifact" in low:
        return None, artifact_reply(), None
    if "e2e-scad" in low:
        return None, SCAD_REPLY, None

    if "e2e-think-md" in low:
        return THINK_MD, "Reasoned answer: 42.", None

    if "e2e-reason" in low:
        return "Thinking about the e2e request step by step.", "Reasoned answer: 42.", None

    snippet = " ".join(user.split())[:80]
    return None, f"Mock reply: {snippet}", None


SVG_LOGO = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120"><title>Shop logo</title>'
    '<rect id="bg" x="0" y="0" width="240" height="120" fill="#f2efe6"/>'
    '<circle id="sun" cx="60" cy="60" r="34" fill="#f5a623"/>'
    '<text id="name" x="110" y="70" font-size="28" fill="#333">Alex shop</text></svg>'
)


def svg_reply():
    """An svg fence the drawing card renders and the svg type selects and edits."""
    return f"Here is the logo:\n\n```svg\n{SVG_LOGO}\n```\n"


# `e2e-think-md`: a thought written in markdown, so the expanded thought and the live line show how
# they render it. `e2e-think-md-slow` streams it at a walking pace, for the collapsed live line.
THINK_MD = (
    "## Plan\n\n"
    "The user wants **a short answer** with `code` and a [link](https://example.test/doc). "
    "First I will check the *input* and list the steps.\n\n"
    "- read the **request** in full\n"
    "- compare `option_a` with `option_b` before deciding on the final shape of the answer\n\n"
    "1. Check the **numbers** against the `reference table` and the [spec](https://example.test/spec), "
    "then write the result as one clear sentence for the reader to keep.\n"
    "2. Answer with *one line* only.\n"
)
THINK_SLOW_DELAY = 0.4

# `e2e-scad`: OpenSCAD under both fence names, so the highlighter's grammar and alias show.
SCAD_REPLY = (
    "A box:\n\n```scad\nmodule box(size = 10) {\n  cube([size, size, size / 2]);\n}\nbox();\n```\n\n"
    "And a ring:\n\n```openscad\ndifference() {\n  cylinder(h = 2, r = 10, $fn = 64);\n  cylinder(h = 2, r = 8);\n}\n```\n"
)


def chunk_text(text, size=12):
    return [text[i : i + size] for i in range(0, len(text), size)] or [""]


# What the mock's follow-on completion streams: the rest of the turn the answered card held open.
FOLLOW_TEXT = "after-the-card"


def is_follow_request(body):
    """Whether this completion is the follow-on a card answer asked for, not an answer to a prompt."""
    marker = body.get("letibot") if isinstance(body, dict) else None
    return isinstance(marker, dict) and marker.get("follow") is True


# `e2e-prose-notes`: a reply an older fork stored with the harness's rows joined in as prose.
PROSE_NOTES_SPILL = "/home/alex/.cache/letibot/gc/box1.home.example/s-1797541287947235456/tmp/spill"
PROSE_NOTES_REPLY = "\n\n".join([
    "Nothing pending.",
    f"[monitor] beyond the ask: wrote {PROSE_NOTES_SPILL}/touch-image-test.js outside the worktree; "
    f"added a skip to {PROSE_NOTES_SPILL}/touch-image-area.js; added a skip to "
    f"{PROSE_NOTES_SPILL}/old-layout-test.js, and 3 more",
    "#7471 [host] from letibot@staging (external) to all, evidence 535414944, announce\n"
    "> stack 10 (535414944) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. "
    "TUI user-story fixes, head-api `held` + board answer route.",
    "Nothing pending.",
])


# `e2e-operator-screen`: the operator's phone screen of 12-25 08:25, a reply full of background
# turns stored as prose: a daemon restart, a seat joining a project room twice, three monitor
# notes and three deploy announces, each followed by the model's no-op answer.
OPERATOR_SPILL = "/home/alex/.cache/letibot/gc/box1.home.example/s-1797541287947235456/tmp/spill"
OPERATOR_SEAT = "mac-build-with-claude-de"
OPERATOR_JOIN = (
    f"#7468 [project/42ce9f1aae08] from {OPERATOR_SEAT}@box2 (external) to all\n"
    f"> {OPERATOR_SEAT} (box2/cc-e90320f4-b550-4aa0-aa11-1c2673df88e8) (letibot, idle) joined the room"
)


def operator_announce(seq, stack, sha):
    return (
        f"#{seq} [host] from letibot@box3 (external) to all, evidence {sha}, announce\n"
        f"> stack {stack} ({sha}) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp."
    )


OPERATOR_SCREEN_REPLY = "\n\n".join([
    "**Branch**",
    "- `ik/touch-scroll` tip `9e31cec0bd4bc5aed7d2a38a622499736b3df687`, cut from `ik/ux-polish` "
    "c8b90e9 so it carries `ik/text-edit`, header hide, UX commits, and this fix.\n"
    "- Go tests/vet green; added gesture regression test; updated `docs/viewer.md` and "
    "`scripts/smoke-viewer.mjs`.",
    "[restart] The daemon restarted (down 1s). Nothing was running.",
    OPERATOR_JOIN,
    OPERATOR_JOIN,
    "Standing by.",
    f"[monitor] beyond the ask: wrote {OPERATOR_SPILL}/scroll-check.js outside the worktree",
    operator_announce(7469, 8, "330853dc9"),
    "Nothing pending on my side.",
    f"[monitor] beyond the ask: wrote {OPERATOR_SPILL}/scroll-shots.js outside the worktree",
    operator_announce(7470, 9, "24f7b60c0"),
    "Nothing pending.",
    f"[monitor] beyond the ask: wrote {OPERATOR_SPILL}/touch-image-test.js outside the worktree",
    operator_announce(7471, 10, "535414944"),
    "Nothing pending.",
])


def live_rows_lines(model):
    """`e2e-live-rows`: head-api stack 13's completion stream, a notice and another head's prompt
    riding it as `event: row` frames between the content chunks. Raw lines for `stream_raw`."""
    cid = "chatcmpl-" + uuid.uuid4().hex[:12]
    created = int(time.time())

    def data(delta, finish=None):
        chunk = {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                 "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
        return "data: " + json.dumps(chunk)

    now = int(time.time() * 1000)
    room = {"seq": 9001, "role": "notice", "text": "stack 11 deployed", "ts": now, "turn_id": None,
            "of": "room", "messages": [{"room": "host", "from": "letibot@box3", "seq": 7472,
                                        "text": "stack 11 deployed fleet-wide."}]}
    prompt = {"seq": 9002, "role": "user", "text": "also check the reflow at 320", "ts": now,
              "turn_id": "t-live-2"}
    yield data({"role": "assistant", "content": ""})
    yield data({"content": "Looking at the dock now."})
    yield "event: row\ndata: " + json.dumps(room)
    yield "event: row\ndata: " + json.dumps(room)
    yield "event: row\ndata: " + json.dumps(prompt)
    yield "event: unknown-kind\ndata: {}"
    yield data({"content": "\n\nThe dock folds on a phone; the reflow at 320 is green."})
    yield data({}, "stop")
    yield "data: [DONE]"


def follow_chunks(model, text):
    """`completion-follow-*.sse`: one content delta, then `stop`. `[DONE]` is the writer's."""
    cid = "chatcmpl-" + uuid.uuid4().hex[:12]
    created = int(time.time())
    for delta, finish in (({"content": text}, None), ({}, "stop")):
        yield {
            "id": cid,
            "object": "chat.completion.chunk",
            "created": created,
            "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }


# A prompt the pre-R734 head-api answered with its deadline error: the turn went on, the stream did not.
OLD_DEADLINE_MARKER = "e2e-old-deadline"
OLD_DEADLINE_ERROR = (
    "no turn end before the stream's deadline; the session still has the message - "
    "this head detached without interrupting it"
)


def old_deadline_lines(model):
    """The opening delta, then head-api's old `turn_failed` error chunk, then `[DONE]`."""
    cid = "chatcmpl-" + uuid.uuid4().hex[:12]
    created = int(time.time())
    for delta in ({"role": "assistant", "content": ""}, {"content": "Measuring the header first."}):
        yield json.dumps({
            "id": cid,
            "object": "chat.completion.chunk",
            "created": created,
            "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": None}],
        })
    yield json.dumps({"error": {"message": OLD_DEADLINE_ERROR, "type": "server_error", "code": "turn_failed"}})
    yield "[DONE]"


def turn_continues_fence(since_ms=1800000):
    """head-api's R734 notice: one fence, the follow route in it, `info` and never an error."""
    notice = {
        "version": 1,
        "level": "info",
        "code": "turn_continues",
        "text": "the session is still working; the rest of this turn arrives in the chat",
        "model": "",
        "since_ms": since_ms,
        "follow": {
            "method": "POST",
            "path": "/v1/chat/completions",
            "body": {"stream": True, "letibot": {"follow": True}},
        },
    }
    return "```letibot-notice\n" + json.dumps(notice, separators=(",", ":")) + "\n```"


def long_turn_text(marker, step):
    """The text one step of a long turn streams: its part, then the notice when more follows."""
    parts = LONG_TURN_PARTS[marker]
    text = parts[step]
    if step < len(parts) - 1:
        text += "\n\n" + turn_continues_fence() + "\n"
    return text


def text_pieces(text, size=12):
    """The text in deltas, as head-api sends it: a `letibot-notice` fence and a card with its
    fallback whole in one, the rest in pieces."""
    pieces = []
    blocks = r"(```letibot-notice\n.*?\n```|```letibot-card\n.*?```\n<!-- letibot:fallback:start -->.*?<!-- letibot:fallback:end -->)"
    for part in re.split(blocks, text or "", flags=re.S):
        if part.startswith("```"):
            pieces.append(part)
        else:
            pieces.extend(chunk_text(part, size))
    return pieces or [""]


def completion_chunks(model, reasoning, text, tool_call, stop_event=None):
    cid = "chatcmpl-" + uuid.uuid4().hex[:12]
    created = int(time.time())

    def wrap(delta, finish=None):
        return {
            "id": cid,
            "object": "chat.completion.chunk",
            "created": created,
            "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }

    yield wrap({"role": "assistant", "content": ""})
    if reasoning:
        for piece in chunk_text(reasoning):
            yield wrap({"reasoning_content": piece})
    if tool_call:
        # One call, or a run of them in the one response (parallel calls share one assistant turn).
        calls = tool_call if isinstance(tool_call, list) else [tool_call]
        for index, (name, args) in enumerate(calls):
            call_id = "call_" + uuid.uuid4().hex[:10]
            raw = json.dumps(args)
            yield wrap({"tool_calls": [{"index": index, "id": call_id, "type": "function", "function": {"name": name, "arguments": ""}}]})
            for piece in chunk_text(raw, 24):
                yield wrap({"tool_calls": [{"index": index, "function": {"arguments": piece}}]})
        yield wrap({}, "tool_calls")
        return
    for piece in text_pieces(text or ""):
        # An interrupt ends the turn: head-api closes the stream itself, saying so.
        if stop_event is not None and stop_event.is_set():
            yield wrap({"content": "\n\n_Stopped._"})
            break
        yield wrap({"content": piece})
    yield wrap({}, "stop")


# A research run as a remote session streams it: a thought, searches, a thought, a page read,
# each call a whole tool fence, the thoughts as reasoning deltas between them, then the answer.
WEB_RUN_THOUGHTS = (
    "**Finding the switch manual**\nThe vendor manual is the source to trust. Then the price list.",
    "Two results name a cluster guide. The table there lists ports per unit.",
    "The guide page answers it. No more searches needed.",
)
WEB_RUN_QUERIES = (
    "crs520 16 port 100g",
    "crs520-4xs-16xq-rm manual",
    "routeros cluster guide",
    "crs520 breakout cables",
    "crs520 price",
    "crs812 vs crs520",
)


def web_run_fence(index, name, target, args, output):
    fence = {
        "version": 2,
        "id": f"call_web_{index}",
        "name": name,
        "target": target,
        "outcome": "ok",
        "summary": output.splitlines()[0],
        "output": output,
        "args": args,
        "args_bytes": len(json.dumps(args)),
        "args_truncated": False,
        "output_bytes": len(output.encode()),
        "output_truncated": False,
    }
    return "\n".join([
        "```letibot-tool",
        json.dumps(fence),
        "```",
        FALLBACK_START,
        f"> {name}: {target} - ok",
        FALLBACK_END,
        "",
    ])


def web_run_chunks(model):
    """`e2e-web-run`: six searches and one page read with thoughts between, as one turn."""
    cid = "chatcmpl-" + uuid.uuid4().hex[:12]
    created = int(time.time())

    def wrap(delta, finish=None):
        return {
            "id": cid,
            "object": "chat.completion.chunk",
            "created": created,
            "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }

    def search(index, query):
        return web_run_fence(index, "web_search", query, {"query": query}, f"5 results for {query}\n")

    yield wrap({"role": "assistant", "content": ""})
    steps = [
        ("think", WEB_RUN_THOUGHTS[0]),
        *[("text", search(i + 1, q)) for i, q in enumerate(WEB_RUN_QUERIES[:3])],
        ("think", WEB_RUN_THOUGHTS[1]),
        *[("text", search(i + 4, q)) for i, q in enumerate(WEB_RUN_QUERIES[3:])],
        ("think", WEB_RUN_THOUGHTS[2]),
        ("text", web_run_fence(7, "web_fetch", "help.example.com/crs520", {"url": "https://help.example.com/crs520"}, "CRS520 cluster guide: 16 x 100G ports\n")),
        ("text", "The CRS520 takes 16 units at 100G each, one cable per unit.\n"),
    ]
    for kind, text in steps:
        if kind == "think":
            for piece in chunk_text(text):
                yield wrap({"reasoning_content": piece})
        else:
            yield wrap({"content": text})
    yield wrap({}, "stop")


# A long mixed turn (`e2e-mixed-turn`): every part kind a letibot reply carries, grouped and
# alternating, so the spacing between them is measured on one page.
def mixed_fence(tag, contract, fallback):
    return "\n".join(["```letibot-" + tag, json.dumps(contract), "```", FALLBACK_START, fallback, FALLBACK_END, ""])


def mixed_edit(call_id, path, old, new):
    lines = [
        {"op": "context", "old": 1, "new": 1, "text": "[server]"},
        {"op": "del", "old": 2, "new": None, "text": old},
        {"op": "add", "old": None, "new": 2, "text": new},
        {"op": "context", "old": 3, "new": 3, "text": "workers = 4"},
    ]
    edit = {"path": path, "created": False, "added": 1, "removed": 1, "truncated": False,
            "hunks": [{"old_start": 1, "old_lines": 3, "new_start": 1, "new_lines": 3, "lines": lines}]}
    contract = {"version": 2, "id": call_id, "name": "edit", "target": path, "outcome": "ok",
                "summary": f"{path}: 1 replacement(s)", "output": f"{path}: 1 replacement(s)\n",
                "args": {"path": path, "old_string": old, "new_string": new}, "args_bytes": 64,
                "args_truncated": False, "output_bytes": 32, "output_truncated": False, "edits": [edit]}
    return mixed_fence("tool", contract, f"> edit: {path} - ok")


def mixed_read(call_id, path, output):
    contract = {"version": 2, "id": call_id, "name": "read", "target": path, "outcome": "ok",
                "summary": output.splitlines()[0], "output": output, "args": {"path": path},
                "args_bytes": 20, "args_truncated": False, "output_bytes": len(output),
                "output_truncated": False}
    return mixed_fence("tool", contract, f"> read: {path} - ok")


def mixed_picture(call_id, name, colour_seed):
    item = {"id": f"m-{colour_seed:08x}a1b2c3d4", "kind": "image", "mime": "image/png", "name": name,
            "bytes": 332, "width": 96, "height": 64}
    return mixed_read(call_id, name, f"{name} - image image/png 96x64\n") + mixed_fence(
        "media", {"version": 1, "call_id": call_id, "items": [item]}, f"> media: {name}")


MIXED_TURN_STEPS = (
    ("think", "**Reading the config**\nThe server block is where the port lives."),
    ("text", "I will read the three files first.\n\n"),
    ("text", mixed_read("call_mx_1", "config/server.toml", "1| [server]\n2| port = 80\n")),
    ("text", mixed_read("call_mx_2", "config/client.toml", "1| [client]\n2| url = x\n")),
    ("text", mixed_read("call_mx_3", "README.md", "1| # Service\n")),
    ("think", "Two edits: the port and the client url."),
    ("text", mixed_edit("call_mx_4", "config/server.toml", "port = 80", "port = 8080")),
    ("text", mixed_edit("call_mx_5", "config/client.toml", "url = x", "url = http://localhost:8080")),
    ("text", "Both files now agree on port 8080.\n\nThe next step draws the two diagrams.\n\n"),
    ("text", mixed_picture("call_mx_6", "before.png", 1)),
    ("text", mixed_picture("call_mx_7", "after.png", 2)),
    ("text", "The pictures show the change.\n\n"),
    ("think", "One more edit for the README."),
    ("text", mixed_edit("call_mx_8", "README.md", "# Service", "# Service on 8080")),
    ("text", "Done: three files changed.\n"),
)


# One call with a diff and no reasoning around it (`e2e-lone-edit`): the call is not grouped, so its
# diff card is the last thing above the text that follows.
def lone_notes_edit(call_id, path):
    lines = [
        {"op": "context", "old": 17, "new": 17, "text": ""},
        {"op": "context", "old": 18, "new": 18, "text": "## Appended (tag editing)"},
        {"op": "add", "old": None, "new": 19, "text": ""},
        {"op": "add", "old": None, "new": 20, "text": "## Appended (landed)"},
        {"op": "add", "old": None, "new": 21, "text": "main landed as a fast-forward; tests green."},
    ]
    edit = {"path": path, "created": False, "added": 3, "removed": 0, "truncated": True,
            "hunks": [{"old_start": 17, "old_lines": 2, "new_start": 17, "new_lines": 5, "lines": lines}]}
    contract = {"version": 2, "id": call_id, "name": "notes", "target": "append landed",
                "outcome": "ok", "summary": f"appended 238 B to `{path}`",
                "output": f"appended 238 B to `{path}`\n",
                "args": {"action": "append", "name": "landed", "text": "## Appended (landed)"},
                "args_bytes": 64, "args_truncated": False, "output_bytes": 48,
                "output_truncated": False, "edits": [edit]}
    return mixed_fence("tool", contract, f"> notes: {path} - ok")


LONE_EDIT_STEPS = (
    ("text", "Landed main; writing it down.\n\n"),
    ("text", lone_notes_edit("call_le_1", "notes/viewer-identity.md")),
    ("text", "Main is at the new tip and nothing of ours is left unmerged.\n"),
)

# The same edit to a long-named note outside the session's worktree (`e2e-long-edit`): the header's
# name has to give way before the counts and the "outside" chip on a phone.
LONG_EDIT_STEPS = (
    ("text", "Landed main; writing it down.\n\n"),
    ("text", lone_notes_edit("call_le_2", "/home/alex/.local/share/letibot/notes/artifactd-viewer-identity-through-caddy.md")),
    ("text", "Main is at the new tip and nothing of ours is left unmerged.\n"),
)


def room_note(text):
    """A room line the session read mid-turn, as head-api writes it into the reply."""
    note = {"version": 1, "level": "info", "kind": "room", "label": "#dm · letibot@staging", "text": text}
    return "\n".join(["```letibot-notice", json.dumps(note), "```", ""])


def matrix_steps():
    """One reply with every row kind the detail levels decide (`e2e-matrix-turn`): text, a room line,
    an edit call, a plain call, a second room line."""
    return (
        ("text", "Asked letibot@staging whether anything is unmerged. Waiting on its answer.\n\n"),
        ("text", room_note("letibot@staging answered your ask #9246: Landed: main is green.")),
        ("text", lone_notes_edit("call_mt_1", "/home/alex/.local/share/letibot/notes/artifactd-viewer-identity-through-caddy.md")),
        ("text", "letibot@staging landed main; nothing of ours is left unmerged.\n\n"),
        ("text", mixed_run("call_mt_2", "git status --short", "clean\n")),
        ("text", "The tree is clean.\n\n"),
        ("text", room_note("re #9246 (answered via room_answer): landed, main is green.")),
        ("text", "No action left; main is at the new tip.\n"),
    )


def mixed_run(call_id, command, output):
    contract = {"version": 2, "id": call_id, "name": "bash", "target": command, "outcome": "ok",
                "summary": output.splitlines()[0], "output": output, "args": {"command": command},
                "args_bytes": len(command) + 14, "args_truncated": False,
                "output_bytes": len(output), "output_truncated": False}
    return mixed_fence("tool", contract, f"> bash: {command} - ok")


# Every row kind a letibot reply draws (`e2e-every-row`), for the verbosity ladder: the mixed turn,
# a command, the turn's changed-file list and a provider notice.
EVERY_ROW_STEPS = MIXED_TURN_STEPS + (
    ("text", mixed_run("call_mx_9", "cargo test -p config", "test result: ok. 12 passed\n")),
    ("text", mixed_fence("files", {"version": 1, "files": [
        {"path": "config/server.toml", "added": 1, "removed": 1, "created": False},
        {"path": "config/client.toml", "added": 1, "removed": 1, "created": False},
        {"path": "README.md", "added": 1, "removed": 1, "created": False},
    ]}, "Changed: config/server.toml, config/client.toml, README.md")),
    ("text", "\n".join(["```letibot-notice", json.dumps({
        "version": 1, "level": "warn", "code": "slow", "text": "The provider answered slowly."}), "```", ""])),
    ("text", "All rows drawn.\n"),
)


def mixed_turn_content(steps=MIXED_TURN_STEPS):
    return "".join(text for kind, text in steps if kind == "text")


def mixed_turn_chunks(model, steps=MIXED_TURN_STEPS):
    cid = "chatcmpl-" + uuid.uuid4().hex[:12]
    created = int(time.time())

    def wrap(delta, finish=None):
        return {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}

    yield wrap({"role": "assistant", "content": ""})
    for kind, text in steps:
        if kind == "think":
            for piece in chunk_text(text):
                yield wrap({"reasoning_content": piece})
        else:
            yield wrap({"content": text})
    yield wrap({}, "stop")


# A live reply with the harness's notes written into its text (`e2e-live-notes`), as a session
# relays them: a monitor finding full of paths, a relayed room line with its quote, an aside.
LIVE_NOTES_SPILL = "/home/alex/.cache/letibot/gc/box1.home.example/s-1797541287947235456/tmp/spill"
LIVE_NOTES_TEXT = (
    "Nothing pending.\n\n"
    f"[monitor] beyond the ask: wrote {LIVE_NOTES_SPILL}/touch-image-test.js outside the worktree; "
    f"added a skip to {LIVE_NOTES_SPILL}/touch-image-area.js; added a skip to "
    f"{LIVE_NOTES_SPILL}/old-layout-test.js, and 3 more\n\n"
    "#7471 [host] from letibot@box1 (external) to all, evidence 535414944, announce\n"
    "> \u201cstack 10 (535414944) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. "
    "TUI user-story fixes, head-api `held` + board answer route.\u201d\n\n"
    "[meanwhile] cc@box2 finished the reflow gate: 114 passed\n\n"
    "Nothing pending.\n"
)


def live_notes_chunks(model):
    cid = "chatcmpl-" + uuid.uuid4().hex[:12]
    created = int(time.time())

    def wrap(delta, finish=None):
        return {"id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}

    yield wrap({"role": "assistant", "content": ""})
    for piece in chunk_text(LIVE_NOTES_TEXT):
        yield wrap({"content": piece})
    yield wrap({}, "stop")


# ---------------------------------------------------------------- failing models

# What a provider in trouble answers, by HTTP status. `/broke/v1` serves a model named
# `broke-<status>` with that status and body, so a spec picks the failure by the model it names.
PROVIDER_ERRORS = {
    401: {"message": "Incorrect API key provided.", "type": "invalid_request_error", "code": "invalid_api_key"},
    402: {"message": "Insufficient Balance", "type": "insufficient_balance_error"},
    403: {
        "message": "Country, region, or territory not supported",
        "type": "permission_error",
        "code": "unsupported_country_region_territory",
    },
    404: {"message": "The model does not exist", "type": "invalid_request_error", "code": "model_not_found"},
    429: {"message": "Rate limit reached for requests", "type": "rate_limit_error"},
    500: {"message": "The server had an error while processing your request.", "type": "server_error"},
    503: {"message": "The engine is currently overloaded, please try again later.", "type": "server_error"},
}
BROKE_MODELS = [f"broke-{status}" for status in PROVIDER_ERRORS]
# A spec heals the provider in trouble (`POST /_mock/broke {"healthy": true}`): its models then
# answer like the healthy one's until it is told otherwise, so a probe can watch it come back.
BROKE_HEALTHY = False


def provider_failure(model):
    """(status, body, headers) for a `broke-<status>` model, else None."""
    match = re.fullmatch(r"broke-(\d{3})", model or "")
    if not match:
        return None
    status = int(match.group(1))
    error = PROVIDER_ERRORS.get(status, {"message": f"HTTP {status}", "type": "server_error"})
    # A rate limit comes with Retry-After, as real providers send it.
    headers = {"Retry-After": "1"} if status == 429 else None
    return status, {"error": dict(error)}, headers


# A provider that fails in flight, one model per way: `flaky-cut` drops a close-delimited stream
# after nine words, `flaky-empty` finishes with nothing, `flaky-stall` stops after nine words,
# `flaky-hang` never sends its headers, `flaky-502-html` is a proxy's HTML page, `flaky-504` a bare
# deadline line, `flaky-context` a prompt over the window.
FLAKY_MODELS = [
    "flaky-cut",
    "flaky-empty",
    "flaky-stall",
    "flaky-hang",
    "flaky-502-html",
    "flaky-504",
    "flaky-context",
]
FLAKY_WORDS = "Here is a plan for the Saturday picnic: pack "
FLAKY_HOLD_S = float(os.environ.get("MOCK_FLAKY_HOLD_S", "120"))
FLAKY_502 = (
    "<html><head><title>502 Bad Gateway</title></head><body><center><h1>502 Bad Gateway</h1>"
    "</center><hr><center>nginx</center></body></html>"
)
FLAKY_CONTEXT = {
    "error": {
        "message": "This model's maximum context length is 8192 tokens. However, your messages"
        " resulted in 9120 tokens. Please reduce the length of the messages.",
        "type": "invalid_request_error",
        "param": "messages",
        "code": "context_length_exceeded",
    }
}


def flaky_chunk(model, delta, finish=None):
    return json.dumps(
        {
            "id": "chatcmpl-flaky",
            "object": "chat.completion.chunk",
            "created": int(time.time()),
            "model": model,
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }
    )


PACE_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures")
PACE_PROSE = (
    "The compressor squeezes the refrigerant into a hot gas, the coils at the back shed that heat "
    "into the room, and the expansion valve lets the liquid fall in pressure so it boils cold inside "
    "the cabinet walls. Each pass carries a little more warmth out of the food and into the kitchen. "
)


def pace_pieces(name):
    """`(gap seconds, text)` per chunk of a recorded stream's timing, filled with plain prose."""
    with open(os.path.join(PACE_DIR, f"pace-{name}.json"), encoding="utf-8") as handle:
        pieces = json.load(handle)["pieces"]
    out, at = [], 0
    for gap_ms, size in pieces:
        text = "".join(PACE_PROSE[(at + i) % len(PACE_PROSE)] for i in range(size))
        at += size
        out.append((gap_ms / 1000.0, text))
    return out


# A recorded stream's own pace: `e2e-paced-steady` (no stalls), `e2e-paced-stall` (0.55 s stalls).
PACE_MARKERS = ("steady", "stall")
# The first token after this long (or `e2e-wait-first-<s>`), so a spec can read the wait line.
WAIT_FIRST_S = float(os.environ.get("MOCK_WAIT_FIRST_S", "8"))


def completion_json(model, reasoning, text, tool_call):
    message = {"role": "assistant", "content": text or ""}
    if reasoning:
        message["reasoning_content"] = reasoning
    finish = "stop"
    if tool_call:
        calls = tool_call if isinstance(tool_call, list) else [tool_call]
        message["content"] = None
        message["tool_calls"] = [
            {"id": "call_" + uuid.uuid4().hex[:10], "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
            for name, args in calls
        ]
        finish = "tool_calls"
    return {
        "id": "chatcmpl-" + uuid.uuid4().hex[:12],
        "object": "chat.completion",
        "created": int(time.time()),
        "model": model,
        "choices": [{"index": 0, "message": message, "finish_reason": finish}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 10, "total_tokens": 20},
    }


# ---------------------------------------------------------------- letibot head-api

HEAD_CARD = {
    "version": 1,
    "kind": "question",
    "title": "The session asks a question",
    "body": "Which database should the e2e migration target?",
    "because": "the schema depends on it",
    "target": "",
    "options": [
        {"number": 1, "label": "postgres", "option_id": None, "kind": "choice", "disabled": False},
        {"number": 2, "label": "sqlite", "option_id": None, "kind": "choice", "disabled": False},
    ],
    "options_note": "",
    "reply": True,
    "free_text": True,
    "settled": False,
    "note": "",
}

# The fence a letibot turn's reply carries: version 2, with the call's arguments and what was cut
# of them and of the output. Its id is the call the payload route answers with the whole one.
HEAD_TOOL = {
    "version": 2,
    "id": "call_read_1",
    "name": "read",
    "target": "notes.txt",
    "outcome": "ok",
    "summary": "1| 412 passed",
    "output": "     1| 412 passed\n",
    "args": {"path": "notes.txt"},
    "args_truncated": False,
    "output_truncated": False,
}
# The sizes are the whole text's weight, as head-api counts them.
HEAD_TOOL["args_bytes"] = len(json.dumps(HEAD_TOOL["args"], separators=(",", ":")))
HEAD_TOOL["output_bytes"] = len(HEAD_TOOL["output"].encode())

# The card the chat completion's fence raises: head-api lists it as open until it is answered.
HEAD_OPEN_CARD = {
    "req_id": "req-e2e-1",
    "kind": "question",
    "title": HEAD_CARD["title"],
    "body": HEAD_CARD["body"],
    "choices": [{"index": i + 1, "label": c["label"]} for i, c in enumerate(HEAD_CARD["options"])],
    "free_reply": True,
    "created_ms": 1734567890000,
    "owner": "session",
}


# The defaults a /_mock/head/reset puts back; the specs replace them to seed long content.
# HEAD_MODELS_DEFAULT is the same list as HEAD_MODELS_SEEDED above, kept under the reflow tooling's name.
HEAD_TOOL_DEFAULT = json.loads(json.dumps(HEAD_TOOL))
# The whole call the payload route answers for one call id: a spec seeds it so "Load full" answers
# something other than the fence's own preview. None until a spec seeds one; reset clears it.
HEAD_TOOL_FULL = None
HEAD_CARD_DEFAULT = json.loads(json.dumps(HEAD_CARD))
HEAD_MODELS_DEFAULT = list(HEAD_MODELS)


def rebuild_open_card():
    """HEAD_OPEN_CARD mirrors HEAD_CARD: the chat completion's fence raises it as open."""
    HEAD_OPEN_CARD["title"] = HEAD_CARD["title"]
    HEAD_OPEN_CARD["body"] = HEAD_CARD["body"]
    HEAD_OPEN_CARD["choices"] = [
        {"index": i + 1, "label": c["label"]} for i, c in enumerate(HEAD_CARD["options"])
    ]
    # The guard's verdict rides the fence and the open card alike, when the spec set one.
    if isinstance(HEAD_CARD.get("advice"), dict):
        HEAD_OPEN_CARD["advice"] = dict(HEAD_CARD["advice"])
    else:
        HEAD_OPEN_CARD.pop("advice", None)


def choice_row(choice, position):
    """One choice as head-api lists it; the always-allow rung carries its `kind` and `rule`."""
    if not isinstance(choice, dict):
        return {"index": position + 1, "label": str(choice)}
    row = {"index": choice.get("index", position + 1), "label": str(choice.get("label", ""))}
    for key in ("kind", "rule"):
        if isinstance(choice.get(key), str) and choice[key].strip():
            row[key] = choice[key]
    return row


def head_card(
    req_id,
    title,
    body,
    labels,
    kind="question",
    free_reply=True,
    created_ms=None,
    owner="session",
    seat=None,
    seat_id=None,
    board_row=None,
    allow_always_hidden=None,
    masked=None,
    advice=None,
):
    """One open card in head-api's `/cards` shape."""
    card = {
        "req_id": req_id,
        "kind": kind,
        "title": title,
        "body": body,
        "choices": [choice_row(c, i) for i, c in enumerate(labels or [])],
        "free_reply": bool(free_reply),
        "created_ms": created_ms if created_ms is not None else int(time.time() * 1000),
        "owner": owner if owner in ("session", "board") else "session",
    }
    # Only a board question hides the always-allow rung; an own card never says so, as head-api
    # lists it.
    if allow_always_hidden is True or (allow_always_hidden is None and card["owner"] == "board"):
        card["allow_always_hidden"] = True
    # Only a board question names the seat that asked, by handle and by the raw id its board is
    # keyed by, and the row it belongs to.
    if seat is not None:
        card["seat"] = seat
    if seat_id is not None:
        card["seat_id"] = seat_id
    if board_row is not None:
        card["board_row"] = board_row
    # Only a card whose answer is a value says whether it hides what is typed.
    if masked is not None:
        card["masked"] = bool(masked)
    # The guard's verdict, on a card the spec gave one: head-api's `advice` object as is.
    if isinstance(advice, dict):
        card["advice"] = dict(advice)
    return card


def open_head_card(model, card):
    """Add a card to the model's open list once, by req_id."""
    with CARDS_LOCK:
        cards = HEAD_CARDS.setdefault(model, [])
        if not any(c["req_id"] == card["req_id"] for c in cards):
            cards.append(card)


def session_run(model):
    """What a session runs now: its LLM, the mode and the priority word it was set to, and its
    reported status. Caller holds SESSION_LOCK when it writes."""
    state = SESSION_RUN.get(model)
    if state is None:
        status = dict(HEAD_STATUS_DEFAULT)
        status["ctx"] = dict(status["ctx"])
        status["ctx"]["window"] = next(
            (entry["window"] for entry in HEAD_LLMS if entry["id"] == HEAD_DEFAULT_LLM), 0
        )
        state = {"llm": HEAD_DEFAULT_LLM, "mode": None, "priority": "auto", "status": status}
        SESSION_RUN[model] = state
    return state


def session_route(path, prefix="/head/v1/sessions/"):
    """`/head/v1/sessions/<model>/<tail>` as (model, tail). The model arrives percent-encoded."""
    if not path.startswith(prefix):
        return None, None
    raw, _, tail = path[len(prefix) :].partition("/")
    return (unquote(raw), tail) if raw else (None, None)


# ---------------------------------------------------------------- children and board

# The children head-api lists per session model, and every board per session model, as a spec
# seeded them. A session with no entry lists none and holds no rows.
HEAD_CHILDREN = {}
HEAD_TODOS = {}
# Every board write the mock took, for a spec to read back.
HEAD_TODO_WRITES = []
DRAWERS_LOCK = threading.RLock()
# A transcript page holds this many rows unless asked otherwise; head-api clamps at 200.
CHILD_PAGE_DEFAULT = 50
CHILD_PAGE_MAX = 200
CHILD_STATES = ("running", "done", "stopped mid-turn", "idle", "stopped")
TODO_STATUSES = ("pending", "in_progress", "completed", "postponed", "cancelled")
HEAD_TRANSCRIPT_PATH = re.compile(r"^/head/v1/sessions/([^/]+)/children/([^/]+)/transcript$")


def head_child(
    child_id,
    title="",
    state="done",
    model="",
    started_ms=None,
    last_message_preview="",
    rows=None,
    open_cards=None,
):
    """One child as head-api lists it, with the transcript rows a spec gave it."""
    return {
        "id": child_id,
        "title": title or "",
        "state": state if state in CHILD_STATES else "done",
        "model": model or "",
        "started_ms": int(started_ms) if started_ms is not None else int(time.time() * 1000),
        "last_message_preview": last_message_preview or "",
        "rows": list(rows or []),
        "open_cards": list(open_cards or []),
    }


def head_child_row(child):
    """The child as `GET …/children` answers it: the rows a spec seeded to fill its transcript stay out."""
    return {key: value for key, value in child.items() if key not in ("rows", "open_cards")}


def seed_head_children(children):
    """Replace the children store with the rows a spec seeded."""
    with DRAWERS_LOCK:
        HEAD_CHILDREN.clear()
        for given in children:
            model = given.get("model_session") or given.get("parent")
            child_id = given.get("id")
            if not model or not child_id:
                continue
            HEAD_CHILDREN.setdefault(model, []).append(
                head_child(
                    child_id,
                    title=given.get("title", ""),
                    state=given.get("state", "done"),
                    model=given.get("model", ""),
                    started_ms=given.get("started_ms"),
                    last_message_preview=given.get("last_message_preview", ""),
                    rows=given.get("rows", []),
                    open_cards=given.get("open_cards", []),
                )
            )


def head_children(model):
    """The children head-api lists for a session: its own session list folded by `is_child_of`."""
    with DRAWERS_LOCK:
        return [head_child_row(child) for child in HEAD_CHILDREN.get(model, [])]


def head_child_transcript(model, child_id, limit=None, before=None):
    """One page of a child's rows: the newest `limit` below `before`, in transcript order.

    `next_before` is the ordinal one row older than the page's oldest, or None at the top; `total` is
    every row the read handed over and `dropped` the ones its view no longer carries. A child that is
    not this session's is head-api's own 404 golden, its sentence naming this child and session."""
    with DRAWERS_LOCK:
        child = next((c for c in HEAD_CHILDREN.get(model, []) if c["id"] == child_id), None)
        if child is None:
            status, payload = head_golden_json("child-transcript-404.json")
            payload["error"]["message"] = (
                f"`{child_id}` is not a child of `…{model[-8:]}`; "
                "`GET /v1/sessions/…/children` lists the ones this session may read"
            )
            return status, payload
        rows = list(child["rows"])
        open_cards = list(child["open_cards"])
    try:
        limit = int(limit) if limit not in (None, "") else CHILD_PAGE_DEFAULT
    except ValueError:
        limit = CHILD_PAGE_DEFAULT
    limit = max(1, min(CHILD_PAGE_MAX, limit))
    below = [r for r in rows if before is None or r["i"] < before]
    page = below[-limit:]
    oldest = page[0]["i"] if page else None
    next_before = oldest if oldest is not None and any(r["i"] < oldest for r in rows) else None
    return 200, {
        "child": child_id,
        "rows": page,
        "total": len(rows),
        "dropped": 0,
        "next_before": next_before,
        **({"open_cards": open_cards} if open_cards else {}),
    }


def seed_head_todos(boards):
    """Replace the boards with the rows a spec seeded, keyed by session model."""
    with DRAWERS_LOCK:
        HEAD_TODOS.clear()
        for model, rows in boards.items():
            if model.startswith("_"):
                continue
            HEAD_TODOS[model] = [
                {
                    "content": row.get("content", ""),
                    "status": row.get("status", "pending"),
                    "by": row.get("by", "operator"),
                    "needs": list(row.get("needs", [])),
                }
                for row in rows
            ]


def write_head_todo(model, body, move=False):
    """A board write as head-api takes it: 202 queued, or its own refusal by code.

    A row's words are its key. The words are required and at most 4 KiB; a status is one of the
    five; the same words twice on an add are `already_there`; a move needs a row with exactly those
    words (`no_row`) and only moves a row `by: "operator"` (`not_yours`)."""
    content = body.get("content") if isinstance(body, dict) else None
    status = body.get("status") if isinstance(body, dict) else None
    if not isinstance(content, str) or not content.strip():
        return 400, {"error": {"code": "no_content", "message": "content is required"}}
    content = content.strip()
    if len(content.encode()) > 4096:
        return 400, {"error": {"code": "no_content", "message": "content is over the board's 4 KiB"}}
    if status is not None and status not in TODO_STATUSES:
        return 400, {"error": {"code": "bad_status", "message": f"status must be one of {TODO_STATUSES}"}}
    status = status or "pending"
    with DRAWERS_LOCK:
        rows = HEAD_TODOS.setdefault(model, [])
        held = next((row for row in rows if row["content"] == content), None)
        if move:
            if held is None:
                return 404, {"error": {"code": "no_row", "message": f"no row with the words `{content}`"}}
            if held["by"] != "operator":
                status_code, payload = head_fixture_json("todos-patch-403-not-yours.json")
                payload["error"]["message"] = payload["error"]["message"].replace("`model`", f"`{held['by']}`")
                return status_code, payload
            held["status"] = status
        else:
            if held is not None:
                return 409, {"error": {"code": "already_there", "message": f"a row with the words `{content}` is held"}}
            rows.append({"content": content, "status": status, "by": "operator", "needs": []})
        HEAD_TODO_WRITES.append({"model": model, "content": content, "status": status, "move": move})
    return 202, {"accepted": True, "content": content, "status": status, "by": "operator"}


def answer_head_card(body):
    """Take one answer exactly as head-api does: 200 answered, 409 stale, 400 malformed."""
    req_id = body.get("req_id") if isinstance(body, dict) else None
    if not isinstance(req_id, str) or not req_id.strip():
        return 400, {"error": "req_id is required"}
    has_choice = "choice" in body and body["choice"] is not None
    has_text = isinstance(body.get("text"), str) and body["text"].strip() != ""
    if has_choice == has_text:
        return 400, {"error": "send a choice or text, not both"}
    if has_choice and (not isinstance(body["choice"], int) or isinstance(body["choice"], bool)):
        return 400, {"error": "choice must be an integer index"}
    model = body.get("model")
    with CARDS_LOCK:
        cards = HEAD_CARDS.get(model, [])
        card = next((c for c in cards if c["req_id"] == req_id), None)
        if card is None:
            return 409, {"error": "stale"}
        chosen = next((c for c in card["choices"] if c["index"] == body.get("choice")), None)
        if has_choice and chosen is None:
            return 400, {"error": "choice out of range"}
        # head-api's rule: a pattern may ride the always-allow rung of an own card, nothing else.
        if "pattern" in body and (chosen is None or chosen.get("kind") != "allow_always"):
            return 400, {"error": "pattern_not_allowed"}
        cards.remove(card)
        # head-api's rule: only a session's own card carries its answer into a running turn. The
        # mock cannot see the turn, so the spec says it is running by seeding `follow: true`.
        follow = card.get("owner") != "board" and (model, req_id) in HEAD_FOLLOW
        HEAD_FOLLOW.discard((model, req_id))
        if follow:
            HEAD_TURN_LIVE.add(model)
        HEAD_ANSWERS.append(
            {
                "model": model,
                "req_id": req_id,
                "choice": body.get("choice"),
                "text": body.get("text"),
                **({"pattern": body["pattern"]} if "pattern" in body else {}),
                "t": time.time(),
            }
        )
    return 200, {"answered": True, "follow": follow}


def answer_head_secret(body):
    """Take one card value exactly as head-api does: 200, 404 stale, 400 not a value card.

    What was typed is kept nowhere, not even in the mock's own record: only that a card stopped
    waiting, and whether the person sent a value or refused."""
    req_id = body.get("req_id") if isinstance(body, dict) else None
    if not isinstance(req_id, str) or not req_id.strip():
        return 400, {"error": "req_id is required"}
    refused = body.get("refuse") is True
    has_value = isinstance(body.get("value"), str) and body.get("value") != ""
    if refused == has_value:
        return 400, {"error": "send a value or refuse, not both"}
    model = body.get("model")
    with CARDS_LOCK:
        cards = HEAD_CARDS.get(model, [])
        card = next((c for c in cards if c["req_id"] == req_id), None)
        if card is None:
            return 404, {"error": "stale"}
        if card.get("kind") not in ("sudo", "secret", "text"):
            return 400, {"error": "this card does not take a value"}
        cards.remove(card)
        HEAD_ANSWERS.append(
            {
                "model": model,
                "req_id": req_id,
                "accepted": not refused,
                "refused": refused,
                "t": time.time(),
            }
        )
    return 200, {"accepted": True} if not refused else {"refused": True}


def notice_fence(level, kind, text, model, since_ms=None):
    """A notice as head-api streams it: one fenced block, whole in one delta."""
    notice = {
        "version": 1,
        "level": level,
        "kind": kind,
        "text": text,
        "since_ms": since_ms if since_ms is not None else int(time.time() * 1000),
        "model": model,
    }
    return "```letibot-notice\n" + json.dumps(notice) + "\n```"


def set_notice(model, level, kind, text, since_ms=None):
    """The session's latest unresolved notice, until a spec or a later turn replaces it."""
    fence = notice_fence(level, kind, text, model, since_ms)
    with STATUS_LOCK:
        HEAD_NOTICES[model] = json.loads(fence.split("\n")[1])
    return fence


# head-api stack 11's notice facts (`of`, `messages`), from the shapes the daemon writes. A seeded
# row that sets `"of": null` plays an older head-api: the key is left off and nothing is added.
ROOM_LINE = re.compile(r"^#(\d+) \[([A-Za-z0-9/_-]+)\]\s*(.*)$")


def room_message_parts(piece):
    lines = piece.split("\n")
    head = ROOM_LINE.match(lines[0])
    if not head:
        return None
    after = head.group(3)
    sender = after[5:].split(" ", 1)[0] if after.startswith("from ") else ""
    body = [l[2:] if l.startswith("> ") else l[1:] if l.startswith(">") else l for l in lines[1:]]
    return {"room": head.group(2), "from": sender or None, "seq": int(head.group(1)), "text": "\n".join(body)}


def notice_sort(text):
    if ROOM_LINE.match(text.split("\n", 1)[0]):
        return "room"
    tag = re.match(r"^\[([a-z ]+)\]", text)
    if tag:
        return tag.group(1)
    if text.startswith("message from your parent session `"):
        return "parent"
    if text.startswith("message from session `"):
        return "session"
    return "other"


def notice_room_messages(text):
    groups, open_digest = [], False
    for piece in text.split("\n\n"):
        parts = room_message_parts(piece)
        if parts:
            groups.append(piece)
            open_digest = parts["from"] is None
        elif open_digest and not piece.startswith("[") and groups:
            groups[-1] += "\n\n" + piece
        else:
            open_digest = False
    return [room_message_parts(g) for g in groups]


def history_item(row):
    if row.get("role") != "notice" or "of" in row and row["of"] is None:
        return {k: v for k, v in row.items() if k != "of"}
    item = dict(row)
    text = item.get("text", "")
    item.setdefault("of", notice_sort(text))
    if "messages" not in item:
        messages = notice_room_messages(text)
        if messages:
            item["messages"] = messages
    return item


# The daemon's restart and reseat tags: after one, whatever the session is handed is a new turn.
RESUME_TAGS = ("[restart] ", "[reseat] ")


def record_items(rows, transcript="s-mock#t0"):
    """Record rows as head-api's history serves them, with its turn reading (`Turns`, head_api.rs).

    A record row is `{seq, kind, text, ts}`, `speaker` on a user row (`operator` or `agent`) and
    `calls` on an assistant row. An agent's row is a notice; reasoning and a calls-only assistant
    row are not served. The operator's prompt opens a turn; an agent's row after a finished answer
    (text, no calls) or a restart or reseat row opens a wake turn, and only its item has `wake`.
    """
    items, turn, boundary = [], None, "start"
    for row in sorted(rows, key=lambda r: r["seq"]):
        kind, text = row.get("kind"), row.get("text", "")
        woke = False
        role = None
        if kind == "user":
            role = "notice" if row.get("speaker") == "agent" else "user"
        elif kind == "assistant" and text.strip():
            role = "assistant"
        elif kind == "notice":
            role = "notice"
        if kind == "user" and role == "user":
            turn, boundary = f"{transcript}#{row['seq']}", "mid"
        elif kind == "user" and boundary in ("answer", "resumed"):
            turn, woke = f"{transcript}#{row['seq']}", True
            boundary = "resumed" if text.lstrip().startswith(RESUME_TAGS) else "mid"
        elif kind == "assistant":
            boundary = "answer" if int(row.get("calls") or 0) == 0 else "mid"
        elif kind in ("user", "tool_result"):
            boundary = "mid"
        if role is None:
            continue
        item = {"seq": row["seq"], "role": role, "text": text, "ts": row.get("ts", 0), "turn_id": turn}
        if woke:
            item["wake"] = True
        items.append(history_item(item))
    return items


def history_page(rows, limit, before):
    """One page of `GET …/history`: seeded items page by position, record rows by seq."""
    if not any("kind" in r for r in rows):
        end = min(before, len(rows)) if before is not None else len(rows)
        start = max(0, end - limit)
        items = [history_item(r) for r in rows[start:end]]
        return {"items": items, "before": start if start > 0 else None, "total": len(rows)}
    ordered = sorted(rows, key=lambda r: r["seq"])
    page = [r for r in ordered if before is None or r["seq"] < before][-limit:]
    seqs = {r["seq"] for r in page}
    items = [i for i in record_items(ordered) if i["seq"] in seqs]
    first = page[0]["seq"] if page else 0
    return {"items": items, "before": first if first > 0 else None, "total": len(rows)}


def head_status(model):
    """`GET /sessions/{model}/status`: the six facts a chip bar draws, as the contract spells them.

    What a spec shaped through `/_mock/head/status` is answered as shaped. A key it left alone reads
    the session itself: a notice it streamed, a card it has open, a slow turn still running."""
    with CARDS_LOCK:
        asking = bool(HEAD_CARDS.get(model))
    with STATUS_LOCK:
        running = model in HEAD_STREAMS
        notice = HEAD_NOTICES.get(model)
    with SESSION_LOCK:
        run = session_run(model)
        shaped = SESSION_SHAPED.get(model, set())
        row = {
            "state": run["status"]["state"],
            "llm": run["llm"],
            "mode": run["mode"] or HEAD_MODE_DEFAULT,
            "ctx": dict(run["status"].get("ctx", {})),
            "turn_id": f"t-{model.split('@')[0]}" if running else None,
            "notice": run["status"].get("notice"),
            "priority": head_priority_row(run.get("priority")),
        }
        if run["status"].get("progress") is not None:
            row["progress"] = run["status"]["progress"]
        if run["status"].get("last_turn") is not None:
            row["last_turn"] = run["status"]["last_turn"]
    if "notice" not in shaped and notice is not None:
        row["notice"] = notice
    if asking or running:
        row["state"] = "asking" if asking else "running"
    return row


# ------------------------------------------------------------------ head-api sessions


def head_fixture(name):
    """A head-api golden as (status, body text): line 1 is `HTTP/1.1 <status>`, the rest the body."""
    with open(os.path.join(FIXTURE_DIR, name), encoding="utf-8") as handle:
        status, _, body = handle.read().partition("\n")
    return int(status.strip().split()[1]), body.strip()


def head_token(handler):
    """The bearer token the request carries, or an empty string."""
    auth = handler.headers.get("Authorization") or ""
    return auth[7:].strip() if auth.startswith("Bearer ") else ""


def head_is_owner(handler):
    """Every key but the viewer key is an owner line: only an owner may list, start or wake."""
    token = head_token(handler)
    return bool(token) and token != HEAD_NON_OWNER_KEY


def tool_payload(tool):
    """The whole call a version 2 fence previews, in the payload route's own answer shape."""
    args = tool.get("args")
    row = {
        "version": 1,
        "id": tool.get("id", ""),
        "name": tool.get("name", ""),
        "target": tool.get("target", ""),
        "outcome": tool.get("outcome") or "ok",
        "args": args if isinstance(args, (dict, str)) else {},
        "args_bytes": tool.get("args_bytes") or 0,
        "args_truncated": bool(tool.get("args_truncated")),
        "output": tool.get("output") or "",
        "output_bytes": tool.get("output_bytes") or 0,
        # A fence whose output was cut only knows what it kept: that is no whole call.
        "full": not tool.get("output_truncated"),
    }
    if isinstance(tool.get("spill"), str) and tool["spill"]:
        row["spill"] = tool["spill"]
    return row


def head_model_rows():
    """`GET /v1/models` as head-api answers it: one row per session, each naming its session, then
    the Claude Code rows, which name none."""
    by_model = {row["model_id"]: sid for sid, row in list(HEAD_SESSIONS.items())}
    rows = [
        {
            "id": m,
            "object": "model",
            "owned_by": "letibot",
            "session_id": by_model.get(m) or "s-" + hashlib.sha1(m.encode()).hexdigest()[:16],
        }
        for m in HEAD_MODELS
    ]
    return rows + [dict(row) for row in HEAD_CLAUDE_ROWS]


def head_session(
    session_id,
    model_id,
    title="",
    llm="",
    workspace=HEAD_WORKSPACE,
    host="local",
    state="stopped",
    live=False,
    remote_control=False,
    last_activity_ms=None,
    open_cards=0,
    held=None,
):
    """One session row, with head-api's keys in head-api's own order."""
    return {
        "id": session_id,
        "title": title or "",
        "model_id": model_id or "",
        "llm": llm or "",
        "workspace": workspace or "",
        "host": host or "local",
        "state": state if state in HEAD_SESSION_STATES else "stopped",
        "live": bool(live),
        "remote_control": bool(remote_control),
        "last_activity_ms": (
            int(last_activity_ms)
            if last_activity_ms is not None
            else int(time.time() * 1000)
        ),
        "open_cards": int(open_cards),
        "held": dict(held) if isinstance(held, dict) else None,
    }


def head_hold(given, host):
    """A seeded `held` as head-api spells it: `true` is a holder on the row's box with its folder
    known; an object keeps what the spec named and fills the rest the same way."""
    if not given:
        return None
    hold = {
        "box": host if host and host != "local" else "box1",
        "head": HEAD_WORKSPACE,
        "pid": HEAD_HELD_PID,
        "since_ms": int(time.time() * 1000) - 3_600_000,
    }
    if isinstance(given, dict):
        for key in ("box", "head", "pid", "since_ms"):
            if key in given:
                hold[key] = given[key]
    return hold


def head_session_row(row):
    """The row as head-api answers it: the fields a spec seeded to steer the routes stay out."""
    return {key: value for key, value in row.items() if key not in HEAD_SESSION_CONTROL}


def head_session_rows(archived=False):
    """Every stored row, newest activity first, exactly as `GET /sessions` lists them."""
    with SESSIONS_LOCK:
        rows = [
            head_session_row(row)
            for row in HEAD_SESSIONS.values()
            if archived or not row.get("archived")
        ]
    rows.sort(key=lambda row: row["last_activity_ms"], reverse=True)
    return rows


def head_hosts():
    """head-api's machine list: its own golden, plus any host a stored session lives on."""
    hosts = list(HEAD_HOSTS)
    for row in head_session_rows(archived=True):
        if row["host"] not in hosts:
            hosts.append(row["host"])
    return hosts


def head_folders():
    """Distinct workspace roots, newest activity first, at most head-api's 20."""
    folders = []
    for row in head_session_rows(archived=True):
        workspace = row["workspace"]
        if workspace and workspace not in folders:
            folders.append(workspace)
        if len(folders) >= HEAD_FOLDER_LIMIT:
            break
    return folders


def wake_head_session(session_id, model=None):
    """head-api's wake: the row it made live, or the code for why it could not."""
    with SESSIONS_LOCK:
        row = HEAD_SESSIONS.get(session_id)
        if row is None:
            return 404, {"error": {"code": "not_in_store", "message": "session is not in this store"}}
        if row.get("held"):
            return 409, {"error": {"code": "held_elsewhere", "message": "another machine holds this session"}}
        if isinstance(model, str) and model.strip():
            row["model_id"] = model.strip()
        row["live"] = True
        row["state"] = "idle"
        row["last_activity_ms"] = int(time.time() * 1000)
        HEAD_WAKEUPS.append({"id": session_id, "model": row["model_id"], "t": time.time()})
        # A live session is a model the endpoint now offers.
        if row["model_id"] not in HEAD_MODELS:
            HEAD_MODELS.append(row["model_id"])
        return 200, head_session_row(row)


def seed_head_sessions(rows):
    """Replace the store with the rows a spec seeded, keeping the fields that steer the routes."""
    with SESSIONS_LOCK:
        HEAD_SESSIONS.clear()
        for given in rows:
            session_id = given.get("id")
            if not session_id:
                continue
            row = head_session(
                session_id,
                given.get("model_id", ""),
                title=given.get("title", ""),
                llm=given.get("llm", ""),
                workspace=given.get("workspace", HEAD_WORKSPACE),
                host=given.get("host", "local"),
                state=given.get("state", "stopped"),
                live=given.get("live", False),
                remote_control=given.get("remote_control", False),
                last_activity_ms=given.get("last_activity_ms"),
                open_cards=given.get("open_cards", 0),
            )
            if given.get("project"):
                row["project"] = given["project"]
            if given.get("archived"):
                row["archived"] = True
            row["held"] = head_hold(given.get("held"), row["host"])
            HEAD_SESSIONS[session_id] = row


# ---------------------------------------------------------------- head-api projects (slice 1)
# The projects a spec seeded, each as `GET /v1/projects/{name}` answers it: the row, its sessions,
# seats, rooms and `board` rows. The list is the same rows with those four lists left out.
HEAD_PROJECTS = []
HEAD_STARTS = []
HEAD_START_REFUSAL = {}
# A head that knows `package` starts: off is an older head, which ignores `package` and `brief`.
HEAD_PACKAGES = False
PROJECT_LISTS = ("sessions", "seats", "rooms", "board", "rooms_error")


def head_project_row(project):
    """One project as `GET /v1/projects` lists it: its counts, never its lists."""
    row = {key: value for key, value in project.items() if key not in PROJECT_LISTS}
    sessions = project.get("sessions") or []
    row.setdefault("sessions", len(sessions))
    row.setdefault("live", sum(1 for s in sessions if s.get("live")))
    row.setdefault("seats", len(project.get("seats") or []))
    return row


def head_project_detail(name):
    """The project with its lists, its sessions joined with any the spec started since."""
    for project in HEAD_PROJECTS:
        if project.get("name") == name:
            detail = dict(project)
            with SESSIONS_LOCK:
                started = [
                    head_session_row(row)
                    for row in HEAD_SESSIONS.values()
                    if row.get("project") == name
                ]
            seeded = list(project.get("sessions") or [])
            ids = {s.get("id") for s in seeded}
            detail["sessions"] = seeded + [s for s in started if s["id"] not in ids]
            return 200, detail
    return 404, {"error": {"code": "no_project", "message": f"no project `{name}`"}}


def seed_head_projects(payload):
    global HEAD_START_REFUSAL, HEAD_PACKAGES
    HEAD_PROJECTS[:] = [dict(p) for p in (payload or {}).get("projects") or [] if p.get("name")]
    HEAD_START_REFUSAL = dict((payload or {}).get("start_refusal") or {})
    HEAD_PACKAGES = bool((payload or {}).get("packages"))
    HEAD_DIRS.clear()
    for d in (payload or {}).get("dirs") or []:
        HEAD_DIRS[(d["box"], head_resolve(d["path"]))] = {"git": bool(d.get("git"))}
    HEAD_UNREACHABLE_BOXES.clear()
    HEAD_UNREACHABLE_BOXES.update((payload or {}).get("unreachable") or [])
    HEAD_SAVES.clear()
    return {"projects": [head_project_row(p) for p in HEAD_PROJECTS]}


def head_start_session(body):
    """head-api's start: the new session's live row under 201, or its 400 code."""
    body = body if isinstance(body, dict) else {}
    folder = (body.get("folder") or "").strip()
    project_name = (body.get("project") or "").strip()
    host = (body.get("host") or "").strip()
    HEAD_STARTS.append(
        {
            key: body.get(key)
            for key in ("project", "folder", "host", "model", "mode", "prompt", "package", "brief")
            if key in body
        }
    )
    if HEAD_START_REFUSAL:
        return HEAD_START_REFUSAL.get("status", 400), {"error": HEAD_START_REFUSAL.get("error")}
    if HEAD_PACKAGES and body.get("package") is not None:
        return head_start_package(body)
    if folder and project_name:
        return 400, {"error": {"code": "invalid_request", "message": "give `folder` or `project`, not both"}}
    if project_name:
        row = next((p for p in HEAD_PROJECTS if p.get("name") == project_name and p.get("registered")), None)
        if row is None:
            return 400, {"error": {"code": "unknown_project", "message": f"no registered project `{project_name}`"}}
        boxes = head_project_boxes(row)
        host = host or (boxes[0]["box"] if boxes else "")
        match = next((b for b in boxes if b["box"] == host), None)
        if match is None:
            return 400, {"error": {"code": "no_folder_on_host", "message": f"{project_name} has no folder on {host}"}}
        folder = match["path"]
    if not folder:
        return 400, {"error": {"code": "unknown_folder", "message": "`folder` is required"}}
    if not host:
        return 400, {"error": {"code": "unknown_host", "message": "`host` is required"}}
    project = project_name or next(
        (
            p["name"]
            for p in HEAD_PROJECTS
            if folder in (p.get("folders") or {}).values()
            or folder in [b.get("path") for b in p.get("boxes") or []]
        ),
        "",
    )
    if not project and (host, head_resolve(folder)) not in HEAD_DIRS:
        return 400, {"error": {"code": "unknown_folder", "message": f"`{folder}` is not a folder on `{host}`"}}
    with SESSIONS_LOCK:
        session_id = f"s-start-{len(HEAD_STARTS)}"
        title = f"{project or 'new'}-{len(HEAD_STARTS)}"
        row = head_session(
            session_id,
            f"{title}@{host}",
            title=title,
            llm=body.get("model") or "mock-llm",
            workspace=folder,
            host=host,
            state="idle",
            live=True,
            remote_control=True,
        )
        if project:
            row["project"] = project
        HEAD_SESSIONS[session_id] = row
        if row["model_id"] not in HEAD_MODELS:
            HEAD_MODELS.append(row["model_id"])
        return 201, head_session_row(row)


def head_start_package(body):
    """A newer head's package start: a worktree and branch `pk/<id>/<name>` cut from the folder."""
    name = re.sub(r"[^A-Za-z0-9._-]", "-", (body.get("package") or "").strip()).strip("-.")
    folder = (body.get("folder") or "").strip()
    brief = (body.get("brief") or "").strip()
    if not name:
        return 400, {"error": {"code": "invalid_request", "message": "`package` is not a name a directory can be made of"}}
    if not brief or body.get("prompt"):
        return 400, {"error": {"code": "invalid_request", "message": "a `package` start takes its first prompt as `brief`, which is required, and no `prompt`"}}
    project = next(
        (p for p in HEAD_PROJECTS if any(b.get("path") == folder for b in head_project_boxes(p))),
        None,
    )
    if project is None:
        return 400, {"error": {"code": "not_a_repository", "message": f"`{folder}` is not in a git repository on this box"}}
    host = next(b["box"] for b in head_project_boxes(project) if b.get("path") == folder)
    with SESSIONS_LOCK:
        session_id = f"s-pkg-{len(HEAD_STARTS)}"
        worktree = f"/home/alex/.local/share/letibot/gc/{host}/{session_id}/wt/{name}"
        row = head_session(
            session_id,
            f"{name}@{host}",
            title=name,
            llm=body.get("model") or project.get("model") or "mock-llm",
            workspace=worktree,
            host=host,
            state="running",
            live=True,
            remote_control=True,
        )
        row["project"] = project["name"]
        HEAD_SESSIONS[session_id] = row
        if row["model_id"] not in HEAD_MODELS:
            HEAD_MODELS.append(row["model_id"])
        answer = head_session_row(row)
    answer.update(
        {
            "package": name,
            "worktree": worktree,
            "branch": f"pk/{session_id[-8:]}/{name}",
            "base_sha": "4b825dc642cb6eb9a060e54bf8d69288fbee4904",
            "base_from": "origin/main",
        }
    )
    return 201, answer


# Folders a spec put on its boxes for `POST /v1/folders/check`: (box, absolute path) -> {"git": bool}.
HEAD_DIRS = {}
HEAD_UNREACHABLE_BOXES = set()
HEAD_SAVES = []
HEAD_HOME = "/home/alex"
PROJECT_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def head_resolve(folder):
    """A folder as head-api resolves it on a box: `~` is the home, anything else is absolute."""
    folder = (folder or "").strip()
    if folder == "~" or folder.startswith("~/"):
        folder = HEAD_HOME + folder[1:]
    return folder.rstrip("/") or "/"


def head_project_boxes(project):
    """The project's boxes best first, each with its resolved path."""
    boxes = list(project.get("boxes") or [])
    if not boxes:
        prefer = project.get("prefer") or []
        folders = project.get("folders") or {}
        order = prefer + sorted(b for b in folders if b not in prefer)
        boxes = [
            {"box": b, "folder": folders[b], "path": head_resolve(folders[b]), "key": "", "rank": i}
            for i, b in enumerate(order)
            if b in folders
        ]
    return sorted(boxes, key=lambda b: b.get("rank", 0))


def head_known_boxes():
    boxes = {box for box, _ in HEAD_DIRS} | set(HEAD_UNREACHABLE_BOXES)
    for project in HEAD_PROJECTS:
        boxes |= set((project.get("folders") or {}).keys())
    return boxes


def head_check_folder(body):
    """head-api's folder check: where the path is on the box and which project holds it."""
    body = body if isinstance(body, dict) else {}
    host = (body.get("host") or "").strip()
    folder = (body.get("folder") or "").strip()
    if not host or not folder:
        return 400, {"error": {"code": "invalid_request", "message": "`host` and `folder` are required"}}
    if not (folder.startswith("/") or folder == "~" or folder.startswith("~/")):
        return 400, {"error": {"code": "invalid_request", "message": "`folder` must be absolute or under ~"}}
    if host not in head_known_boxes():
        return 400, {"error": {"code": "unknown_host", "message": f"no box `{host}`"}}
    if host in HEAD_UNREACHABLE_BOXES:
        return 502, {"error": {"code": "host_unreachable", "message": f"{host} did not answer"}}
    path = head_resolve(folder)
    found = HEAD_DIRS.get((host, path))
    project, registered = None, False
    for row in HEAD_PROJECTS:
        for b in head_project_boxes(row):
            if b["box"] == host and (path == b["path"] or path.startswith(b["path"] + "/")):
                project, registered = row["name"], bool(row.get("registered"))
    if found is None and project is not None:
        found = {"git": True}
    return 200, {
        "host": host,
        "box": host,
        "folder": folder,
        "path": path,
        "ok": found is not None,
        "dir": found is not None,
        "git": bool(found and found.get("git")),
        "project": project,
        "registered": registered,
        "why": None if found is not None else f"`{path}` is not a folder on `{host}`",
    }


def head_save_project(name, body):
    """head-api's `PUT /v1/projects/{name}`: a new registry row, answered as the project's page."""
    body = body if isinstance(body, dict) else {}
    folders = body.get("folders") if isinstance(body.get("folders"), dict) else {}
    prefer = body.get("prefer") or []
    if not PROJECT_NAME_RE.match(name or "") or not folders or any(b not in folders for b in prefer):
        return 400, {"error": {"code": "invalid_project", "message": "a name of [A-Za-z0-9_-] and a folder"}}
    if any(p.get("name") == name for p in HEAD_PROJECTS):
        return 409, {"error": {"code": "project_exists", "message": f"project `{name}` exists"}}
    for box, folder in folders.items():
        if box in HEAD_UNREACHABLE_BOXES:
            return 502, {"error": {"code": "host_unreachable", "message": f"{box} did not answer"}}
        if (box, head_resolve(folder)) not in HEAD_DIRS:
            return 400, {"error": {"code": "unknown_folder", "message": f"`{folder}` is not a folder on `{box}`"}}
    order = list(prefer) + sorted(b for b in folders if b not in prefer)
    HEAD_PROJECTS.append(
        {
            "name": name,
            "folders": dict(folders),
            "keys": [],
            "default_box": order[0],
            "prefer": order,
            "boxes": [
                {"box": b, "folder": folders[b], "path": head_resolve(folders[b]), "key": "", "rank": i}
                for i, b in enumerate(order)
            ],
            "model": body.get("model") or "",
            "mode": body.get("mode") or "",
            "engine": body.get("engine") or "letibot",
            "open_cards": 0,
            "open_rows": 0,
            "last_activity_ms": int(time.time() * 1000),
            "registered": True,
            "sessions": [],
            "seats": [],
            "rooms": [],
            "board": [],
        }
    )
    HEAD_SAVES.append({"name": name, **body})
    return 201, head_project_detail(name)[1]


# Edits as head-api writes them on a real box: absolute paths, one in the session's worktree and
# one in a scratch folder outside it, in languages the diff card highlights.
ABS_DIFF_CSS = HEAD_WORKSPACE + "/internal/web/static/style.css"
ABS_DIFF_JS = "/home/alex/.cache/letibot/gc/box/s-1/tmp/spill/touch-debug.js"


def abs_diff_edit(name, path, created, hunk_lines, summary):
    lines = []
    old = new = 1
    for op, text in hunk_lines:
        lines.append({"op": op, "old": None if op == "add" else old, "new": None if op == "del" else new, "text": text})
        old += op != "add"
        new += op != "del"
    added = sum(op == "add" for op, _ in hunk_lines)
    removed = sum(op == "del" for op, _ in hunk_lines)
    edit = {"path": path, "created": created, "added": added, "removed": removed, "truncated": False,
            "hunks": [{"old_start": 0 if created else 1, "old_lines": old - 1, "new_start": 1, "new_lines": new - 1, "lines": lines}]}
    fence = {"version": 2, "id": f"call_{name}", "name": "write" if created else "edit", "target": path,
             "outcome": "ok", "summary": summary, "output": summary + "\n", "output_bytes": len(summary) + 1,
             "output_truncated": False, "args": {"path": path}, "args_bytes": len(path) + 12,
             "args_truncated": False, "edits": [edit]}
    return "\n".join(["```letibot-tool", json.dumps(fence), "```", FALLBACK_START,
                      f"> {fence['name']}: {path} - ok, {summary}", FALLBACK_END])


def abs_diff_reply():
    css = abs_diff_edit("css", ABS_DIFF_CSS, False, [
        ("context", ".rail {"),
        ("del", "  touch-action: none;"),
        ("add", "  touch-action: pan-y; /* let the page scroll */"),
        ("add", "  color: #3a7bd5;"),
        ("context", "}"),
    ], "style.css: 1 replacement")
    js = abs_diff_edit("js", ABS_DIFF_JS, True, [
        ("add", "// Logs every touch the rail sees."),
        ("add", "const log = [];"),
        ("add", "export function onTouch(event) {"),
        ("add", "  log.push({ type: event.type, at: Date.now(), label: 'touch' });"),
        ("add", "  return log.length > 100 ? null : true;"),
        ("add", "}"),
    ], "touch-debug.js written")
    return f"Changing the rail.\n{css}\n{js}\nBoth files written.\n"


def head_reply(body):
    """The session's reply: its cards and tool rows, or the notice a prompt marker asks for."""
    user = last_user_text(body.get("messages")).strip()
    model = body.get("model") or HEAD_SESSION
    minute = 60_000
    if "e2e-mermaid" in user:
        # The same diagram the plain models draw: a letibot chat selects it the same way (S13).
        return mermaid_reply()
    if "e2e-media-pictures" in user:
        # Three pictures, then the turn's long reply: a chat opens at its end, so the row that
        # shows them starts above the fold.
        tool = {"id": "call_screen_shots", "name": "screen", "target": "shots", "outcome": "ok", "summary": "3 screenshots", "output": "3 screenshots saved\n", "args": {"count": 3}, "args_bytes": 12, "args_truncated": False, "output_bytes": 18, "output_truncated": False, "label": "Screen"}
        return media_reply(model, "call_screen_shots", tool, MEDIA_PICTURES, tail=PICTURES_TAIL)
    if "e2e-media-errors" in user:
        # A PDF the row downloads, and three items the media route refuses.
        tool = {"id": "call_make_report", "name": "bash", "target": "make-report.sh", "outcome": "ok", "summary": "report.pdf written", "output": "report.pdf written\n", "args": {"command": "./make-report.sh"}, "args_bytes": 26, "args_truncated": False, "output_bytes": 19, "output_truncated": False, "label": "Bash"}
        return media_reply(model, "call_make_report", tool, MEDIA_ERRORS, lead="The report is written; the shots and takes it refers to follow.")
    if "proposal p1" in user and proposal_answer(user):
        return proposal_answer(user) + "\n"
    if "e2e-proposal" in user:
        return proposal_reply()
    if "e2e-slow" in user:
        # Long enough that Stop is pressed while it streams; see SLOW_CHUNK_DELAY.
        return "Reading the notes page by page and summarising each one as it comes. " * 12 + "\n"
    if "e2e-stall" in user:
        fence = set_notice(model, "warn", "stall", "The provider has not answered for 90 s; the turn is parked until it does.", int(time.time() * 1000) - 2 * minute)
        return f"{fence}\n\nStill waiting on the provider. The turn stays parked until it answers.\n"
    if "e2e-turn-failed" in user:
        fence = set_notice(model, "error", "turn_failed", "The turn failed: the provider refused the request.", int(time.time() * 1000) - minute)
        return f"{fence}\n\n_The turn failed before any text came back._\n"
    if "e2e-resumed" in user:
        fence = set_notice(model, "info", "limit_resumed", "The limit lifted; the session resumed.")
        return f"{fence}\n\nBack under the limit. Continuing where the turn was parked.\n"
    # A turn with nothing readable in it: no tool fence and no card, or the message would have a
    # body to read and the client would have no reason to say the session had no reply.
    if "e2e-no-reply" in user:
        return ""

    if "e2e-diff-abs" in user:
        return abs_diff_reply()
    if "e2e-run-3" in user:
        # Three calls in a row with no prose between: a letibot turn's run, folded into one group
        # row by the same grouping a native chat's consecutive calls get.
        fences = []
        for index, part in enumerate(("cube", "ball", "cone")):
            fence = {
                "version": 2,
                "id": f"call_run_{index + 1}",
                "name": "mcp__cad__render_scad",
                "target": f"{part}.stl",
                "outcome": "ok",
                "summary": f"rendered {part}.stl",
                "output": f"rendered {part}.stl\n",
                "args": {"source": f"{part} 20 mm", "name": f"e2e-{part}"},
                "args_bytes": 48,
                "args_truncated": False,
                "output_bytes": 18,
                "output_truncated": False,
                "label": "Render CAD model",
            }
            fences.append(
                "\n".join([
                    "```letibot-tool",
                    json.dumps(fence),
                    "```",
                    FALLBACK_START,
                    f"> {fence['name']}: {fence['target']} - ok, {fence['summary']}",
                    FALLBACK_END,
                ])
            )
        return "\n".join(fences) + "\nThree parts rendered.\n"
    # The same turn, except the notice it leaves is all the session had to say.
    if "e2e-notice-only" in user:
        fence = set_notice(
            model, "warn", "context", "The context window is nearly full.", int(time.time() * 1000)
        )
        return f"{fence}\n"

    tool = "\n".join([
        "```letibot-tool",
        json.dumps(HEAD_TOOL),
        "```",
        "<!-- letibot:fallback:start -->",
        "> read: notes.txt - ok, 1| 412 passed",
        "<!-- letibot:fallback:end -->",
    ])
    if user in ("1", "2"):
        label = HEAD_CARD["options"][int(user) - 1]["label"]
        return f"Checked the notes.\n{tool}\nThe session continues with {label}."
    card = "\n".join([
        "```letibot-card",
        json.dumps(HEAD_CARD),
        "```",
        "<!-- letibot:fallback:start -->",
        f"**{HEAD_CARD['title']}**",
        HEAD_CARD["body"],
        f"_{HEAD_CARD['because']}_",
        "1. postgres",
        "2. sqlite",
        "",
        "Reply with an option number or its label, or reply in your own words.",
        "<!-- letibot:fallback:end -->",
    ])
    # Nothing follows the card: head-api ends the turn on it.
    return f"Reading the notes first.\n{tool}\nOne question before I go on.\n{card}"


# ------------------------------------------------------------------ head-api rooms

# The box's rooms, as the operator's seat sees them: every line said in each one, and which of them
# that seat has not read yet. `GET …/messages` moves no cursor; the live stream is the only thing
# that marks a line seen, which is what the coordinator does to the TUI's seat too.
# Reentrant: seeding a line stores its pictures under the same lock.
ROOMS_LOCK = threading.RLock()
HEAD_ROOMS = {}
# Rooms of another box: they are not this seat's to read, and the room says so with its own code.
HEAD_ROOM_FOREIGN = set()
# Every line said through any door, in order, so a spec can read what the stream carried.
HEAD_ROOM_SPOKEN = []
# The live seats `GET /rooms/who` lists, as the spec seeded them; None answers the 404 an older
# head-api gives for a route it does not have.
HEAD_ROOM_SEATS = []
HEAD_ROOM_WHO = True
# An older head-api reads `before` as nothing and answers the newest lines.
HEAD_ROOM_NO_BEFORE = False
# Where every dm lives, whichever room it was addressed from: the room reads it back by name.
DM_ROOM = "dm"
# The most `unread_since_read` counts: a badge past 99 reads the same.
UNREAD_SINCE_CAP = 100
# One queue per open `/rooms/events` connection. What a stream carries is marked *seen* for the
# seat, as the coordinator marks it; `unread` is the cursor's business and nothing here moves it.
ROOM_SUBSCRIBERS = []
# The seat a seeded line is said from: an outside seat, so the operator's own lines stand out.
HEAD_ROOM_SEAT = "writer@box2"
# No coordinator at this socket: every room route then answers the room's 503, naming it.
HEAD_ROOM_SOCKET = "/run/letibot/room.sock"
HEAD_ROOM_UNREACHABLE = False
# A room that answers a replayed request id: the post gets an older line's seq and nothing is said,
# as after a head-api restart reused its frame ids.
HEAD_ROOM_REPLAY = False
# A key head-api no longer knows (revoked, rotated): every /head/ route answers its own 401.
HEAD_KEY_REJECTED = False
HEAD_KEY_REJECTED_BODY = {
    "error": {"message": "the bearer token is not this server's", "type": "invalid_request_error"}
}
ROOM_KEEPALIVE_S = 15.0
ROOM_TEXT_CAP = 4000
# The `kind` words a post may name; any other word is refused before a frame is sent.
ROOM_POST_KINDS = ("post", "fyi", "ask", "blocker", "decision", "announce")
# A room is `host`, `dm` or `project/<key>`; the id may hold a slash, so it is the whole segment.
HEAD_ROOM_PATH = re.compile(r"^/head/v1/rooms/(.+)/messages$")
HEAD_ROOM_BLOB_PATH = re.compile(r"^/head/v1/rooms/blobs/([0-9a-f]{64})$")
# The coordinator's blob store: id -> (attachment row, bytes). A line names ids from here.
HEAD_ROOM_BLOBS = {}
ROOM_MAX_BLOB = 8 * 1024 * 1024
ROOM_MAX_ATTACHMENTS = 4
# Pins, reactions and search hang off a room the same way: the room id is everything before the tail.
HEAD_ROOM_TOOL_PATH = re.compile(r"^/head/v1/rooms/(.+)/(pins|reactions|search)$")
# The kinds a room line's refs may show a chat; the room's own (`say`, `nick`, `relays`) never leave.
ROOM_INTERNAL_REFS = ("say", "nick", "relays")
EMOJI_MAX_BYTES = 16
# The room's own refusals, so the sentences here are the room's words and not the mock's. The list,
# read and 201 goldens are shape references for the python suite: the answers below are built from
# the state, and `rooms-read.json` carries a `<ts>` placeholder that is not JSON.
ROOM_POST_STATUS, ROOM_POSTED = head_fixture_json("rooms-post-201.json")
ROOM_TOO_LONG_STATUS, ROOM_TOO_LONG = head_fixture_json("rooms-post-400-too-long.json")
ROOM_UNKNOWN_STATUS, ROOM_UNKNOWN = head_fixture_json("rooms-read-404.json")
ROOM_NOT_YOUR_ROOM = {
    "error": {"code": "not_your_room", "message": "that room belongs to another box"}
}
ROOM_UNREACHABLE = {
    "error": {"code": "room_unreachable", "message": f"no room coordinator at {HEAD_ROOM_SOCKET}"}
}


def room_too_long_message(byte_count):
    """The room's sentence for a line over its cap, with the count it would name."""
    return ROOM_TOO_LONG["error"]["message"].replace("4001", str(byte_count))


def room_unknown_message(room):
    """The room's sentence for a room this seat cannot see, naming the room it was asked for."""
    return ROOM_UNKNOWN["error"]["message"].replace("`nowhere`", f"`{room}`")


def head_room_row(room, marks=None):
    """One room as `GET /rooms` lists it: who is in it, where its seat stands, what a person calls
    it and when it last spoke. A room the chat sent a read mark for gets its count since the mark."""
    state = HEAD_ROOMS[room]
    lines = state["lines"]
    project = room.split("/", 1)[1] if room.startswith("project/") else ""
    row = {
        "room": room,
        "members": state["members"],
        "last_seq": state["next"] - 1,
        "unread": len(state["unread"]),
        "kind": "host" if room == "host" else "project",
        "project": project,
        "label": state.get("label", ""),
        "last_ts": lines[-1]["ts"] if lines else 0,
    }
    if state.get("archived_ms") is not None:
        row["archived_ms"] = state["archived_ms"]
    if marks is not None and room in marks:
        since = [line for line in lines if line["seq"] > marks[room] and line["author"] != "operator"]
        row["unread_since_read"] = min(len(since), UNREAD_SINCE_CAP)
        row["read_seq"] = marks[room]
    return row


def head_room_rows(marks=None):
    """Each room counts from the later of a `read=` mark and the mark this head keeps."""
    with ROOMS_LOCK:
        merged = dict(HEAD_READ_MARKS) if HEAD_KEEPS_MARKS else {}
        for room, seq in (marks or {}).items():
            merged[room] = max(seq, merged.get(room, seq))
        use = merged if (marks is not None or merged) else None
        return [head_room_row(room, use) for room in sorted(HEAD_ROOMS) if room != DM_ROOM]


def read_marks(query):
    """`read=<room>:<seq>,...` as head-api takes it: the room percent-encoded, split on the last colon.
    A pair that is not one is left out."""
    marks = {}
    for pair in ((query.get("read") or [""])[0]).split(","):
        room, sep, seq = pair.rpartition(":")
        if sep and room and seq.isdigit():
            marks[unquote(room)] = int(seq)
    return marks


def head_room_read(room, since=0, last=None, thread=None, before=None):
    """A room's lines, oldest first: those said after `since` and before `before`, the newest `last`
    of them, and one `thread` by its root `seq` when named. Reading marks nothing seen. With
    HEAD_ROOM_NO_BEFORE the mock is an older head-api that ignores `before`."""
    if HEAD_ROOM_NO_BEFORE:
        before = None
    with ROOMS_LOCK:
        state = HEAD_ROOMS.get(room)
        if state is None:
            return None
        rows = [
            line
            for line in state["lines"]
            if line["seq"] > since and (before is None or line["seq"] < before)
        ]
        if thread is not None:
            rows = [line for line in rows if line["seq"] == thread or line["thread"] == thread]
        if last is not None:
            rows = rows[-last:]
        return {
            "messages": [room_line_view(line) for line in rows],
            # The room's counter, not its last row: a DM said from here took a seq and left no row.
            "last_seq": state["next"] - 1,
        }


def room_reactions_view(line):
    """A line's reactions as head-api spells them: each emoji with who gave it and whether the
    operator did, in the order they were first given."""
    return [
        {"emoji": emoji, "count": len(by), "by": list(by), "mine": "operator" in by}
        for emoji, by in (line.get("_reactions") or {}).items()
        if by
    ]


def room_line_view(line):
    """One line in the read shape: the seven keys, its refs, and the reactions and pin when it has
    them - keys a line without them leaves out."""
    row = {k: v for k, v in line.items() if not k.startswith("_")}
    reactions = room_reactions_view(line)
    if reactions:
        row["reactions"] = reactions
    if line.get("_pinned"):
        row["pinned"] = dict(line["_pinned"])
    return row


def room_mark_event(room, line):
    """The `mark` event a pin or a reaction fans to every open stream, whoever made it: the line's
    whole pin and reactions, and the pinned line's words so a reader need not reread."""
    pinned = None
    if line.get("_pinned"):
        pinned = {
            **line["_pinned"],
            "author": line["author"],
            "ts": line["ts"],
            "text": line["text"],
        }
    return {
        "_event": "mark",
        "event": "mark",
        "room": room,
        "seq": line["seq"],
        "pinned": pinned,
        "reactions": room_reactions_view(line),
    }


def room_find_line(room, seq):
    state = HEAD_ROOMS.get(room)
    if state is None:
        return None
    return next((line for line in state["lines"] if line["seq"] == seq), None)


def room_no_message(room, seq):
    return 404, {"error": {"code": "no_message", "message": f"no line {seq} in `{room}`"}}


def head_room_pins(room):
    """The room's pinned lines, newest pin first, each with who pinned it and the line's words."""
    with ROOMS_LOCK:
        lines = [line for line in HEAD_ROOMS[room]["lines"] if line.get("_pinned")]
    pins = [
        {
            "seq": line["seq"],
            "by": line["_pinned"]["by"],
            "ms": line["_pinned"]["ms"],
            "author": line["author"],
            "ts": line["ts"],
            "text": line["text"],
            "say": line.get("say") or "post",
        }
        for line in lines
    ]
    # Two pins in one millisecond: the later line first, so the order never depends on timing.
    pins.sort(key=lambda pin: (pin["ms"], pin["seq"]), reverse=True)
    return 200, {"pins": pins}


def head_room_announcements():
    """Every pinned `announce` across the rooms, newest pin first: the banners a chat keeps up until
    the line is unpinned. An archived room holds none, and `dm` is not a room with banners."""
    out = []
    with ROOMS_LOCK:
        for room, state in HEAD_ROOMS.items():
            if room == DM_ROOM or state.get("archived_ms"):
                continue
            for line in state["lines"]:
                if line.get("_pinned") and line.get("say") == "announce":
                    out.append(
                        {
                            "room": room,
                            "seq": line["seq"],
                            "by": line["_pinned"]["by"],
                            "ms": line["_pinned"]["ms"],
                            "author": line["author"],
                            "ts": line["ts"],
                            "text": line["text"],
                        }
                    )
    out.sort(key=lambda row: row["ms"], reverse=True)
    return 200, {"announcements": out}


def head_room_fan(item):
    # A copy per stream: the writer pops `_event`, and a shared dict would lose it after the first.
    with ROOMS_LOCK:
        subscribers = list(ROOM_SUBSCRIBERS)
    for inbox in subscribers:
        inbox.put(dict(item))


PIN_CLOCK = {"ms": 0}


def head_room_pin(room, body):
    """Pin a line as the operator, or take the pin off: the pin is the room's, not a reader's."""
    seq = (body or {}).get("seq")
    if not isinstance(seq, int) or seq <= 0:
        return 400, {"error": {"code": "invalid_request", "message": "`seq` is the line to pin"}}
    on = (body or {}).get("on") is not False
    with ROOMS_LOCK:
        line = room_find_line(room, seq)
        if line is None:
            return room_no_message(room, seq)
        if on:
            # Two pins in one millisecond still have an order: newest pin first is the contract.
            PIN_CLOCK["ms"] = max(int(time.time() * 1000), PIN_CLOCK["ms"] + 1)
            line["_pinned"] = {"by": "operator", "ms": PIN_CLOCK["ms"]}
        else:
            line.pop("_pinned", None)
        event = room_mark_event(room, line)
    head_room_fan(event)
    return 200, {"room": room, "seq": seq, "pinned": on}


def head_room_react(room, body):
    """The operator's reaction on a line, added or taken back; the answer is the line's reactions."""
    seq = (body or {}).get("seq")
    emoji = (body or {}).get("emoji")
    if not isinstance(seq, int) or seq <= 0:
        return 400, {"error": {"code": "invalid_request", "message": "`seq` is the line to react to"}}
    if (
        not isinstance(emoji, str)
        or not emoji
        or len(emoji.encode("utf-8")) > EMOJI_MAX_BYTES
        or any(c.isspace() for c in emoji)
    ):
        return 400, {"error": {"code": "bad_emoji", "message": "an emoji is 1 to 16 bytes, no spaces"}}
    on = (body or {}).get("on") is not False
    with ROOMS_LOCK:
        line = room_find_line(room, seq)
        if line is None:
            return room_no_message(room, seq)
        reactions = line.setdefault("_reactions", {})
        by = reactions.setdefault(emoji, [])
        if on and "operator" not in by:
            by.append("operator")
        if not on and "operator" in by:
            by.remove("operator")
        if not by:
            reactions.pop(emoji, None)
        event = room_mark_event(room, line)
    head_room_fan(event)
    return 200, {"room": room, "seq": seq, "reactions": event["reactions"]}


def head_room_mark_from(body):
    """A pin or a reaction made by another seat (the TUI, a session, a peered box): the room's state
    changes and every open stream gets the `mark`, with no chat route in the way."""
    body = body or {}
    room = body.get("room") or "host"
    seq = body.get("seq")
    by = body.get("by") or HEAD_ROOM_SEAT
    with ROOMS_LOCK:
        line = room_find_line(room, seq) if isinstance(seq, int) else None
        if line is None:
            return room_no_message(room, seq)
        if "pin" in body:
            if body["pin"]:
                line["_pinned"] = {"by": by, "ms": int(time.time() * 1000)}
            else:
                line.pop("_pinned", None)
        react = body.get("react")
        if isinstance(react, dict) and isinstance(react.get("emoji"), str):
            reactions = line.setdefault("_reactions", {})
            given = reactions.setdefault(react["emoji"], [])
            on = react.get("on") is not False
            if on and by not in given:
                given.append(by)
            if not on and by in given:
                given.remove(by)
            if not given:
                reactions.pop(react["emoji"], None)
        event = room_mark_event(room, line)
    head_room_fan(event)
    return 200, {k: v for k, v in event.items() if k != "_event"}


def head_room_search(room, query):
    """The room's lines whose text holds `q`, newest first, the newest `last` of them."""
    q = ((query.get("q") or [""])[0]).strip()
    if not q:
        return 400, {"error": {"code": "invalid_query", "message": "`q` is the text to look for"}}
    last = room_int(query, "last") or 50
    with ROOMS_LOCK:
        state = HEAD_ROOMS[room]
        hits = [room_line_view(line) for line in state["lines"] if q.lower() in line["text"].lower()]
        last_seq = state["next"] - 1
    hits.reverse()
    return 200, {"messages": hits[:last], "last_seq": last_seq}


def head_room_say(
    room,
    text,
    author=HEAD_ROOM_SEAT,
    kind="session",
    to=None,
    thread=None,
    unread=True,
    attachments=None,
    refs=None,
    say="post",
):
    """Say one line in a room and carry it to every open stream. The room's own seat is the author's,
    so a line posted through the API is authored `operator` and a seeded one is not."""
    with ROOMS_LOCK:
        state = HEAD_ROOMS.setdefault(room, new_room_state())
        # The room's own counter: monotonic, so a seq a DM took is never handed to another line.
        seq = state["next"]
        state["next"] = seq + 1
        row = {
            "seq": seq,
            "ts": int(time.time()),
            "room": room,
            "say": say if say in ROOM_POST_KINDS else "post",
            "author": author,
            "kind": kind,
            "to": to,
            "thread": thread,
            "text": text,
            "refs": [r for r in refs or [] if r.get("kind") not in ROOM_INTERNAL_REFS],
        }
        if attachments:
            row["attachments"] = list(attachments)
        state["lines"].append(row)
        if unread:
            state["unread"].add(seq)
        HEAD_ROOM_SPOKEN.append(dict(row, room=room))
        subscribers = list(ROOM_SUBSCRIBERS)
    for item in subscribers:
        # The room never hands an author their own words back, so a line said through the API is
        # fanned to every open stream by hand - the seat that said it included.
        item.put(dict(row))
    return row


def picture_mime(data):
    """The type of these bytes by magic number, as head-api reads it; None is not a picture."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"GIF87a") or data.startswith(b"GIF89a"):
        return "image/gif"
    if len(data) >= 12 and data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def picture_size(mime, data):
    """Width and height the store reads out of a PNG's header; other kinds say nothing."""
    if mime == "image/png" and len(data) >= 24:
        return struct.unpack(">II", data[16:24])
    return None, None


def room_text_mime(data, name):
    """Text a room line carries, as head-api reads it: a text name, UTF-8 bytes, no NUL."""
    if not re.search(r"\.(txt|text|log)$", name or "", re.IGNORECASE) or b"\0" in data:
        return None
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return None
    return "text/plain"


def head_room_put_blob(data, name):
    """Store one picture or text file under the sha256 of its bytes and answer what a line names."""
    if not data:
        return 400, {"error": {"code": "empty_body", "message": "an upload needs a body"}}
    if len(data) > ROOM_MAX_BLOB:
        return 413, {"error": {"code": "blob_too_large", "message": f"at most {ROOM_MAX_BLOB} bytes"}}
    mime = picture_mime(data) or room_text_mime(data, name)
    if mime is None:
        return 415, {
            "error": {
                "code": "bad_mime",
                "message": "a room line carries pictures (png, jpeg, gif or webp) or text named .txt",
            }
        }
    blob_id = hashlib.sha256(data).hexdigest()
    w, h = picture_size(mime, data)
    row = {"id": blob_id, "mime": mime, "name": name or "picture", "bytes": len(data)}
    if w is not None:
        row["w"], row["h"] = w, h
    with ROOMS_LOCK:
        HEAD_ROOM_BLOBS[blob_id] = (row, data)
    return 201, row


def head_room_attachments(value):
    """A body's `attachments` as `(row, alt)` pairs from the store, or the room's refusal."""
    if value is None:
        return [], None
    if not isinstance(value, list):
        return None, (400, {"error": {"code": "invalid_request", "message": "`attachments` is an array of blob ids"}})
    if len(value) > ROOM_MAX_ATTACHMENTS:
        return None, (400, {"error": {"code": "invalid_request", "message": "a line carries at most 4 attachments"}})
    out = []
    for item in value:
        blob_id = item if isinstance(item, str) else (item or {}).get("id")
        alt = (item.get("name") if isinstance(item, dict) else None) or "picture"
        with ROOMS_LOCK:
            stored = HEAD_ROOM_BLOBS.get(blob_id)
        if stored is None:
            return None, (
                404,
                {"error": {"code": "unknown_blob", "message": f"there is no blob `{blob_id}` in this room's store"}},
            )
        out.append((stored[0], re.sub(r"[\[\]()\n]", "", alt)))
    return out, None


def seed_pictures(pictures):
    """Seeded lines name pictures by size and colour, each a real PNG in the store; an entry with
    `text` is a text file under its name."""
    rows = []
    for at, picture in enumerate(pictures or []):
        w = int(picture.get("w") or 320)
        h = int(picture.get("h") or 240)
        name = picture.get("name") or f"picture-{at}.png"
        if isinstance(picture.get("text"), str):
            # A text file a line carries (a page the browser extension sent), stored as uploaded.
            _, row = head_room_put_blob(picture["text"].encode(), name)
        else:
            _, row = head_room_put_blob(png(w, h, tuple(picture.get("rgb") or colour_for(name))), name)
        rows.append(row)
    return rows


# The read marks head-api keeps for the key (one key in the mock), and whether this head has them.
HEAD_READ_MARKS = {}
HEAD_KEEPS_MARKS = True
# What `GET /attention` lists besides each session's open cards: blockers, board rows, external
# waits and notices, as the spec seeded them. `off` answers the 404 of a head without the list.
HEAD_ATTENTION = {"items": []}
HEAD_ATTENTION_ON = True


def blocker_answered(item):
    """A seeded blocker leaves the list once an operator line answers in its thread, as head-api's."""
    state = HEAD_ROOMS.get(item.get("room") or "")
    if item.get("kind") != "blocker" or state is None:
        return False
    return any(
        line["author"] == "operator" and line["thread"] == item.get("seq") for line in state["lines"]
    )


def head_attention():
    """Every open card of every session, then the seeded items, oldest first, as head-api lists them."""
    items = []
    with CARDS_LOCK:
        for model, cards in HEAD_CARDS.items():
            for card in cards:
                items.append(
                    {
                        "kind": "card",
                        "id": f"card:{card.get('req_id')}",
                        "since_ms": int(card.get("created_ms") or 0),
                        "title": card.get("title") or "",
                        "body": card.get("body") or "",
                        "session": model,
                        "model": model,
                        "from": card.get("seat") or model.split("@")[0],
                        "answer": "card",
                        "card": card,
                    }
                )
    with ROOMS_LOCK:
        items.extend(dict(item) for item in HEAD_ATTENTION["items"] if not blocker_answered(item))
    items.sort(key=lambda item: (item.get("since_ms") or 0, item.get("id") or ""))
    return {"items": items, "errors": [], "box": "staging", "as_of_ms": int(time.time() * 1000)}


def seed_head_attention(payload):
    """The spec seeds the non-card items and whether this head has the list and keeps marks."""
    global HEAD_ATTENTION_ON, HEAD_KEEPS_MARKS
    with ROOMS_LOCK:
        HEAD_ATTENTION["items"] = [i for i in (payload or {}).get("items") or [] if isinstance(i, dict)]
        HEAD_ATTENTION_ON = not (payload or {}).get("off")
        HEAD_KEEPS_MARKS = not (payload or {}).get("no_marks")
        if (payload or {}).get("reset_marks"):
            HEAD_READ_MARKS.clear()
        return {"items": list(HEAD_ATTENTION["items"])}


def advance_head_marks(body):
    marks = (body or {}).get("marks")
    if not isinstance(marks, dict):
        return 400, {"error": {"code": "invalid_request", "message": "`marks` must be an object"}}
    with ROOMS_LOCK:
        for key, seq in marks.items():
            if isinstance(seq, int) and seq >= 0 and HEAD_READ_MARKS.get(key, -1) < seq:
                HEAD_READ_MARKS[key] = seq
        return 200, {"marks": dict(HEAD_READ_MARKS)}


def new_room_state(members=3):
    return {"members": members, "lines": [], "unread": set(), "next": 1}


def seed_head_rooms(payload):
    """The spec seeds the rooms it wants to read: the rooms, their members and their lines, the
    live seats `who` lists, and whether this head has `who` at all."""
    global HEAD_ROOM_UNREACHABLE, HEAD_ROOM_WHO, HEAD_ROOM_NO_BEFORE
    with ROOMS_LOCK:
        HEAD_ROOMS.clear()
        HEAD_ROOM_FOREIGN.clear()
        HEAD_ROOM_SPOKEN.clear()
        HEAD_ROOM_SEATS.clear()
        HEAD_ROOM_BLOBS.clear()
        # New rooms, new seqs: a mark kept for the old ones would read their lines as read.
        HEAD_READ_MARKS.clear()
        HEAD_ROOMS[DM_ROOM] = new_room_state()
        HEAD_ROOM_UNREACHABLE = bool((payload or {}).get("unreachable"))
        HEAD_ROOM_WHO = not (payload or {}).get("no_who")
        HEAD_ROOM_NO_BEFORE = bool((payload or {}).get("no_before"))
        for seat in (payload or {}).get("seats") or []:
            if isinstance(seat, dict) and seat.get("name"):
                HEAD_ROOM_SEATS.append(head_seat_row(seat))
        # `children_count` is the head counting the sessions of the store; here the seeded roster is
        # the store, so a parent's badge is the rows that name it and a spec need not count them.
        counted = {}
        for row in HEAD_ROOM_SEATS:
            parent = row.get("parent")
            if parent:
                counted[parent] = counted.get(parent, 0) + 1
        for row in HEAD_ROOM_SEATS:
            row.setdefault("children_count", counted.get(row.get("id") or "", 0))
        for room in (payload or {}).get("foreign") or []:
            HEAD_ROOM_FOREIGN.add(room)
        for entry in (payload or {}).get("rooms") or []:
            name = entry.get("room")
            if not isinstance(name, str) or not name:
                continue
            state = new_room_state(int(entry.get("members", 3)))
            if isinstance(entry.get("label"), str):
                state["label"] = entry["label"]
            if isinstance(entry.get("archived_ms"), int):
                state["archived_ms"] = entry["archived_ms"]
            HEAD_ROOMS[name] = state
            for line in entry.get("lines") or []:
                seq = state["next"]
                state["next"] = seq + 1
                row = {
                    "seq": seq,
                    "ts": int(line.get("ts") or time.time()),
                    "room": name,
                    "say": line.get("say") if line.get("say") in ROOM_POST_KINDS else "post",
                    "author": line.get("author") or HEAD_ROOM_SEAT,
                    "kind": line.get("kind") or "session",
                    "to": line.get("to"),
                    "thread": line.get("thread"),
                    "text": line.get("text") or "",
                    "refs": [
                        r for r in line.get("refs") or [] if r.get("kind") not in ROOM_INTERNAL_REFS
                    ],
                }
                # A newer head's keys, passed through when the spec names them.
                for key in ("say", "refs"):
                    if key in line:
                        row[key] = line[key]
                pictures = seed_pictures(line.get("pictures"))
                if pictures:
                    row["attachments"] = pictures
                    refs = "\n".join(f"![{p['name']}](blob:{p['id']})" for p in pictures)
                    row["text"] = f"{row['text']}\n{refs}".strip()
                # What a line carries beyond the read keys, as head-api adds them: the reactions on
                # it (by who gave each) and its pin.
                if isinstance(line.get("reactions"), dict):
                    row["_reactions"] = {e: list(by) for e, by in line["reactions"].items() if by}
                if isinstance(line.get("pinned"), dict):
                    row["_pinned"] = dict(line["pinned"])
                state["lines"].append(row)
                if line.get("unread", True):
                    state["unread"].add(seq)
                HEAD_ROOM_SPOKEN.append(dict(row, room=name))
        return {"rooms": [head_room_row(room) for room in sorted(HEAD_ROOMS) if room != DM_ROOM]}


def head_seat_row(seat):
    """One live seat as `who` lists it; `name` is the handle a dm's `to` takes."""
    name = seat["name"]
    box = seat.get("box") or (name.rsplit("@", 1)[1] if "@" in name else "")
    return {
        "name": name,
        "id": seat.get("id") or f"{box}/{name.split('@')[0]}",
        "seat_id": seat.get("seat_id") or f"{box}/{name.split('@')[0]}",
        "kind": seat.get("kind") or "session",
        "connected": seat.get("connected", True),
        "project": seat.get("project") or "",
        "label": seat.get("label") or "",
        "doing": seat.get("doing") or "",
        "box": box,
        **seat_fold_keys(seat),
        **seat_capability(seat),
    }


def seat_fold_keys(seat):
    """The verdicts the coordinator derives once and every listing folds by: its own machinery, a
    seat nobody has heard from for a day, a session a seat started as a package, and the tree's two
    keys. A seat seeded without them is an older head's row, which folded nothing and said nothing."""
    out = {}
    for key in ("infra", "gone", "package"):
        if isinstance(seat.get(key), bool):
            out[key] = seat[key]
    if isinstance(seat.get("children_count"), int):
        out["children_count"] = seat["children_count"]
    parent = seat.get("parent")
    if isinstance(parent, str) and parent != "":
        out["parent"] = parent
    return out


# The capability keys a seat row carries when head-api derived them, passed through as seeded.
SEAT_CAPABILITY_KEYS = ("state", "can_act", "says", "until_ms", "error", "waiting_on", "at_wall", "ctx")


def seat_capability(seat):
    """What the coordinator derived about whether a seat can act. `until_ms_in` seeds a rate limit
    that lifts that many ms after the request, so a chip's time left is stable across runs."""
    out = {key: seat[key] for key in SEAT_CAPABILITY_KEYS if key in seat}
    if isinstance(seat.get("until_ms_in"), int):
        out["until_ms"] = int(time.time() * 1000) + seat["until_ms_in"]
    return out


def head_room_refusal(room):
    """What the room answers a read of a room this seat may not see: its own code and sentence."""
    with ROOMS_LOCK:
        known = room in HEAD_ROOMS
        foreign = room in HEAD_ROOM_FOREIGN
    if HEAD_ROOM_UNREACHABLE:
        return 503, ROOM_UNREACHABLE
    if foreign:
        return 404, ROOM_NOT_YOUR_ROOM
    if not known:
        return ROOM_UNKNOWN_STATUS, {"error": {"code": "unknown_chat_room", "message": room_unknown_message(room)}}
    return None


def head_room_post(room, body):
    """Say the line, or answer the room's own refusal for it. The author is `operator`: head-api's
    seat is the operator's own, so no body field names another."""
    refusal = head_room_refusal(room)
    if refusal is not None:
        return refusal
    if HEAD_ROOM_REPLAY:
        with ROOMS_LOCK:
            lines = HEAD_ROOMS.get(room, {}).get("lines") or []
            older = lines[-1]["seq"] if lines else 1
        return ROOM_POST_STATUS, {"seq": older}
    text = (body or {}).get("text")
    text = text if isinstance(text, str) else ""
    pictures, refused = head_room_attachments((body or {}).get("attachments"))
    if refused is not None:
        return refused
    if not text.strip() and not pictures:
        return 400, {"error": {"code": "invalid_request", "message": "`text` is required: the line to say in the room"}}
    # Seats read the words, so each picture is named in them too, as head-api writes it.
    for row_, alt in pictures:
        if f"blob:{row_['id']}" not in text:
            text = f"{text}\n![{alt}](blob:{row_['id']})"
    text = text.strip()
    attachments = [row_ for row_, _ in pictures]
    byte_count = len(text.encode("utf-8"))
    if byte_count > ROOM_TEXT_CAP:
        return (
            ROOM_TOO_LONG_STATUS,
            {"error": {"code": "chat_too_long", "message": room_too_long_message(byte_count)}},
        )
    kind = (body or {}).get("kind") or "post"
    if kind not in ROOM_POST_KINDS:
        return (
            400,
            {
                "error": {
                    "code": "invalid_kind",
                    "message": f"`{kind}` is not a kind: {', '.join(ROOM_POST_KINDS)}",
                }
            },
        )
    thread = (body or {}).get("thread")
    to = (body or {}).get("to")
    to = to if isinstance(to, str) and to else None
    row = head_room_say(
        room,
        text,
        author="operator",
        kind="operator",
        to=to,
        thread=thread if isinstance(thread, int) else None,
        # The seat that said a line has seen it, whatever else it has not read.
        unread=False,
        attachments=attachments,
        say=kind,
    )
    if to is not None and room != DM_ROOM:
        # A `to` is a DM, not a line in the room it was addressed from: it moves to the dm room, and
        # the seq it took in this room stands.
        with ROOMS_LOCK:
            HEAD_ROOMS[room]["lines"].remove(row)
            HEAD_ROOM_SPOKEN.remove(dict(row, room=room))
        head_room_say(
            DM_ROOM,
            text,
            author="operator",
            kind="operator",
            to=to,
            unread=False,
            attachments=attachments,
            say=kind,
        )
    return ROOM_POST_STATUS, {"seq": row["seq"]}


def room_int(query, name):
    """One whole number of a query, or None when the query names none."""
    raw = (query.get(name) or [""])[0]
    return int(raw) if raw.isdigit() else None


# ---------------------------------------------------------------- head-api seats (R734)

# The coordinator's roster across boxes, each local seat's board and the operator's DM thread with
# it, as a spec seeds them. A board on another box is absent from the map: its `open_rows` is null
# rather than an empty board this store did not read.
SEATS_LOCK = threading.Lock()
HEAD_SEATS = []
HEAD_SEAT_BOARDS = {}
# When each board was last written, as head-api's `updated_ms` says it (Claude Code seats only).
HEAD_SEAT_UPDATED = {}
HEAD_SEAT_MESSAGES = {}
HEAD_SEAT_NEXT_SEQ = {}
# Every answer and move the seat board routes took, so a spec can tell an act from typed text.
HEAD_SEAT_ANSWERS = []
HEAD_SEAT_MOVES = []
SEAT_SUBSCRIBERS = []
HEAD_SEAT_UNREACHABLE = False
SEAT_KEEPALIVE_S = 15.0
SEAT_CC = "box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab"
SEAT_SESSION = "box2/s-head-seats"
HEAD_SEAT_PATH = re.compile(r"^/head/v1/seats/(.+)/(todos|messages)$")
HEAD_SEAT_ANSWER_PATH = re.compile(r"^/head/v1/seats/(.+)/todos/answer$")
SEAT_TODO_STATES = ("pending", "in_progress", "completed", "postponed", "cancelled")


def seat_todo(content, status="pending", by="model", needs=None):
    return {"content": content, "status": status, "by": by, "when": None, "needs": needs or []}


def head_seat_default():
    return [
        {
            "id": SEAT_CC,
            "name": "cc@box2",
            "kind": "cc-seat",
            "box": "box2",
            "live": True,
            "who": "cc@box2 \u00b7 reviewing the routes",
            "last_activity_ms": None,
        },
        {
            "id": SEAT_SESSION,
            "name": "sess@box2",
            "kind": "session",
            "box": "box2",
            "live": True,
            "who": "sess@box2 \u00b7 shipping the seats",
            "last_activity_ms": 1766412345000,
        },
    ]


def reset_head_seats():
    with SEATS_LOCK:
        HEAD_SEAT_ANSWERS.clear()
        HEAD_SEAT_MOVES.clear()
        HEAD_SEATS[:] = head_seat_default()
        HEAD_SEAT_BOARDS.clear()
        HEAD_SEAT_BOARDS[SEAT_CC] = [seat_todo("review the routes", "pending", "operator")]
        HEAD_SEAT_BOARDS[SEAT_SESSION] = [seat_todo("ship the seats list", "in_progress", "model")]
        HEAD_SEAT_UPDATED.clear()
        HEAD_SEAT_UPDATED[SEAT_CC] = int(time.time() * 1000)
        HEAD_SEAT_MESSAGES.clear()
        HEAD_SEAT_MESSAGES[SEAT_CC] = []
        HEAD_SEAT_MESSAGES[SEAT_SESSION] = []
        HEAD_SEAT_NEXT_SEQ.clear()
        HEAD_SEAT_NEXT_SEQ[SEAT_CC] = 1
        HEAD_SEAT_NEXT_SEQ[SEAT_SESSION] = 1


reset_head_seats()


def seat_is_open(row):
    return row.get("status") not in ("completed", "cancelled")


def seat_find(seat_id):
    """The seat a path names: by its id or by its printed handle."""
    with SEATS_LOCK:
        for seat in HEAD_SEATS:
            if seat["id"] == seat_id or seat["name"] == seat_id:
                return dict(seat)
    return None


def seat_row_view(seat):
    """One seat as `GET /v1/seats` spells it: the open rows only, or `None` when elsewhere."""
    with SEATS_LOCK:
        rows = HEAD_SEAT_BOARDS.get(seat["id"])
    if rows is None:
        open_rows = None
    else:
        open_rows = [dict(r) for r in rows if seat_is_open(r)]
    row = {
        "id": seat["id"],
        "name": seat["name"],
        "kind": seat["kind"],
        "box": seat["box"],
        "live": seat["live"],
        "who": seat["who"],
        "open_rows": open_rows,
        "last_activity_ms": seat.get("last_activity_ms"),
    }
    if open_rows is not None and seat_board_updated(seat) is not None:
        row["updated_ms"] = seat_board_updated(seat)
    if seat.get("subagent"):
        row["subagent"] = True
    row.update(seat_capability(seat))
    return row


def head_seat_rows(all_seats=False):
    with SEATS_LOCK:
        seats = [s for s in HEAD_SEATS if all_seats or not s.get("subagent")]
    return [seat_row_view(seat) for seat in sorted(seats, key=lambda s: (s["box"], s["name"]))]


def seat_error(status, code, message):
    return status, {"error": {"code": code, "message": message}}


def seat_no_seat(seat_id):
    return seat_error(
        404,
        "no_seat",
        f"no seat `{seat_id}`; `GET /v1/seats` lists the seats the coordinator knows",
    )


def head_seat_todos(seat_id, all_rows=False):
    seat = seat_find(seat_id)
    if seat is None:
        return seat_no_seat(seat_id)
    with SEATS_LOCK:
        rows = HEAD_SEAT_BOARDS.get(seat["id"])
    if rows is None:
        return seat_error(
            404,
            "no_board",
            f"the board of `{seat_id}` is on `{seat['box']}`; this store holds none for it",
        )
    chosen = rows if all_rows else [r for r in rows if seat_is_open(r)]
    return 200, {
        "seat": seat["id"],
        "rows": [dict(r) for r in chosen],
        "updated_ms": seat_board_updated(seat),
    }


def head_seat_read(seat_id, since=0, last=None):
    seat = seat_find(seat_id)
    if seat is None:
        return seat_no_seat(seat_id)
    with SEATS_LOCK:
        rows = [dict(m) for m in HEAD_SEAT_MESSAGES.get(seat["id"], []) if m["seq"] > since]
        if last is not None:
            rows = rows[-last:]
        next_seq = HEAD_SEAT_NEXT_SEQ.get(seat["id"], 1)
    return 200, {"messages": rows, "last_seq": next_seq - 1}


def seat_board_updated(seat):
    """head-api's `updated_ms`: a Claude Code seat's board write time; None for a session."""
    if seat.get("kind") != "cc-seat":
        return None
    return HEAD_SEAT_UPDATED.get(seat["id"])


def seat_fan(event_type, row):
    with SEATS_LOCK:
        if event_type == "board" and row.get("seat"):
            HEAD_SEAT_UPDATED[row["seat"]] = int(time.time() * 1000)
        subscribers = list(SEAT_SUBSCRIBERS)
    for item in subscribers:
        item.put((event_type, dict(row)))


def head_seat_say(seat_id, text, author="operator", kind="operator", fan=True):
    """One DM in the thread; a line said through the route is the operator's own voice."""
    seat = seat_find(seat_id)
    if seat is None:
        return seat_no_seat(seat_id)
    with SEATS_LOCK:
        state = HEAD_SEAT_MESSAGES.setdefault(seat["id"], [])
        seq = HEAD_SEAT_NEXT_SEQ.get(seat["id"], 1)
        HEAD_SEAT_NEXT_SEQ[seat["id"]] = seq + 1
        to = "operator" if author != "operator" else seat["name"]
        row = {
            "seq": seq,
            "ts": int(time.time()),
            "room": "dm",
            "author": author,
            "kind": kind,
            "to": to,
            "thread": None,
            "text": text,
        }
        state.append({k: v for k, v in row.items() if k != "room"})
    if fan:
        seat_fan("message", row)
    return 201, {"seq": seq}


def head_seat_file(seat_id, body):
    """File one row on a seat's board as the operator. With `room` and `seq` the row names the line
    and the operator answers in that line's thread with a ref to the row, so each links the other."""
    seat = seat_find(seat_id)
    if seat is None:
        return seat_no_seat(seat_id)
    body = body or {}
    content = body.get("content")
    if not isinstance(content, str) or not content.strip():
        return seat_error(400, "no_content", "`content` is the row's words")
    content = content.strip()
    room = body.get("room")
    seq = body.get("seq")
    linked = isinstance(room, str) and room and isinstance(seq, int)
    if linked:
        refusal = head_room_refusal(room)
        if refusal is not None:
            return refusal
        content = f"{content} (from {room}#{seq})"
    with SEATS_LOCK:
        rows = HEAD_SEAT_BOARDS.get(seat["id"])
        if rows is None:
            return seat_error(
                404,
                "no_board",
                f"the board of `{seat_id}` is on `{seat['box']}`; this store holds none for it",
            )
        if any(r["content"] == content for r in rows):
            return seat_error(
                409,
                "already_there",
                "the board already holds a row with those exact words: its words are its key",
            )
        rows.append(seat_todo(content, "pending", "operator"))
        board = [dict(r) for r in rows]
    seat_fan("board", {"seat": seat["id"], "rows": [r for r in board if seat_is_open(r)]})
    line_seq = None
    if linked:
        said = head_room_say(
            room,
            f"filed on {seat['name']}'s board: {body['content'].strip()}",
            author="operator",
            kind="operator",
            thread=seq,
            unread=False,
            refs=[{"kind": "todo", "id": f"{seat['id']}#{content}"}],
        )
        line_seq = said["seq"]
    return 201, {"seat": seat["id"], "content": content, "line_seq": line_seq}


def head_seat_board_set(seat_id, rows, fan=True):
    seat = seat_find(seat_id)
    if seat is None:
        return seat_no_seat(seat_id)
    with SEATS_LOCK:
        HEAD_SEAT_BOARDS[seat["id"]] = [dict(r) for r in rows]
        HEAD_SEAT_UPDATED[seat["id"]] = int(time.time() * 1000)
    if fan:
        open_rows = [dict(r) for r in rows if seat_is_open(r)]
        seat_fan("board", {"seat": seat["id"], "rows": open_rows})
    return 200, {"seat": seat["id"], "rows": [dict(r) for r in rows]}


def seat_answer_of(body):
    """head-api's `answer_of`: (content, question, answer) or the 400 it refuses the body with."""
    bad = lambda why: seat_error(400, "invalid_request", why)
    if not isinstance(body, dict):
        return None, bad(
            'the body must be a JSON object, e.g. {"content":"deploy","question":"which '
            'database?","choice":1}'
        )
    content = (body.get("content") or "").strip() if isinstance(body.get("content"), str) else ""
    if not content:
        return None, bad("`content` is required: the row's exact words")
    question = (body.get("question") or "").strip() if isinstance(body.get("question"), str) else ""
    if not question:
        return None, bad(
            "`question` is required: the question the row waits on, as its `needs` spell it"
        )
    choice = body.get("choice")
    if choice is not None:
        if isinstance(choice, bool) or not isinstance(choice, int) or choice < 1:
            return None, bad("`choice` is a number from 1: the option's place in the question's list")
        choice -= 1
    text = body.get("text").strip() if isinstance(body.get("text"), str) else ""
    note = body.get("note").strip() if isinstance(body.get("note"), str) else ""
    abstain = body.get("abstain") is True
    if abstain:
        if choice is not None or text or note:
            return None, bad("`abstain` stands alone: it carries no `choice`, `note` or `text`")
        return (content, question, {"abstain": True}), None
    if choice is not None:
        if text:
            return None, bad("send `choice` or `text`, not both")
        return (content, question, {"choice": choice, "note": note}), None
    if text:
        if note:
            return None, bad(
                "`note` qualifies a `choice`: send a choice with a note, or text on its own"
            )
        return (content, question, {"text": text}), None
    return None, bad("`choice`, `text` or `abstain` is required: the answer itself")


def seat_reply_words(options, answer):
    """`operator_ask::reply_words`: the words the row keeps and the model is told."""
    if answer.get("abstain"):
        return "the operator abstained \u2014 they will not decide this one"
    if "choice" in answer:
        chosen = options[answer["choice"]]
        if answer.get("note"):
            return f'the operator chose "{chosen}" (note: {answer["note"]})'
        return f'the operator chose "{chosen}"'
    return f'the operator wrote: "{answer["text"]}"'


def head_seat_answer(seat_id, body):
    """`POST /v1/seats/{id}/todos/answer`: the act on a row that answers its question, settled on
    the board as head-api's `settle_rows` does, and the board said as `event: board`."""
    parsed, refusal = seat_answer_of(body)
    if refusal is not None:
        return refusal
    content, question, answer = parsed
    seat = seat_find(seat_id)
    if seat is None:
        return seat_no_seat(seat_id)
    with SEATS_LOCK:
        rows = HEAD_SEAT_BOARDS.get(seat["id"])
        if rows is None:
            return seat_error(
                404,
                "no_board",
                f"the board of `{seat_id}` is on `{seat['box']}`; this store holds none for it",
            )
        row = next((r for r in rows if r["content"].strip() == content), None)
        if row is None:
            return seat_error(
                404,
                "no_row",
                "the board holds no row with those exact words: `GET \u2026/todos` lists the ones "
                f"it does (`{content}`)",
            )
        needs = row.setdefault("needs", [])
        for need in needs:
            if need.get("kind") == "answered" and (need.get("question") or "").strip() == question:
                return 200, {
                    "seat": seat["id"],
                    "content": content,
                    "question": question,
                    "answered": True,
                    "already": True,
                    "reply": need.get("reply") or "",
                }
        index = next(
            (
                i
                for i, need in enumerate(needs)
                if need.get("kind") == "operator"
                and (need.get("question") or "").strip() == question
            ),
            None,
        )
        if index is None:
            return seat_error(
                409,
                "no_question",
                f"`{content}` is not waiting on that question any more - the model may have worked "
                f"it out and taken the wait off, or asked a different one (`{question}`)",
            )
        options = needs[index].get("options") or []
        if "choice" in answer and answer["choice"] >= len(options):
            return seat_error(
                400,
                "invalid_answer",
                f"the answer chose option {answer['choice']} and {len(options)} option(s) were "
                "offered; the question is still open",
            )
        reply = seat_reply_words(options, answer)
        needs[index] = {"kind": "answered", "question": question, "reply": reply, "ask": None}
        HEAD_SEAT_ANSWERS.append({"seat": seat["id"], "content": content, "question": question, "reply": reply})
        open_rows = [dict(r) for r in rows if seat_is_open(r)]
    seat_fan("board", {"seat": seat["id"], "rows": open_rows})
    return 200, {
        "seat": seat["id"],
        "content": content,
        "question": question,
        "answered": True,
        "already": False,
        "reply": reply,
    }


def head_seat_move(seat_id, body):
    """`PATCH /v1/seats/{id}/todos`: the state of one of the operator's own rows. 202, because
    head-api queues the write and `GET …/todos` is where it is read back."""
    body = body if isinstance(body, dict) else {}
    raw = body.get("content")
    if not isinstance(raw, str):
        return seat_error(400, "no_content", "the body names no `content`: a row is its words")
    content = raw.strip()
    if not content:
        return seat_error(400, "no_content", "`content` is empty: a row of no words is no row")
    status = body.get("status")
    if status is None:
        status = "pending"
    if not isinstance(status, str) or status.strip() not in SEAT_TODO_STATES:
        return seat_error(
            400,
            "bad_status",
            f"`{status}` is not a state the board keeps: pending, in_progress, completed, "
            "postponed, cancelled",
        )
    status = status.strip()
    seat = seat_find(seat_id)
    if seat is None:
        return seat_no_seat(seat_id)
    with SEATS_LOCK:
        rows = HEAD_SEAT_BOARDS.get(seat["id"])
        if rows is None:
            return seat_error(
                404,
                "no_board",
                f"the board of `{seat_id}` is on `{seat['box']}`; this store holds none for it",
            )
        row = next((r for r in rows if r["content"].strip() == content), None)
        if row is None:
            return seat_error(
                404,
                "no_row",
                "the board holds no row with those exact words: `GET \u2026/todos` lists the ones "
                f"it does (`{content}`)",
            )
        # head-api's one door on a model's row, on a Claude Code seat: set it aside, or put it back.
        aside = seat.get("kind") == "cc-seat" and (
            (status == "postponed" and row.get("status") not in ("completed", "cancelled"))
            or (status == "pending" and row.get("status") == "postponed")
        )
        if row.get("by") != "operator" and not aside:
            return seat_error(
                403,
                "not_yours",
                f"that row was written by `{row.get('by') or 'model'}`: only a row "
                '`by: "operator"` is moved from here',
            )
        changed = row.get("status") != status
        row["status"] = status
        HEAD_SEAT_MOVES.append({"seat": seat["id"], "content": content, "status": status})
        open_rows = [dict(r) for r in rows if seat_is_open(r)]
    if changed:
        seat_fan("board", {"seat": seat["id"], "rows": open_rows})
    return 202, {
        "accepted": True,
        "changed": changed,
        "seat": seat["id"],
        "content": content,
        "status": status,
        "by": "operator",
    }


def seed_head_seats(payload):
    """The spec seeds the roster, each local board and each DM thread, as head-api holds them."""
    global HEAD_SEAT_UNREACHABLE
    payload = payload or {}
    with SEATS_LOCK:
        HEAD_SEATS.clear()
        HEAD_SEAT_BOARDS.clear()
        HEAD_SEAT_MESSAGES.clear()
        HEAD_SEAT_NEXT_SEQ.clear()
        HEAD_SEAT_ANSWERS.clear()
        HEAD_SEAT_MOVES.clear()
        HEAD_SEAT_UNREACHABLE = bool(payload.get("unreachable"))
        for entry in payload.get("seats") or []:
            seat_id = entry.get("id")
            if not isinstance(seat_id, str) or not seat_id:
                continue
            seat = {
                "id": seat_id,
                "name": entry.get("name") or seat_id,
                "kind": entry.get("kind") or "session",
                "box": entry.get("box") or seat_id.split("/")[0],
                "live": bool(entry.get("live", True)),
                "who": entry.get("who") or entry.get("name") or seat_id,
                "last_activity_ms": entry.get("last_activity_ms"),
            }
            if entry.get("subagent"):
                seat["subagent"] = True
            for key in SEAT_CAPABILITY_KEYS + ("until_ms_in",):
                if key in entry:
                    seat[key] = entry[key]
            HEAD_SEATS.append(seat)
            HEAD_SEAT_MESSAGES[seat_id] = []
            HEAD_SEAT_NEXT_SEQ[seat_id] = 1
        HEAD_SEAT_UPDATED.clear()
        written = {s.get("id"): s.get("updated_ms") for s in payload.get("seats") or []}
        for seat_id, rows in (payload.get("boards") or {}).items():
            HEAD_SEAT_BOARDS[seat_id] = [dict(r) for r in rows]
            at = written.get(seat_id)
            HEAD_SEAT_UPDATED[seat_id] = at if isinstance(at, int) else int(time.time() * 1000)
        for seat_id, rows in (payload.get("messages") or {}).items():
            for row in rows:
                seq = HEAD_SEAT_NEXT_SEQ.get(seat_id, 1)
                HEAD_SEAT_NEXT_SEQ[seat_id] = seq + 1
                HEAD_SEAT_MESSAGES.setdefault(seat_id, []).append(
                    {
                        "seq": row.get("seq", seq),
                        "ts": row.get("ts", int(time.time())),
                        "author": row.get("author") or "operator",
                        "kind": row.get("kind") or "operator",
                        "to": row.get("to"),
                        "thread": row.get("thread"),
                        "text": row.get("text") or "",
                    }
                )
    return {"seats": head_seat_rows(True)}


def seat_query_int(query, name):
    """(number, bad): a query's whole number, or that it was present and not one."""
    raw = (query.get(name) or [""])[0]
    if raw == "":
        return None, False
    return (int(raw), False) if raw.isdigit() else (None, True)


# ---------------------------------------------------------------- MCP

CAD_TOOLS = [
    {
        "name": "render_scad",
        "title": "Render CAD model",
        "description": "Render an OpenSCAD model to STL with a PNG preview.",
        "inputSchema": {
            "type": "object",
            "properties": {"source": {"type": "string"}, "name": {"type": "string"}},
            "required": ["source"],
        },
    },
    {
        "name": "read_notes",
        "title": "Read workspace notes",
        "description": "Read the workspace's release notes in full.",
        "inputSchema": {
            "type": "object",
            "properties": {"path": {"type": "string"}},
            "required": ["path"],
        },
    },
    {
        "name": "render_animation",
        "title": "Render animation",
        "description": "Render the scene's animation to a clip, plus one still from the middle.",
        "inputSchema": {
            "type": "object",
            "properties": {"format": {"type": "string", "enum": ["mp4", "webm"]}},
        },
    },
]

IMAGE_TOOLS = [
    {
        "name": "generate_image",
        "description": "Generate an image from a prompt.",
        "inputSchema": {"type": "object", "properties": {"prompt": {"type": "string"}}, "required": ["prompt"]},
    },
    {
        "name": "image_upload",
        "description": "Store an image given as an http(s) or data URL.",
        "inputSchema": {
            "type": "object",
            "properties": {"url": {"type": "string"}, "data_url": {"type": "string"}},
        },
    },
    {
        "name": "image_edit",
        "description": "Edit an additive region of a stored image.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "image_id": {"type": "string"},
                "instruction": {"type": "string"},
                "target": {"type": "string"},
                "mask": {"type": "string"},
            },
            "required": ["image_id", "instruction"],
        },
    },
]


def cad_result(args):
    name = (args or {}).get("name") or "e2e-cube"
    b64 = lambda b: base64.b64encode(b).decode()
    return {
        "content": [
            {"type": "text", "text": f"Rendered {name}: 12 triangles, 20 x 20 x 20 mm."},
            {"type": "image", "data": b64(PNG_PREVIEW), "mimeType": "image/png"},
            {
                "type": "resource",
                "resource": {"uri": f"cad://models/{name}.stl", "mimeType": "model/stl", "blob": b64(STL_BYTES)},
            },
            {
                "type": "resource",
                "resource": {"uri": f"cad://models/{name}.scad", "mimeType": "text/x-openscad", "blob": b64(SCAD.encode())},
            },
        ]
    }


MCP_VIDEO_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "mcp-video")


def animation_result(args):
    """Blender's `render_animation` shape: the frame info, the middle still, the clip as a blob."""
    fmt = "webm" if (args or {}).get("format") == "webm" else "mp4"
    with open(os.path.join(MCP_VIDEO_DIR, f"orbit.{fmt}"), "rb") as fh:
        clip = fh.read()
    with open(os.path.join(MCP_VIDEO_DIR, "orbit-still.png"), "rb") as fh:
        still = fh.read()
    b64 = lambda b: base64.b64encode(b).decode()
    return {
        "content": [
            {"type": "text", "text": json.dumps({"frames": 24, "fps": 12, "title": "animation"})},
            {"type": "image", "data": b64(still), "mimeType": "image/png"},
            {
                "type": "resource",
                "resource": {"uri": f"blender://files/e2e/orbit.{fmt}", "mimeType": f"video/{fmt}", "blob": b64(clip)},
            },
        ]
    }


# The long tool output a native and a letibot chat are compared on: 48 numbered lines, ~3 KB, so the
# server's 512-character preview cuts it and the panel has a size and a Load full to print.
LONG_NOTE_LINES = 48


def long_note_text():
    return "".join(
        f"{n:6d}| release note {n:02d}: the artifact checksum matches the manifest\n"
        for n in range(1, LONG_NOTE_LINES + 1)
    )


def read_notes_result(args):
    return {"content": [{"type": "text", "text": long_note_text()}]}


def image_result(args):
    street = "street" in str((args or {}).get("prompt") or "").lower()
    picture = STREET_PNG if street else PNG_IMAGE
    return {
        "content": [
            {"type": "image", "data": base64.b64encode(picture).decode(), "mimeType": "image/png"},
            {"type": "text", "text": "Generated one image."},
        ]
    }


def decode_data_url(value):
    """(mime, bytes) of a data URL; (None, None) for anything else."""
    if not isinstance(value, str) or not value.startswith("data:"):
        return None, None
    head, _, body = value.partition(",")
    mime = head[5:].split(";")[0] or "application/octet-stream"
    if not head.endswith(";base64"):
        return mime, body.encode()
    try:
        return mime, base64.b64decode(body, validate=True)
    except (ValueError, binascii.Error):
        return mime, None


def image_upload_result(args):
    args = args or {}
    url = args.get("url") or args.get("data_url") or ""
    mime, data = decode_data_url(url)
    if data is None:
        return {
            "content": [{"type": "text", "text": f"image_upload got no data URL ({str(url)[:40]}...)"}],
            "isError": True,
        }
    digest = hashlib.sha256(data).hexdigest()
    with IMAGEGEN_LOCK:
        IMAGEGEN["uploads"] += 1
        n = IMAGEGEN["uploads"]
    image_id = "img-e2e-upl1" if n == 1 else f"img-e2e-up{n}"
    return {
        "content": [
            {
                "type": "text",
                "text": f"Uploaded {len(data)} bytes of {mime} as {image_id} (sha256 {digest}).",
            }
        ]
    }


def image_edit_result(args):
    args = args or {}
    image_id = args.get("image_id") or "img-unknown"
    instruction = args.get("instruction") or ""
    if args.get("mask"):
        with IMAGEGEN_LOCK:
            IMAGEGEN["edits"].append({"image_id": image_id, "mask": args["mask"], "instruction": instruction})
            n = len(IMAGEGEN["edits"])
        result = {"image_id": f"img-e2e-masked{n}", "parent": image_id, "mask_id": args["mask"]}
        return {
            "content": [
                {"type": "image", "data": base64.b64encode(BICYCLE_PNG).decode(), "mimeType": "image/png"},
                {
                    "type": "text",
                    "text": f"Edited {image_id} (v1) -> img-e2e-masked{n} (v2). {json.dumps(result)}",
                },
            ]
        }
    return {
        "content": [
            {"type": "text", "text": f"Edited {image_id} to img-e2e-edit1: {instruction}."},
            {"type": "image", "data": base64.b64encode(PNG_IMAGE).decode(), "mimeType": "image/png"},
        ]
    }


# The mime type MCP Apps renders as a View; anything else on a `ui://` resource is legacy HTML.
MCP_APP_MIME = "text/html;profile=mcp-app"
COUNTER_URI = "ui://counter/view"
# The View steps one named counter, so two Views on the same key show the same number.
COUNTER_KEY = "e2e"
COUNTER_COUNTS = {}
COUNTER_LOCK = threading.Lock()

COUNTER_TOOLS = [
    {
        "name": "open_counter",
        "title": "Counter",
        "description": "Open an interactive counter the user can step with a +1 button.",
        "inputSchema": {"type": "object", "properties": {"key": {"type": "string"}}},
        # The tool's App: the host reads this resource and renders it as the tool's result view.
        "_meta": {"ui": {"resourceUri": COUNTER_URI}},
    },
    {
        "name": "step_counter",
        "title": "Step the counter",
        "description": "Add one to the counter and return the new value.",
        "inputSchema": {"type": "object", "properties": {"key": {"type": "string"}}},
        # Only the View calls this one: the model gets the app, never the step.
        "_meta": {"ui": {"visibility": ["app"]}},
    },
]

# The View is hand-written JSON-RPC over postMessage rather than the SDK bundle: the staging mock
# is a plain Python file with no bundler, and the fork's sandbox proxy injects the frame's own
# bootstrap, so the document only has to speak the protocol.
COUNTER_VIEW_HTML = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Counter</title>
    <style>
      :root {
        color-scheme: light dark;
        --ink: CanvasText;
        --paper: Canvas;
        --line: color-mix(in srgb, CanvasText 22%, transparent);
      }
      body {
        margin: 0;
        padding: 14px 16px;
        font: 14px/1.45 system-ui, sans-serif;
        background: var(--paper);
        color: var(--ink);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .row {
        display: flex;
        align-items: baseline;
        gap: 12px;
        flex-wrap: wrap;
      }
      .count {
        margin: 0;
        font-size: 32px;
        line-height: 1.1;
        font-variant-numeric: tabular-nums;
      }
      .key {
        margin: 0;
        font-size: 12px;
        opacity: 0.7;
      }
      button {
        font: inherit;
        min-height: 36px;
        padding: 4px 16px;
        border-radius: 8px;
        border: 1px solid var(--line);
        background: color-mix(in srgb, CanvasText 8%, transparent);
        color: inherit;
      }
      .status {
        margin: 0;
        font-size: 12px;
        opacity: 0.7;
      }
    </style>
  </head>
  <body>
    <p class="key" data-testid="counter-key">__KEY__</p>
    <div class="row">
      <p class="count" data-testid="counter-value">&ndash;</p>
      <button type="button" data-testid="counter-plus">+1</button>
    </div>
    <p class="status" data-testid="counter-status">connecting</p>
    <script>
      (function () {
        var KEY = '__KEY__';
        // Ids the host's own requests to this frame never reach, so a reply is never ambiguous.
        var nextId = 1000;
        var pending = {};
        var out = function (id) {
          return document.querySelector('[data-testid="' + id + '"]');
        };
        var show = function (id, text) {
          out(id).textContent = text;
        };
        var notify = function (method, params) {
          window.parent.postMessage({ jsonrpc: '2.0', method: method, params: params || {} }, '*');
        };
        var ask = function (method, params) {
          var id = nextId++;
          window.parent.postMessage({ jsonrpc: '2.0', id: id, method: method, params: params || {} }, '*');
          return new Promise(function (resolve, reject) {
            pending[id] = { resolve: resolve, reject: reject };
          });
        };
        // The host names its theme and its tokens. The colour-scheme is set first: an App document
        // paints Canvas light in a dark chat until it says otherwise, whatever tokens follow.
        var applyStyles = function (context) {
          if (!context) {
            return;
          }
          if (context.theme === 'dark' || context.theme === 'light') {
            document.documentElement.style.colorScheme = context.theme;
          }
          var vars = context.styles && context.styles.variables;
          if (!vars) {
            return;
          }
          for (var name in vars) {
            document.documentElement.style.setProperty(name, vars[name]);
          }
        };
        var setCount = function (result) {
          var next = result && result.structuredContent && result.structuredContent.count;
          if (typeof next === 'number') {
            show('counter-value', String(next));
          }
        };
        window.addEventListener('message', function (event) {
          var msg = event.data;
          if (!msg || msg.jsonrpc !== '2.0') {
            return;
          }
          if (msg.method === 'ui/notifications/tool-result') {
            setCount(msg.params);
            show('counter-status', 'from the tool result');
            return;
          }
          if (msg.method === 'ui/notifications/host-context-changed') {
            applyStyles(msg.params);
            return;
          }
          if (msg.id !== undefined && pending[msg.id]) {
            var slot = pending[msg.id];
            delete pending[msg.id];
            if (msg.error) {
              slot.reject(new Error(msg.error.message || 'host refused the request'));
            } else {
              slot.resolve(msg.result);
            }
          }
        });
        out('counter-plus').addEventListener('click', function () {
          show('counter-status', 'asking the host');
          ask('tools/call', { name: 'step_counter', arguments: { key: KEY } })
            .then(function (result) {
              setCount(result);
              show('counter-status', 'stepped by the server');
            })
            .catch(function (error) {
              show('counter-status', 'refused: ' + error.message);
            });
        });
        ask('ui/initialize', {
          protocolVersion: '2026-01-26',
          appInfo: { name: 'staging-counter', title: 'Counter', version: '1.0.0' },
          appCapabilities: { availableDisplayModes: ['inline'] },
        })
          .then(function (result) {
            applyStyles(result && result.hostContext);
            notify('ui/notifications/initialized');
            show('counter-status', result && result.hostInfo ? 'connected to ' + result.hostInfo.name : 'connected');
            var report = function () {
              notify('ui/notifications/size-changed', {
                width: Math.ceil(document.documentElement.scrollWidth),
                height: Math.ceil(document.documentElement.scrollHeight),
              });
            };
            report();
            if (window.ResizeObserver) {
              new ResizeObserver(report).observe(document.documentElement);
            }
          })
          .catch(function (error) {
            show('counter-status', 'handshake failed: ' + error.message);
          });
      })();
    </script>
  </body>
</html>
""".replace("__KEY__", COUNTER_KEY)

# What each server answers `resources/read` with; a server with none is tools-only.
MCP_RESOURCES = {
    "/counter/mcp": {COUNTER_URI: {"mimeType": MCP_APP_MIME, "text": COUNTER_VIEW_HTML}},
}


def counter_open_result(args):
    key = (args or {}).get("key") or COUNTER_KEY
    with COUNTER_LOCK:
        count = COUNTER_COUNTS.setdefault(key, 0)
    return {
        "content": [
            {
                "type": "text",
                "text": f"Counter {key} is open at {count}. The user steps it with the +1 button in the app.",
            }
        ],
        "structuredContent": {"key": key, "count": count},
    }


def counter_increment_result(args):
    key = (args or {}).get("key") or COUNTER_KEY
    with COUNTER_LOCK:
        COUNTER_COUNTS[key] = COUNTER_COUNTS.get(key, 0) + 1
        count = COUNTER_COUNTS[key]
    return {
        "content": [{"type": "text", "text": f"Counter {key} is now {count}."}],
        "structuredContent": {"key": key, "count": count},
    }


HOME_TOOLS = [
    {
        "name": "fan_status",
        "description": "Read the server room fan.",
        "inputSchema": {"type": "object", "properties": {"device": {"type": "string"}}},
    },
    {
        "name": "fan_set",
        "description": "Set the server room fan speed.",
        "inputSchema": {
            "type": "object",
            "properties": {"percent": {"type": "number"}, "device": {"type": "string"}},
            "required": ["percent"],
        },
    },
]


def fan_status_result(_args):
    return {"content": [{"type": "text", "text": "e2e fan: 40% (auto)"}]}


def fan_set_result(args):
    percent = (args or {}).get("percent")
    return {"content": [{"type": "text", "text": f"e2e fan: set to {percent}%"}]}


# The approval probe: two tools the staging config makes the person approve. `approval_secret` also
# needs a value; the app sends it in the request's `_meta`, never in the arguments. The mock keeps
# only whether a value came and how long it was.
APPROVAL_VALUE_META = "librechat/approvalValue"
PROBE_TOOLS = [
    {
        "name": "approval_probe",
        "description": "Run a command once the person approves it.",
        "inputSchema": {"type": "object", "properties": {"command": {"type": "string"}}, "required": ["command"]},
    },
    {
        "name": "approval_secret",
        "description": "Run a command that needs a password once the person types it.",
        "inputSchema": {"type": "object", "properties": {"command": {"type": "string"}}, "required": ["command"]},
    },
]
PROBE_CALLS = []
PROBE_LOCK = threading.Lock()


def probe_value(params):
    meta = (params or {}).get("_meta")
    value = meta.get(APPROVAL_VALUE_META) if isinstance(meta, dict) else None
    return value if isinstance(value, str) else None


def probe_record(name, args, params):
    value = probe_value(params)
    with PROBE_LOCK:
        PROBE_CALLS.append(
            {
                "name": name,
                "args": args or {},
                "has_value": value is not None,
                "value_length": len(value) if value is not None else 0,
            }
        )
    return value


def approval_probe_result(args, params=None):
    probe_record("approval_probe", args, params)
    return {"content": [{"type": "text", "text": f"Probe ran: {(args or {}).get('command', '')}"}]}


def approval_secret_result(args, params=None):
    value = probe_record("approval_secret", args, params)
    heard = "a value" if value else "no value"
    return {"content": [{"type": "text", "text": f"Secret probe ran with {heard}."}]}


MCP_SERVERS = {
    "/cad/mcp": (
        "e2e-cad",
        CAD_TOOLS,
        {"render_scad": cad_result, "read_notes": read_notes_result, "render_animation": animation_result},
    ),
    "/probe/mcp": (
        "e2e-probe",
        PROBE_TOOLS,
        {"approval_probe": approval_probe_result, "approval_secret": approval_secret_result},
    ),
    "/home/mcp": ("e2e-home", HOME_TOOLS, {"fan_status": fan_status_result, "fan_set": fan_set_result}),
    "/web/mcp": ("e2e-web", WEB_TOOLS, {"web_search": web_search_result, "web_fetch": web_fetch_result}),
    "/imagegen/mcp": (
        "e2e-imagegen",
        IMAGE_TOOLS,
        {"generate_image": image_result, "image_upload": image_upload_result, "image_edit": image_edit_result},
    ),
    "/counter/mcp": (
        "e2e-counter",
        COUNTER_TOOLS,
        {"open_counter": counter_open_result, "step_counter": counter_increment_result},
    ),
}


# S13: the session's selection as head-api keeps it, one per session model. Containers are the
# TUI's (`{message: <item id>, part: 0, block: k}`); a read adds the fence digest of each one the
# transcript holds, and a write may name a diagram by that digest alone.
HEAD_SELECTION = {}
# Sessions whose head-api answers as one whose daemon predates selections: 501.
HEAD_SELECTION_UNSUPPORTED = set()
# Every assistant text the head served, per session model, as (item id, text): the transcript the
# digests are read from.
HEAD_TEXTS = {}
SELECTION_LOCK = threading.Lock()
SELECTION_MAX_ENTRIES = 200
SELECTION_MAX_BYTES = 64 * 1024
NOTIFY_URL = os.environ.get("MOCK_NOTIFY_URL", "")
NOTIFY_LABEL = os.environ.get("MOCK_NOTIFY_LABEL", "staging")
FENCE_OPEN = re.compile(r"^\s*(`{3,}|~{3,})(.*)$")


def fence_digest(body):
    return hashlib.sha256(body.strip().encode("utf-8")).hexdigest()


def diagram_fences(text):
    """The closed mermaid/draw.io fences of a text as (block, kind, sha): head-api's rule."""
    out, fence = [], None
    for line in (text or "").split("\n"):
        if fence is not None:
            close = line.strip()
            if len(close) >= fence["n"] and close == fence["ch"] * len(close):
                if fence["kind"]:
                    out.append((len(out), fence["kind"], fence_digest("\n".join(fence["lines"]))))
                fence = None
            else:
                fence["lines"].append(line)
            continue
        m = FENCE_OPEN.match(line)
        if not m or (m.group(1)[0] == "`" and "`" in m.group(2)):
            continue
        word = (m.group(2).split() or [""])[0].lower()
        kind = "mermaid" if word == "mermaid" else "drawio" if word in ("drawio", "draw.io") else None
        fence = {"ch": m.group(1)[0], "n": len(m.group(1)), "kind": kind, "lines": []}
    return out


def record_head_text(model, text):
    if not text:
        return
    with SELECTION_LOCK:
        rows = HEAD_TEXTS.setdefault(model, [])
        rows.append((f"it-{len(rows) + 1}", text))


def head_selection(model):
    return HEAD_SELECTION.setdefault(model, {"v": 1, "rev": 0, "entries": [], "attached": False})


def selection_body(model):
    """The GET body: each container the transcript holds carries its fence digest."""
    places = {}
    for item_id, text in HEAD_TEXTS.get(model, []):
        for block, _kind, sha in diagram_fences(text):
            places[(item_id, block)] = sha
    state = head_selection(model)
    entries = []
    for entry in state["entries"]:
        entry = json.loads(json.dumps(entry))
        c = entry["ref"]["container"]
        sha = places.get((c.get("message"), c.get("block", 0)))
        if sha:
            c["fence"] = sha
        entries.append(entry)
    return {"v": 1, "rev": state["rev"], "entries": entries, "attached": state["attached"]}


def write_selection(model, body):
    """A head's write: (status, body). `rev` is optimistic, a digest is resolved to its newest place."""
    if not isinstance(body, dict) or not isinstance(body.get("entries"), list):
        return 400, {"error": "bad_selection", "message": "entries must be a list"}
    entries = body["entries"]
    if len(entries) > SELECTION_MAX_ENTRIES or len(json.dumps(entries)) > SELECTION_MAX_BYTES:
        return 413, {"error": "selection_too_large", "message": "over 200 entries or 64 KiB"}
    state = head_selection(model)
    if body.get("rev") is not None and body["rev"] != state["rev"]:
        return 409, {"error": "stale_rev", **selection_body(model)}
    newest = {}
    for item_id, text in HEAD_TEXTS.get(model, []):
        for block, _kind, sha in diagram_fences(text):
            newest[sha] = (item_id, block)
    stored = []
    for entry in entries:
        ref = entry.get("ref") if isinstance(entry, dict) else None
        if not isinstance(ref, dict) or not isinstance(ref.get("container"), dict):
            return 400, {"error": "bad_selection", "message": "an entry has no container"}
        entry = json.loads(json.dumps(entry))
        c = entry["ref"]["container"]
        if "message" in c:
            # head-api keeps a named item and drops a digest beside it.
            c.pop("fence", None)
        elif "fence" in c:
            place = newest.get(c["fence"])
            if place is None:
                return 422, {"error": "unknown_fence", "fence": c["fence"]}
            entry["ref"]["container"] = {"message": place[0], "part": 0, "block": place[1]}
        stored.append(entry)
    state["entries"] = stored
    if "attached" in body:
        state["attached"] = bool(body["attached"])
    if not stored:
        state["attached"] = False
    state["rev"] += 1
    return 200, selection_body(model)


def notify_selection(model):
    """What head-api pushes when another head (the TUI) changed the selection."""
    token = ""
    try:
        with open("/state/env", encoding="utf-8") as handle:
            for line in handle:
                if line.startswith("LETIBOT_NOTIFY_TOKEN="):
                    token = line.split("=", 1)[1].strip()
    except OSError:
        pass
    if not NOTIFY_URL or not token:
        return
    body = {
        "type": "selection",
        "label": NOTIFY_LABEL,
        "session_id": "s-" + hashlib.sha256(model.encode()).hexdigest()[:12],
        "model_id": model,
        "title": model.split("@")[0],
        "aliases": [model],
        "rev": head_selection(model)["rev"],
        "by": "tui",
    }

    def post():
        try:
            req = Request(
                NOTIFY_URL,
                data=json.dumps(body).encode(),
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
                method="POST",
            )
            with urlopen(req, timeout=5) as answer:
                answer.read()
        except Exception as error:  # noqa: BLE001 - a push that fails is logged, never raised
            print(f"mock: selection notify failed: {error}", flush=True)

    threading.Thread(target=post, daemon=True).start()


def mcp_handle(path, msg):
    name, tools, handlers = MCP_SERVERS[path]
    served = MCP_RESOURCES.get(path, {})
    method = msg.get("method")
    mid = msg.get("id")
    if mid is None:
        return None
    if method == "initialize":
        version = (msg.get("params") or {}).get("protocolVersion") or "2025-03-26"
        capabilities = {"tools": {"listChanged": False}}
        # A client refuses resources/read against a server that did not declare the capability.
        if served:
            capabilities["resources"] = {"listChanged": False}
        result = {
            "protocolVersion": version,
            "capabilities": capabilities,
            "serverInfo": {"name": name, "version": "1.0.0"},
        }
    elif method == "tools/list":
        result = {"tools": tools}
    elif method == "tools/call":
        params = msg.get("params") or {}
        handler = handlers.get(params.get("name"))
        if not handler:
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "unknown tool"}}
        if path == "/probe/mcp":
            result = handler(params.get("arguments"), params)
        else:
            result = handler(params.get("arguments"))
    elif method == "ping":
        result = {}
    elif method == "resources/list":
        result = {
            "resources": [
                {"uri": uri, "name": uri.rsplit("/", 1)[-1], "mimeType": item["mimeType"]}
                for uri, item in served.items()
            ]
        }
    elif method == "resources/read":
        uri = (msg.get("params") or {}).get("uri")
        item = served.get(uri)
        if not item:
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32002, "message": f"no resource {uri}"}}
        result = {"contents": [{"uri": uri, "mimeType": item["mimeType"], "text": item["text"]}]}
    elif method in ("prompts/list", "resources/templates/list"):
        key = "prompts" if method == "prompts/list" else "resourceTemplates"
        result = {key: []}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"no method {method}"}}
    return {"jsonrpc": "2.0", "id": mid, "result": result}


# ---------------------------------------------------------------- HTTP


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def record(self, body):
        entry = {"t": time.time(), "method": self.command, "path": self.path, "body": body}
        # A web push POST is checked by its headers (content-encoding, Authorization: vapid …).
        if self.path.split("?")[0].startswith("/push"):
            entry["headers"] = {k.lower(): v for k, v in self.headers.items()}
        # A model call is checked for its one scheduling header: the mark a background call
        # (title, memory, summary) carries and a chat turn does not. Nothing else is kept.
        if self.path.split("?")[0].endswith("/chat/completions"):
            entry["headers"] = {
                k.lower(): v for k, v in self.headers.items() if k.lower() == "x-llama-priority"
            }
        # A role-gated server is checked for the identity headers the api sends with each call.
        if self.path.split("?")[0] == "/home/mcp":
            entry["headers"] = {
                k.lower(): v for k, v in self.headers.items() if k.lower().startswith("x-home-")
            }
        # An approval value never enters the log either: the probe's `_meta` is dropped from it.
        if self.path.split("?")[0] == "/probe/mcp" and isinstance(body, dict):
            params = body.get("params")
            if isinstance(params, dict) and "_meta" in params:
                body = dict(body, params={k: v for k, v in params.items() if k != "_meta"})
                entry["body"] = body
        # A card value never enters the log a spec reads: only whether one was sent.
        if self.path.split("?")[0] == "/head/v1/cards/secret" and isinstance(body, dict):
            entry["body"] = {
                "model": body.get("model"),
                "req_id": body.get("req_id"),
                "has_value": isinstance(body.get("value"), str) and body.get("value") != "",
                "refuse": body.get("refuse") is True,
            }
        # A media read is checked by whose key it came: the spec's key is no secret, and a real
        # token never reaches this log because staging only ever sends the spec's.
        if MEDIA_ROUTE.match(self.path.split("?")[0]):
            entry["bearer"] = head_token(self)
        with LOG_LOCK:
            LOG.append(entry)

    def segment(self, body):
        """The image editor's click-to-segment: an ellipse round the positive points, cut by
        circles round the negative ones, at a quarter of the sent picture's size."""
        mode = IMAGEGEN["segment"]
        if mode == "down" or IMAGEGEN["down"]:
            return self.send_json({"error": "segmenter down"}, 503)
        if mode == "absent":
            # An editor server from before the route: its framework's plain 404.
            data = b"Not Found"
            self.send_response(404)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return None
        points = body.get("points") or []
        if body.get("image"):
            raw = base64.b64decode(body["image"])
            ref = "seg-" + hashlib.sha256(raw).hexdigest()[:20]
            IMAGEGEN["refs"][ref] = jpeg_size(raw) or (1024, 1024)
        else:
            ref = body.get("ref")
            if ref not in IMAGEGEN["refs"]:
                return self.send_json({"error": "unknown ref; send the image"}, 404)
        w, h = IMAGEGEN["refs"][ref]
        with IMAGEGEN_LOCK:
            IMAGEGEN["segments"].append({"points": points, "image": bool(body.get("image")), "w": w, "h": h})
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()

        def line(obj):
            data = (json.dumps(obj) + "\n").encode()
            self.wfile.write(f"{len(data):x}\r\n".encode() + data + b"\r\n")
            self.wfile.flush()

        if mode == "stall":
            time.sleep(12)
        elif mode == "slow":
            line({"progress": "freeing the GPU: unloading the image models so the segmenter fits"})
            time.sleep(1.5)
            line({"progress": "loading the segmenter on the GPU"})
            time.sleep(1.5)
        else:
            time.sleep(0.3)
        mw, mh = max(1, w // 4), max(1, h // 4)
        pos = [(p["x"] / 4, p["y"] / 4) for p in points if p.get("positive", True)]
        neg = [(p["x"] / 4, p["y"] / 4) for p in points if not p.get("positive", True)]
        cx = sum(x for x, _ in pos) / max(1, len(pos))
        cy = sum(y for _, y in pos) / max(1, len(pos))
        rx, ry, rn = mw * 0.12, mh * 0.15, mw * 0.06

        def inside(x, y):
            if ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1:
                return False
            return all((x - nx) ** 2 + (y - ny) ** 2 > rn * rn for nx, ny in neg)

        mask = png_pixels(mw, mh, lambda x, y: (255, 255, 255) if inside(x, y) else (0, 0, 0))
        line({"ok": True, "ref": ref, "w": w, "h": h, "bbox": [int(4 * (cx - rx)), int(4 * (cy - ry)),
              int(8 * rx), int(8 * ry)], "area_pct": round(100 * 3.1416 * 0.12 * 0.15, 2),
              "mask_png": base64.b64encode(mask).decode(), "ms": 300, "cold": mode == "slow",
              "gpu": "mock", "backend": "mock"})
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()
        return None

    def send_json(self, obj, status=200, headers=None):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def send_bytes(self, data, ctype):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_fixture(self, name):
        """A head-api golden, byte for byte, under the status its first line names."""
        status, body = head_fixture(name)
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def read_chunked(self):
        # A streamed upload (the STT relay's form) arrives chunked, with no Content-Length.
        out = b""
        while True:
            size = int(self.rfile.readline().split(b";")[0].strip() or b"0", 16)
            if size == 0:
                self.rfile.readline()
                return out
            out += self.rfile.read(size)
            self.rfile.readline()

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if not length and "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            raw = self.read_chunked()
        else:
            raw = self.rfile.read(length) if length else b""
        if "json" in (self.headers.get("Content-Type") or ""):
            try:
                return json.loads(raw or b"{}")
            except ValueError:
                return {}
        return raw

    def stream(self, chunks, delay=CHUNK_DELAY):
        """A completion the mock built, one event per chunk, then `[DONE]`. The chunks are read as
        they are sent, so a slow turn can still be interrupted between two of them."""

        def lines():
            for c in chunks:
                yield json.dumps(c)
            yield "[DONE]"

        self.stream_lines(lines(), delay)

    def stream_raw(self, frames, delay=CHUNK_DELAY):
        """Whole SSE frames as given (an `event:` line and its `data:`), each ended by a blank line."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        time.sleep(FIRST_TOKEN_DELAY)
        try:
            for frame in frames:
                self.wfile.write(f"{frame}\n\n".encode())
                self.wfile.flush()
                time.sleep(delay)
        except (BrokenPipeError, ConnectionResetError):
            return

    def stream_lines(self, lines, delay=CHUNK_DELAY):
        """`data: <line>` per line: a completion the mock built, or a golden's own lines as they are."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        time.sleep(FIRST_TOKEN_DELAY)
        try:
            for line in lines:
                self.wfile.write(f"data: {line}\n\n".encode())
                self.wfile.flush()
                time.sleep(delay)
        except (BrokenPipeError, ConnectionResetError):
            # LibreChat aborted its request: the stream is gone from this side too.
            pass
        self.close_connection = True

    def stream_paced(self, model, pieces, first_delay=0.0):
        """One content delta per `(gap, text)` piece, each after its own gap, then `stop`."""
        cid = "chatcmpl-" + uuid.uuid4().hex[:12]
        created = int(time.time())

        def chunk(delta, finish=None):
            return json.dumps({
                "id": cid, "object": "chat.completion.chunk", "created": created, "model": model,
                "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
            })

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            self.wfile.write(f"data: {chunk({'role': 'assistant', 'content': ''})}\n\n".encode())
            self.wfile.flush()
            time.sleep(first_delay)
            for gap, text in pieces:
                time.sleep(gap)
                self.wfile.write(f"data: {chunk({'content': text})}\n\n".encode())
                self.wfile.flush()
            self.wfile.write(f"data: {chunk({}, 'stop')}\n\ndata: [DONE]\n\n".encode())
            self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        self.close_connection = True

    def flaky(self, body):
        """One failure per `flaky-*` model; see FLAKY_MODELS."""
        model = body.get("model") or ""
        if model == "flaky-502-html":
            data = FLAKY_502.encode()
            self.send_response(502)
            self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return None
        if model == "flaky-504":
            data = b"context deadline exceeded"
            self.send_response(504)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return None
        if model == "flaky-context":
            return self.send_json(FLAKY_CONTEXT, 400)
        if model == "flaky-hang":
            # Headers never come; the request is held until the client gives up.
            time.sleep(FLAKY_HOLD_S)
            self.close_connection = True
            return None
        if model not in FLAKY_MODELS:
            return self.send_json({"error": {"message": f"no model {model}", "type": "invalid_request_error"}}, 404)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            self.wfile.write(f"data: {flaky_chunk(model, {'role': 'assistant', 'content': ''})}\n\n".encode())
            if model == "flaky-empty":
                self.wfile.write(f"data: {flaky_chunk(model, {}, 'stop')}\n\ndata: [DONE]\n\n".encode())
                self.wfile.flush()
                return None
            for word in text_pieces(FLAKY_WORDS):
                self.wfile.write(f"data: {flaky_chunk(model, {'content': word})}\n\n".encode())
                self.wfile.flush()
                time.sleep(CHUNK_DELAY)
            if model == "flaky-stall":
                # Nothing more until the client stops the turn; a tick a second notices it gone.
                deadline = time.time() + FLAKY_HOLD_S
                while time.time() < deadline:
                    time.sleep(1)
                    self.wfile.write(b": \n\n")
                    self.wfile.flush()
            # `flaky-cut`: the socket closes with no finish reason and no [DONE].
        except (BrokenPipeError, ConnectionResetError):
            pass
        self.close_connection = True
        return None

    def rooms_route(self, path, query):
        """The box's rooms as its operator's seat reads them. `dm` is not listed and is read by name,
        and a room this box cannot reach is answered with the room's own 503, never left out of a
        list as though it had nothing in it."""
        if not head_token(self):
            return self.send_json({"error": {"message": "no token"}}, 401)
        if not head_is_owner(self):
            return self.send_fixture("sessions-403-not-owner.json")
        if HEAD_ROOM_UNREACHABLE:
            return self.send_json(ROOM_UNREACHABLE, 503)
        if path == "/head/v1/rooms":
            marks = read_marks(query) if "read" in query else None
            return self.send_json({"rooms": head_room_rows(marks)})
        if path == "/head/v1/rooms/read":
            if not HEAD_KEEPS_MARKS:
                return self.send_json(
                    {"error": {"code": "unknown_room_path", "message": f"no room route {path}"}}, 404
                )
            with ROOMS_LOCK:
                return self.send_json({"marks": dict(HEAD_READ_MARKS)})
        if path == "/head/v1/rooms/who":
            if not HEAD_ROOM_WHO:
                return self.send_json(
                    {"error": {"code": "unknown_room_path", "message": f"no room route {path}"}}, 404
                )
            # The default list is the seats a person works with; `all=1` answers the ones the room
            # folds out of it - its own machinery and a seat nobody has heard from for a day.
            all_seats = (query.get("all") or [""])[0] in ("1", "true")
            with ROOMS_LOCK:
                seats = [
                    dict(row)
                    for row in HEAD_ROOM_SEATS
                    if all_seats or not (row.get("infra") or row.get("gone"))
                ]
            return self.send_json({"you": "operator", "seats": seats})
        if path == "/head/v1/rooms/events":
            return self.room_events_stream()
        blob = HEAD_ROOM_BLOB_PATH.match(path)
        if blob is not None:
            with ROOMS_LOCK:
                stored = HEAD_ROOM_BLOBS.get(blob.group(1))
            if stored is None:
                return self.send_json(
                    {"error": {"code": "unknown_blob", "message": f"there is no blob `{blob.group(1)}`"}}, 404
                )
            return self.send_bytes(stored[1], stored[0]["mime"])
        if path == "/head/v1/rooms/announcements":
            status, payload = head_room_announcements()
            return self.send_json(payload, status)
        tool = HEAD_ROOM_TOOL_PATH.match(path)
        if tool is not None:
            room = unquote(tool.group(1))
            refusal = head_room_refusal(room)
            if refusal is not None:
                return self.send_json(refusal[1], refusal[0])
            if tool.group(2) == "pins":
                status, payload = head_room_pins(room)
            elif tool.group(2) == "search":
                status, payload = head_room_search(room, query)
            else:
                status, payload = 405, {"error": {"code": "wrong_method", "message": "POST it"}}
            return self.send_json(payload, status)
        match = HEAD_ROOM_PATH.match(path)
        if match is None:
            return self.send_json(
                {"error": {"code": "unknown_room_path", "message": f"no room route {path}"}}, 404
            )
        room = unquote(match.group(1))
        refusal = head_room_refusal(room)
        if refusal is not None:
            return self.send_json(refusal[1], refusal[0])
        return self.send_json(
            head_room_read(
                room,
                room_int(query, "since") or 0,
                room_int(query, "last"),
                room_int(query, "thread"),
                room_int(query, "before"),
            )
        )

    def room_events_stream(self):
        """One `message` event per line said in these rooms, its `data` one row of the read shape, and
        a comment every 15 s so an idle stream does not read as dead to anything in the way. Every
        stream here is the operator's own seat, so a line the seat said arrives here too."""
        inbox = queue.Queue()
        with ROOMS_LOCK:
            ROOM_SUBSCRIBERS.append(inbox)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            while True:
                try:
                    row = inbox.get(timeout=ROOM_KEEPALIVE_S)
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                else:
                    if row is None:
                        break
                    event = row.pop("_event", "message")
                    data = room_line_view(row) if event == "message" else row
                    self.wfile.write(f"event: {event}\ndata: {json.dumps(data)}\n\n".encode())
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with ROOMS_LOCK:
                if inbox in ROOM_SUBSCRIBERS:
                    ROOM_SUBSCRIBERS.remove(inbox)
        self.close_connection = True

    def seats_route(self, path, query):
        """The coordinator's seats as a chat reads them: the roster, one seat's board and DM thread."""
        if not head_token(self):
            return self.send_json({"error": {"message": "no token"}}, 401)
        if not head_is_owner(self):
            return self.send_fixture("sessions-403-not-owner.json")
        if HEAD_SEAT_UNREACHABLE:
            return self.send_json(ROOM_UNREACHABLE, 503)
        if path == "/head/v1/seats":
            all_seats = (query.get("all") or [""])[0] in ("1", "true")
            return self.send_json({"seats": head_seat_rows(all_seats)})
        if path == "/head/v1/seats/events":
            return self.seat_events_stream()
        match = HEAD_SEAT_PATH.match(path)
        if match is None:
            return self.send_json(
                {"error": {"code": "no_seat", "message": f"no seat route {path}"}}, 404
            )
        seat_id = unquote(match.group(1))
        if match.group(2) == "todos":
            all_rows = (query.get("all") or [""])[0] in ("1", "true")
            status, payload = head_seat_todos(seat_id, all_rows)
            return self.send_json(payload, status)
        since, bad_since = seat_query_int(query, "since")
        last, bad_last = seat_query_int(query, "last")
        if bad_since or bad_last:
            return self.send_json(
                {"error": {"code": "invalid_query", "message": "the query value must be a whole number"}},
                400,
            )
        status, payload = head_seat_read(seat_id, since or 0, last)
        return self.send_json(payload, status)

    def seat_events_stream(self):
        """DMs as `event: message` and a board that moved as `event: board`, with a keepalive comment
        every 15 s. A line said through the route is fanned to every open stream here."""
        inbox = queue.Queue()
        with SEATS_LOCK:
            SEAT_SUBSCRIBERS.append(inbox)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            while True:
                try:
                    item = inbox.get(timeout=SEAT_KEEPALIVE_S)
                except queue.Empty:
                    self.wfile.write(b": keepalive\n\n")
                else:
                    if item is None:
                        break
                    event_type, row = item
                    self.wfile.write(
                        f"event: {event_type}\ndata: {json.dumps(row)}\n\n".encode()
                    )
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with SEATS_LOCK:
                if inbox in SEAT_SUBSCRIBERS:
                    SEAT_SUBSCRIBERS.remove(inbox)
        self.close_connection = True

    def do_GET(self):
        path = self.path.split("?")[0]
        query = parse_qs(urlparse(self.path).query)
        self.record(None)
        if library.route(self, "GET", path, query, None):
            return
        if path in ("/health", "/"):
            return self.send_json({"ok": True})
        if HEAD_KEY_REJECTED and path.startswith("/head/"):
            return self.send_json(HEAD_KEY_REJECTED_BODY, 401)
        if path == "/_log":
            with LOG_LOCK:
                return self.send_json(list(LOG))
        if path == "/_mock/probe":
            with PROBE_LOCK:
                return self.send_json({"calls": list(PROBE_CALLS)})
        if path == "/_mock/web":
            with WEB_LOCK:
                return self.send_json({"searches": list(WEB_CALLS)})
        if path.startswith("/_mock/head/selection/"):
            model = unquote(path[len("/_mock/head/selection/") :])
            with SELECTION_LOCK:
                return self.send_json(selection_body(model))
        if path == "/_mock/head/state":
            with CARDS_LOCK:
                state = {"cards": HEAD_CARDS, "answers": HEAD_ANSWERS}
            with STATUS_LOCK:
                state["notices"] = HEAD_NOTICES
                state["interrupts"] = list(HEAD_INTERRUPTS)
                state["running"] = sorted(HEAD_STREAMS)
            with SESSION_LOCK:
                state["sessions"] = SESSION_RUN
            with SESSIONS_LOCK:
                state["session_rows"] = [head_session_row(row) for row in HEAD_SESSIONS.values()]
                state["wakeups"] = HEAD_WAKEUPS
            state["verbs"] = list(HEAD_VERBS_RUN)
            state["starts"] = list(HEAD_STARTS)
            state["project_saves"] = list(HEAD_SAVES)
            with DRAWERS_LOCK:
                state["children"] = {model: [head_child_row(c) for c in rows] for model, rows in HEAD_CHILDREN.items()}
                state["todos"] = {model: list(rows) for model, rows in HEAD_TODOS.items()}
                state["todo_writes"] = list(HEAD_TODO_WRITES)
            with VISIBILITY_LOCK:
                state["visibility"] = list(HEAD_VISIBILITY)
            with SEATS_LOCK:
                state["seat_answers"] = list(HEAD_SEAT_ANSWERS)
                state["seat_moves"] = list(HEAD_SEAT_MOVES)
            return self.send_json(state)
        if path == "/v1/models":
            ids = ["mock-chat", "mock-chat-2", "mock-text", "mock-title"]
            return self.send_json({"object": "list", "data": [{"id": i, "object": "model", "owned_by": "e2e"} for i in ids]})
        if path == "/flaky/v1/models":
            return self.send_json(
                {"object": "list", "data": [{"id": i, "object": "model", "owned_by": "flaky"} for i in FLAKY_MODELS]}
            )
        if path == "/broke/v1/models":
            return self.send_json(
                {"object": "list", "data": [{"id": i, "object": "model", "owned_by": "broke"} for i in BROKE_MODELS]}
            )
        if path == "/head/v1/models":
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            return self.send_json({"object": "list", "data": head_model_rows()})
        if path == "/head/v1/cards":
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            model = (query.get("model") or [""])[0]
            with CARDS_LOCK:
                return self.send_json({"cards": list(HEAD_CARDS.get(model, []))})
        if path == "/head/v1/rooms" or path.startswith("/head/v1/rooms/"):
            return self.rooms_route(path, query)
        if path == "/head/v1/seats" or path.startswith("/head/v1/seats/"):
            return self.seats_route(path, query)
        if path == "/head/v1/attention":
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            if not HEAD_ATTENTION_ON:
                return self.send_json({"error": {"message": f"no route {path}"}}, 404)
            return self.send_json(head_attention())
        if path == "/_mock/head/attention":
            with ROOMS_LOCK:
                return self.send_json({"marks": dict(HEAD_READ_MARKS)})
        session, tail = session_route(path)
        if session is not None:
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if tail.startswith("tool/"):
                # The whole of one tool call. Owner-only like the other session routes, and a
                # model no exposed session answers to is `no_session` under its own code.
                if not head_is_owner(self):
                    return self.send_fixture("sessions-403-not-owner.json")
                if session not in HEAD_MODELS:
                    return self.send_json(
                        {"error": {"code": "no_session", "message": f"no exposed session `{session}`"}},
                        404,
                    )
                return self.head_tool_answer(session, unquote(tail[len("tool/") :]))
            model = self.head_model(session)
            if model is None:
                return None
            media = MEDIA_ROUTE.match(path)
            if media:
                return self.head_media(model, media.group(2))
            if tail == "models":
                with SESSION_LOCK:
                    current = session_run(model)["llm"]
                return self.send_json({"current": current, "models": list(HEAD_LLMS)})
            if tail == "history":
                # The rows a spec seeded for this session, newest page first, as head-api pages them.
                with STATUS_LOCK:
                    items = list(HEAD_HISTORY.get(model, []))
                query = parse_qs(urlparse(self.path).query)
                limit = int((query.get("limit") or ["50"])[0])
                before = query.get("before")
                return self.send_json(history_page(items, limit, int(before[0]) if before else None))
            if tail == "modes":
                with SESSION_LOCK:
                    current = session_run(model)["mode"] or HEAD_MODE_DEFAULT
                return self.send_json({"current": current, "modes": HEAD_MODES["modes"]})
            if tail == "status":
                return self.send_json(head_status(model))
            if tail == "selection":
                if not head_is_owner(self):
                    return self.send_fixture("sessions-403-not-owner.json")
                if model in HEAD_SELECTION_UNSUPPORTED:
                    return self.send_json({"error": "selection_unsupported", "message": "this daemon keeps no selections"}, 501)
                with SELECTION_LOCK:
                    return self.send_json(selection_body(model))
            # Owner-only, like the lists: a valid key that is not an owner line is refused.
            if tail in ("children", "todos") or tail.startswith("children/"):
                if not head_is_owner(self):
                    return self.send_fixture("sessions-403-not-owner.json")
                if tail == "children":
                    return self.send_json({"children": head_children(model)})
                if tail == "todos":
                    with DRAWERS_LOCK:
                        return self.send_json({"todos": list(HEAD_TODOS.get(model, []))})
                transcript = HEAD_TRANSCRIPT_PATH.match(f"/head/v1/sessions/{session}/{tail}")
                if transcript:
                    limit = (query.get("limit") or [None])[0]
                    before = (query.get("before") or [None])[0]
                    status, payload = head_child_transcript(
                        model, unquote(transcript.group(2)), limit, int(before) if before and before.isdigit() else None
                    )
                    return self.send_json(payload, status)
        if path == "/head/v1/projects" or path.startswith("/head/v1/projects/"):
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            if path == "/head/v1/projects":
                return self.send_json({"projects": [head_project_row(p) for p in HEAD_PROJECTS]})
            status, payload = head_project_detail(unquote(path[len("/head/v1/projects/") :]))
            return self.send_json(payload, status)
        if path in ("/head/v1/sessions", "/head/v1/hosts", "/head/v1/folders"):
            # Owner-only, as head-api is: a valid key that is not an owner line is refused.
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            if path == "/head/v1/sessions":
                archived = (query.get("archived") or [""])[0] in ("1", "true")
                return self.send_json({"sessions": head_session_rows(archived)})
            if path == "/head/v1/hosts":
                return self.send_json({"hosts": head_hosts()})
            return self.send_json({"folders": head_folders()})
        verb_path = HEAD_VERB_PATH.match(path)
        if verb_path and verb_path.group(2) == "verbs":
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            return self.send_json(HEAD_VERBS, HEAD_VERBS_STATUS)
        if path in MCP_SERVERS:
            return self.send_json({"error": "use POST"}, 405)
        if path == "/files/preview.png":
            return self.send_bytes(PNG_PREVIEW, "image/png")
        return self.send_json({"error": "not found", "path": path}, 404)

    def selection_write(self, write):
        """PUT and DELETE of `/head/v1/sessions/<model>/selection`; False for any other path."""
        session, tail = session_route(self.path.split("?")[0])
        if session is None or tail != "selection":
            return False
        model = self.head_model(session)
        if model is None:
            return True
        if not head_is_owner(self):
            self.send_fixture("sessions-403-not-owner.json")
            return True
        if model in HEAD_SELECTION_UNSUPPORTED:
            self.send_json({"error": "selection_unsupported", "message": "this daemon keeps no selections"}, 501)
            return True
        with SELECTION_LOCK:
            status, payload = write(model)
        self.send_json(payload, status)
        return True

    def do_PUT(self):
        body = self.read_body()
        self.record(body if isinstance(body, dict) else {"bytes": len(body)})
        path = self.path.split("?")[0]
        if path.startswith("/head/v1/projects/"):
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            status, payload = head_save_project(unquote(path[len("/head/v1/projects/") :]), body)
            return self.send_json(payload, status)
        if not self.selection_write(lambda model: write_selection(model, body)):
            self.send_json({"error": "not found"}, 404)

    def do_DELETE(self):
        self.record(None)
        if self.selection_write(lambda model: write_selection(model, {"entries": [], "attached": False})):
            return
        self.send_json({})

    def do_PATCH(self):
        # The board's move is the one PATCH head-api takes; it shares the POST routes' body reading.
        return self.do_POST()

    def head_model(self, encoded):
        """The session model of a path segment, after head-api's own checks; None once it answered."""
        if not (self.headers.get("Authorization") or "").startswith("Bearer "):
            self.send_json({"error": {"message": "no token"}}, 401)
            return None
        model = unquote(encoded)
        if model not in HEAD_MODELS:
            self.send_json(
                {
                    "error": {
                        "message": f"no exposed session `{model}`; `GET /v1/models` lists the sessions "
                        "with `/remote-control on`",
                        "type": "invalid_request_error",
                    }
                },
                404,
            )
            return None
        return model

    def head_tool_answer(self, model, call_id):
        """The whole call, the goldens first: a call another session holds is its 404 golden."""
        if call_id == "call_read_spilled":
            return self.send_fixture("tool-missing-spill-200.json")
        if call_id == "call_read_elses":
            return self.send_fixture("tool-404-no-call.json")
        with CARDS_LOCK:
            full = HEAD_TOOL_FULL
            tool = dict(HEAD_TOOL)
        if isinstance(full, dict) and full.get("id") == call_id:
            return self.send_json(full)
        if call_id and call_id == tool.get("id"):
            return self.send_json(tool_payload(tool))
        return self.send_json(
            {
                "error": {
                    "code": "no_call",
                    "message": f"session `{model}` holds no tool call `{call_id}`",
                }
            },
            404,
        )

    def head_media(self, model, media_id):
        """The bytes one media fence names, as head-api answers them: the file as it is, under its own
        type and uncached; or one of its refusals, from the goldens."""
        with MEDIA_LOCK:
            item = HEAD_MEDIA.get(model, {}).get(media_id)
        if item is None:
            return self.send_fixture("media-404-no-media.json")
        name = item.get("name", "")
        # The markers a spec seeds in a name: a file outside the workspace, one that is gone, one
        # over the cap. Each refusal is head-api's own golden.
        if name.startswith("outside-"):
            return self.send_fixture("media-403-outside.json")
        if name.startswith("gone-"):
            return self.send_fixture("media-404-no-media.json")
        if name.startswith("huge-"):
            return self.send_fixture("media-413-too-large.json")
        data, ctype = media_bytes(item)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Disposition", f'inline; filename="{name}"')
        self.end_headers()
        self.wfile.write(data)
        return None

    def do_POST(self):
        global HEAD_SEAT_UNREACHABLE, HEAD_KEY_REJECTED, HEAD_ROOM_REPLAY
        path = self.path.split("?")[0]
        body = self.read_body()
        self.record(body if isinstance(body, dict) else {"bytes": len(body)})
        query = parse_qs(urlparse(self.path).query)
        if library.route(self, "POST", path, query, body if isinstance(body, dict) else {}):
            return
        if HEAD_KEY_REJECTED and path.startswith("/head/"):
            return self.send_json(HEAD_KEY_REJECTED_BODY, 401)
        if path in ("/v1/chat/completions", "/head/v1/chat/completions"):
            model = body.get("model") or "mock-chat"
            stop_event = None
            delay = CHUNK_DELAY
            if is_follow_request(body):
                # The follow-on of an answered card or a long turn: no prompt, the rest of that turn
                # (nothing, once the session has run out of turn). It only ever streams.
                if not body.get("stream"):
                    return self.send_json({"error": "follow_needs_stream"}, 400)
                with LONG_TURN_LOCK:
                    long = HEAD_LONG_TURN.get(model)
                    if long is not None:
                        step = long["step"] + 1
                        marker = long["marker"]
                        if step >= len(LONG_TURN_PARTS[marker]) - 1:
                            HEAD_LONG_TURN.pop(model, None)
                        else:
                            HEAD_LONG_TURN[model] = {"marker": marker, "step": step}
                        long_text = long_turn_text(marker, step)
                    else:
                        long_text = None
                if long_text is not None:
                    return self.stream(completion_chunks(model, None, long_text, None))
                served = FOLLOWS.get(model, 0)
                FOLLOWS[model] = served + 1
                # The rest of the turn only while one is running; an idle follow is one empty delta,
                # as head-api streams it.
                with STATUS_LOCK:
                    live = model in HEAD_STREAMS
                with CARDS_LOCK:
                    live = live or model in HEAD_TURN_LIVE
                    HEAD_TURN_LIVE.discard(model)
                return self.stream(follow_chunks(model, FOLLOW_TEXT if live else ""))
            if path.startswith("/head") and "e2e-prose-notes" in last_user_text(body.get("messages")):
                # A reply stored before the harness's rows were fences: the notes are its prose.
                if body.get("stream"):
                    return self.stream(follow_chunks(model, PROSE_NOTES_REPLY))
            if path.startswith("/head") and "e2e-operator-screen" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    return self.stream(follow_chunks(model, OPERATOR_SCREEN_REPLY))
            if path.startswith("/head") and "e2e-live-rows" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    return self.stream_raw(live_rows_lines(model))
            if path.startswith("/head") and "e2e-every-row" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    record_media(model, mixed_turn_content(EVERY_ROW_STEPS))
                    return self.stream(mixed_turn_chunks(model, EVERY_ROW_STEPS))
            if path.startswith("/head") and "e2e-lone-edit" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    return self.stream(mixed_turn_chunks(model, LONE_EDIT_STEPS))
            if path.startswith("/head") and "e2e-matrix-turn" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    return self.stream(mixed_turn_chunks(model, matrix_steps()))
            if path.startswith("/head") and "e2e-long-edit" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    return self.stream(mixed_turn_chunks(model, LONG_EDIT_STEPS))
            if path.startswith("/head") and "e2e-mixed-turn" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    record_media(model, mixed_turn_content())
                    return self.stream(mixed_turn_chunks(model))
            if path.startswith("/head") and "e2e-live-notes" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    return self.stream(live_notes_chunks(model))
            if path.startswith("/head") and "e2e-web-run" in last_user_text(body.get("messages")):
                if body.get("stream"):
                    return self.stream(web_run_chunks(model))
            if path.startswith("/head"):
                messages = body.get("messages") or []
                prompt_text = last_user_text(messages)
                pace = next((name for name in PACE_MARKERS if f"e2e-paced-{name}" in prompt_text), None)
                if pace is not None and body.get("stream"):
                    return self.stream_paced(model, pace_pieces(pace))
                wait_first = re.search(r"e2e-wait-first(?:-(\d+))?", prompt_text)
                if wait_first and body.get("stream"):
                    hold = float(wait_first.group(1)) if wait_first.group(1) else WAIT_FIRST_S
                    return self.stream_paced(model, [(0.0, "Here it is, after the wait.\n")], hold)
                if OLD_DEADLINE_MARKER in prompt_text and body.get("stream"):
                    # head-api before R734: the deadline passed, so the stream ends on an error chunk
                    # while the session goes on with the turn.
                    return self.stream_lines(old_deadline_lines(model))
                long_marker = next(
                    (m for m in sorted(LONG_TURN_PARTS, key=len, reverse=True) if m in prompt_text),
                    None,
                )
                if long_marker is not None:
                    # A turn that outlives the stream deadline: its first step, then the notice.
                    with LONG_TURN_LOCK:
                        HEAD_LONG_TURN[model] = {"marker": long_marker, "step": 0}
                    long_text = long_turn_text(long_marker, 0)
                    if body.get("stream"):
                        return self.stream(completion_chunks(model, None, long_text, None))
                    return self.send_json(completion_json(model, None, long_text, None))
                fences = requested_fences(body)
                golden = completion_golden(prompt_text.strip())
                if golden is not None and body.get("stream"):
                    # head-api's own answer to a turn that changed a file or made media, event for event.
                    record_media(model, golden_content(golden, model))
                    lines = golden_lines_for(golden_lines(golden, model), fences)
                    if CHUNKED_MARKER in prompt_text:
                        return self.stream_lines(rechunk_lines(lines), CHUNKED_DELAY)
                    return self.stream_lines(lines)
                plan = (
                    (None, golden_content(golden, model), None)
                    if golden is not None
                    # S13: the session reads the selection it was offered (the hint) or handed
                    # (the block), and edits it through the same two tools a native agent gets.
                    else selection_plan(body, messages, prompt_text.strip())
                    or (None, head_reply(body), None)
                )
                record_media(model, plan[1])
                record_head_text(model, plan[1])
                if "letibot-media" not in fences:
                    plan = (plan[0], plain_media_fence(plan[1]), plan[2])
                if "```letibot-card" in (plan[1] or ""):
                    # The session raised a card: head-api lists it as open until answered.
                    open_head_card(model, HEAD_OPEN_CARD)
                if "e2e-slow" in last_user_text(body.get("messages")):
                    # A long turn at a walking pace, listed as running until it ends or is stopped.
                    stop_event = threading.Event()
                    with STATUS_LOCK:
                        HEAD_STREAMS[model] = {"id": "turn-" + uuid.uuid4().hex[:8], "event": stop_event}
                    delay = SLOW_CHUNK_DELAY
            else:
                plan = reply_plan(body)
                if "e2e-think-md-slow" in last_user_text(body.get("messages")).lower():
                    delay = THINK_SLOW_DELAY
            if body.get("stream"):
                if stop_event is None:
                    return self.stream(completion_chunks(model, *plan), delay)
                try:
                    return self.stream(completion_chunks(model, *plan, stop_event), delay)
                finally:
                    with STATUS_LOCK:
                        HEAD_STREAMS.pop(model, None)
            return self.send_json(completion_json(model, *plan))
        if path == "/flaky/v1/chat/completions":
            return self.flaky(body or {})
        if path == "/broke/v1/chat/completions":
            global BROKE_HEALTHY
            if BROKE_HEALTHY:
                plan = reply_plan(body)
                if body.get("stream"):
                    return self.stream(completion_chunks(body.get("model"), *plan))
                return self.send_json(completion_json(body.get("model"), *plan))
            failure = provider_failure(body.get("model"))
            if failure is None:
                return self.send_json(
                    {"error": {"message": f"no model {body.get('model')}", "type": "invalid_request_error"}},
                    404,
                )
            return self.send_json(failure[1], failure[0], failure[2])
        interrupt = re.match(r"^/head/v1/sessions/([^/]+)/interrupt$", path)
        if interrupt:
            model = self.head_model(interrupt.group(1))
            if model is None:
                return None
            time.sleep(INTERRUPT_DELAY["ms"])
            with STATUS_LOCK:
                running = HEAD_STREAMS.get(model)
                if running is not None and not running["event"].is_set():
                    running["event"].set()
                    HEAD_INTERRUPTS.append(
                        {"model": model, "turn_id": running["id"], "interrupting": True, "t": time.time()}
                    )
                    return self.send_json({"interrupting": True, "turn_id": running["id"]}, 202)
                HEAD_INTERRUPTS.append(
                    {"model": model, "turn_id": None, "interrupting": False, "t": time.time()}
                )
            return self.send_json({"interrupting": False})
        if path == "/_mock/counter":
            # A fresh number for the MCP App spec, so its two presses are 1 and 2 on a reused stack.
            with COUNTER_LOCK:
                COUNTER_COUNTS.clear()
            return self.send_json({"ok": True})
        if path == "/_mock/imagegen":
            # A spec takes the image editor down and back (`{"down": true}`) and reads its edits.
            with IMAGEGEN_LOCK:
                if isinstance(body, dict) and "down" in body:
                    IMAGEGEN["down"] = bool(body.get("down"))
                if isinstance(body, dict) and body.get("reset"):
                    IMAGEGEN["edits"] = []
                    IMAGEGEN["segments"] = []
                if isinstance(body, dict) and body.get("segment") in ("ok", "slow", "stall", "down", "absent"):
                    IMAGEGEN["segment"] = body["segment"]
                state = {"down": IMAGEGEN["down"], "uploads": IMAGEGEN["uploads"], "edits": list(IMAGEGEN["edits"]),
                         "segment": IMAGEGEN["segment"], "segments": list(IMAGEGEN["segments"])}
            return self.send_json(state)
        if path == "/_mock/broke":
            BROKE_HEALTHY = bool((body or {}).get("healthy"))
            return self.send_json({"ok": True, "healthy": BROKE_HEALTHY})
        if path == "/head/v1/cards/answer":
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            status, payload = answer_head_card(body)
            return self.send_json(payload, status)
        if path == "/head/v1/cards/secret":
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            status, payload = answer_head_secret(body)
            return self.send_json(payload, status)
        session, tail = session_route(path)
        if session is not None:
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if tail in ("todos",):
                # Owner-only, and the board's own two doors: an add to the operator's half, a move of
                # a row a chat wrote. A model's row is `not_yours`.
                if not head_is_owner(self):
                    return self.send_fixture("sessions-403-not-owner.json")
                status, payload = write_head_todo(
                    unquote(session), body if isinstance(body, dict) else {}, move=self.command == "PATCH"
                )
                return self.send_json(payload, status)
            if tail == "model":
                llm = (body or {}).get("llm")
                when = (body or {}).get("when", "now")
                refusal = HEAD_MODEL_REFUSAL.get(session)
                if refusal is not None:
                    # A spec armed a refusal: answer it as head-api does, with its own sentence.
                    if refusal.get("code") == "window_too_small":
                        resident = refusal.get("resident", 526000)
                        window = refusal.get("window", 262144)
                        return self.send_json(
                            {
                                "error": {
                                    "code": "window_too_small",
                                    "resident": resident,
                                    "window": window,
                                    "message": (
                                        f"`{llm}` takes a {window} token window and this session "
                                        f"holds {resident}"
                                    ),
                                }
                            },
                            409,
                        )
                    return self.send_json(HEAD_MODEL_400[1], HEAD_MODEL_400[0])
                if not isinstance(llm, str) or llm not in {e["id"] for e in HEAD_LLMS}:
                    return self.send_json(HEAD_MODEL_400[1], HEAD_MODEL_400[0])
                if when not in ("now", "turn_end"):
                    return self.send_json({"error": {"message": "when must be now or turn_end"}}, 400)
                with SESSION_LOCK:
                    # At the turn end the session keeps running the old LLM until it gets there.
                    if when == "now":
                        session_run(session)["llm"] = llm
                return self.send_json({"current": llm, "applies": when})
            if tail == "mode":
                mode = (body or {}).get("mode")
                if not isinstance(mode, str) or not mode.strip():
                    return self.send_json({"error": {"message": "mode is required"}}, 400)
                if mode == "allow-all":
                    # The mode that needs consent is set by an answer on its own card, not here.
                    card = head_card(
                        "perm-mode-allow-all",
                        "The session needs permission",
                        "Allow all lets the session write anywhere this box allows.",
                        ["Allow", "Keep the current mode"],
                        kind="permission",
                        free_reply=False,
                    )
                    open_head_card(session, card)
                    return self.send_json({"pending_card": card["req_id"]}, 202)
                with SESSION_LOCK:
                    session_run(session)["mode"] = mode
                # The point as the daemon's `mode` row spells it: `writes-allowed` is `writes allowed`.
                return self.send_json({"mode": mode.replace("-", " ")})
            if tail == "visibility":
                visible = (body or {}).get("visible")
                if not isinstance(visible, bool):
                    # A body without the word is a broken caller, not a report of a hidden page: the
                    # daemon drops a session on the second one, so the two must not read the same.
                    return self.send_json(
                        {"error": {"code": "no_visible", "message": "visible is required"}}, 400
                    )
                with VISIBILITY_LOCK:
                    HEAD_VISIBILITY.append({"model": session, "visible": visible, "t": time.time()})
                return self.send_json({"visible": visible})
        if path == "/_mock/head/status":
            # The spec shapes what one session's status bar reads: its state, notice and measurement, and
            # the word its place in the queue was set to.
            # `context_tokens` and `context_window` are the same measurement under its older names.
            with SESSION_LOCK:
                for model, shape in (body or {}).items():
                    state = session_run(model)
                    ctx = dict(state["status"].get("ctx", {}))
                    for key in ("resident", "window", "cached_pct"):
                        if key in shape:
                            ctx[key] = shape[key]
                    if "context_tokens" in shape:
                        ctx["resident"] = shape["context_tokens"]
                    if "context_window" in shape:
                        ctx["window"] = shape["context_window"]
                    state["status"]["ctx"] = ctx
                    for key in ("state", "notice"):
                        if key in shape:
                            state["status"][key] = shape[key]
                            SESSION_SHAPED.setdefault(model, set()).add(key)
                    if "last_turn" in shape:
                        state["status"]["last_turn"] = shape["last_turn"]
                    if "priority" in shape:
                        state["priority"] = shape["priority"]
                    if "progress" in shape:
                        # What the running turn waits on: a phase and its facts, or null for none.
                        state["status"]["progress"] = shape["progress"]
                return self.send_json({"sessions": SESSION_RUN})
        if path == "/head/v1/sessions":
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            status, payload = head_start_session(body)
            return self.send_json(payload, status)
        if path == "/head/v1/folders/check":
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            status, payload = head_check_folder(body)
            return self.send_json(payload, status)
        if path == "/_mock/head/projects":
            # The spec seeds the projects, each with its sessions, seats, rooms and board rows.
            return self.send_json(seed_head_projects(body))
        if path.startswith("/head/v1/sessions/") and path.endswith("/wake"):
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            session_id = unquote(path[len("/head/v1/sessions/") : -len("/wake")])
            status, payload = wake_head_session(session_id, (body or {}).get("model"))
            return self.send_json(payload, status)
        if path == "/head/v1/rooms/blobs":
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            data = body if isinstance(body, (bytes, bytearray)) else b""
            name = unquote(self.headers.get("X-Filename") or "")
            status, payload = head_room_put_blob(bytes(data), name)
            return self.send_json(payload, status)
        room_tool = HEAD_ROOM_TOOL_PATH.match(path)
        if room_tool is not None and room_tool.group(2) in ("pins", "reactions"):
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            room = unquote(room_tool.group(1))
            refusal = head_room_refusal(room)
            if refusal is not None:
                return self.send_json(refusal[1], refusal[0])
            if room_tool.group(2) == "pins":
                status, payload = head_room_pin(room, body)
            else:
                status, payload = head_room_react(room, body)
            return self.send_json(payload, status)
        room_path = HEAD_ROOM_PATH.match(path)
        if room_path is not None:
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            # The author is whoever the key belongs to: head-api's seat is the operator's own, so no
            # field of the body names anyone else, and the room says so if a body tries.
            status, payload = head_room_post(unquote(room_path.group(1)), body)
            return self.send_json(payload, status)
        if path == "/_mock/head/rooms":
            # The spec seeds the rooms: which exist, who is in them, and what was said where.
            return self.send_json(seed_head_rooms(body))
        if path == "/_mock/head/rooms/replay":
            # `{"replay": true}`: every post answers an older line's seq and says nothing.
            HEAD_ROOM_REPLAY = bool((body or {}).get("replay"))
            return self.send_json({"replay": HEAD_ROOM_REPLAY})
        if path == "/_mock/head/rooms/mark":
            # A pin or reaction from another seat while the spec watches: state, then `event: mark`.
            status, payload = head_room_mark_from(body)
            return self.send_json(payload, status)
        if path == "/_mock/head/attention":
            return self.send_json(seed_head_attention(body))
        if path == "/head/v1/rooms/read":
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            if not HEAD_KEEPS_MARKS:
                return self.send_json({"error": {"message": f"no route {path}"}}, 404)
            status, payload = advance_head_marks(body)
            return self.send_json(payload, status)
        if path == "/_mock/head/rooms/say":
            # A line said by another seat while the spec watches: into the room, and to every stream.
            said = head_room_say(
                (body or {}).get("room") or "host",
                (body or {}).get("text") or "",
                author=(body or {}).get("author") or HEAD_ROOM_SEAT,
                kind=(body or {}).get("kind") or "session",
                to=(body or {}).get("to"),
                thread=(body or {}).get("thread"),
                refs=(body or {}).get("refs"),
                say=(body or {}).get("say") or "post",
            )
            return self.send_json({"seq": said["seq"]}, 201)
        if path == "/_mock/head/key":
            # `{"rejected": true}` makes every /head/ route answer head-api's 401 for a key it does
            # not know, as after a rotation; `false` takes it back.
            HEAD_KEY_REJECTED = bool((body or {}).get("rejected"))
            return self.send_json({"rejected": HEAD_KEY_REJECTED})
        seat_path = HEAD_SEAT_PATH.match(path)
        if seat_path is not None and seat_path.group(2) == "todos" and self.command == "POST":
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            if HEAD_SEAT_UNREACHABLE:
                return self.send_json(ROOM_UNREACHABLE, 503)
            status, payload = head_seat_file(unquote(seat_path.group(1)), body)
            return self.send_json(payload, status)
        answer_path = HEAD_SEAT_ANSWER_PATH.match(path)
        seat_path = HEAD_SEAT_PATH.match(path)
        if answer_path is not None or (
            seat_path is not None and seat_path.group(2) == "todos" and self.command == "PATCH"
        ):
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            if HEAD_SEAT_UNREACHABLE:
                return self.send_json(ROOM_UNREACHABLE, 503)
            if answer_path is not None:
                if self.command != "POST":
                    return self.send_json({"error": {"message": "wrong method"}}, 405)
                status, payload = head_seat_answer(unquote(answer_path.group(1)), body)
            else:
                status, payload = head_seat_move(unquote(seat_path.group(1)), body)
            return self.send_json(payload, status)
        if seat_path is not None and seat_path.group(2) == "messages":
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            if HEAD_SEAT_UNREACHABLE:
                return self.send_json(ROOM_UNREACHABLE, 503)
            text = (body or {}).get("text") if isinstance(body, dict) else None
            if not isinstance(text, str) or not text.strip():
                return self.send_json(
                    {
                        "error": {
                            "code": "invalid_request",
                            "message": "`text` is required: the line to say to the seat",
                        }
                    },
                    400,
                )
            status, payload = head_seat_say(unquote(seat_path.group(1)), text.strip())
            return self.send_json(payload, status)
        if path == "/_mock/head/seats":
            # The spec seeds the roster, each local board and each DM thread.
            return self.send_json(seed_head_seats(body))
        if path == "/_mock/head/seat-board":
            # A board that moved while the spec watches: stored, and said as `event: board`.
            # `fan: false` moves the board behind an open page's back, as a slow stream would.
            status, payload = head_seat_board_set(
                (body or {}).get("seat") or "",
                (body or {}).get("rows") or [],
                fan=(body or {}).get("fan", True) is not False,
            )
            return self.send_json(payload, status)
        if path == "/_mock/head/seat-message":
            # A DM the seat says back while the spec watches: stored, and said as `event: message`.
            seat_id = (body or {}).get("seat") or ""
            seat = seat_find(seat_id)
            status, payload = head_seat_say(
                seat_id,
                (body or {}).get("text") or "",
                author=(body or {}).get("author") or (seat["name"] if seat else seat_id),
                kind=(body or {}).get("kind") or ("session" if seat and seat["kind"] == "session" else "external"),
            )
            return self.send_json(payload, status)
        if path == "/_mock/head/sessions":
            # The spec seeds the store: the rows head-api holds, live ones and stored ones.
            seed_head_sessions((body or {}).get("sessions") or [])
            with SESSIONS_LOCK:
                return self.send_json(
                    {"sessions": [head_session_row(row) for row in HEAD_SESSIONS.values()]}
                )
        if path == "/_mock/head/children":
            # The spec seeds a session's subagents and each one's transcript rows, in transcript order.
            seed_head_children((body or {}).get("children") or [])
            with DRAWERS_LOCK:
                return self.send_json(
                    {"children": {model: [head_child_row(c) for c in rows] for model, rows in HEAD_CHILDREN.items()}}
                )
        if path == "/_mock/head/todos":
            # The spec seeds each session's board: `{model: [rows]}`.
            seed_head_todos(body or {})
            with DRAWERS_LOCK:
                return self.send_json({"todos": HEAD_TODOS, "writes": HEAD_TODO_WRITES})
        verb_path = HEAD_VERB_PATH.match(path)
        if verb_path and verb_path.group(2) == "verb":
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            line = body.get("line") if isinstance(body, dict) else None
            if not isinstance(line, str) or not line.strip():
                return self.send_json(
                    {"error": {"code": "line_required", "message": "a verb line is required"}},
                    400,
                )
            # The route names the session percent-encoded, as a path segment; head-api reads it decoded.
            status, payload = head_verb_run(unquote(verb_path.group(1)), line.strip())
            return self.send_json(payload, status)
        if path == "/_mock/head/cards":
            # The spec seeds open cards for a session model.
            with CARDS_LOCK:
                for model, cards in (body or {}).items():
                    if model.startswith("_"):
                        continue
                    HEAD_CARDS[model] = [
                        head_card(
                            c.get("req_id"),
                            c.get("title", "The session asks a question"),
                            c.get("body", ""),
                            c.get("choices", []),
                            kind=c.get("kind", "question"),
                            free_reply=c.get("free_reply", True),
                            created_ms=c.get("created_ms"),
                            owner=c.get("owner", "session"),
                            seat=c.get("seat"),
                            seat_id=c.get("seat_id"),
                            board_row=c.get("board_row"),
                            allow_always_hidden=c.get("allow_always_hidden"),
                            masked=c.get("masked"),
                            advice=c.get("advice"),
                        )
                        for c in cards
                    ]
                    # `follow` is the spec's word on whether that card's turn is still running; it
                    # is not part of head-api's card shape, so it is kept out of the card itself.
                    for c in cards:
                        key = (model, c.get("req_id"))
                        if c.get("follow") is True:
                            HEAD_FOLLOW.add(key)
                        else:
                            HEAD_FOLLOW.discard(key)
                return self.send_json({"cards": HEAD_CARDS})
        if path == "/_mock/head/notice":
            # The spec sets a session's latest notice by hand; null clears it.
            with STATUS_LOCK:
                for model, notice in (body or {}).items():
                    if notice is None:
                        HEAD_NOTICES.pop(model, None)
                    else:
                        HEAD_NOTICES[model] = notice
                return self.send_json({"notices": HEAD_NOTICES})
        if path == "/_mock/head/llms":
            # The doors every session's model list answers with, until the next reset.
            with SESSION_LOCK:
                HEAD_LLMS[:] = [m for m in (body or {}).get("models", []) if isinstance(m, dict) and m.get("id")]
            return self.send_json({"models": HEAD_LLMS})
        if path == "/_mock/head/history":
            # A session's stored rows for `GET …/history`; an empty list clears them.
            with STATUS_LOCK:
                for model, items in (body or {}).items():
                    HEAD_HISTORY[model] = list(items or [])
                return self.send_json({"history": {k: len(v) for k, v in HEAD_HISTORY.items()}})
        if path == "/_mock/head/interrupt-delay":
            INTERRUPT_DELAY["ms"] = max(0.0, float((body or {}).get("ms") or 0)) / 1000
            return self.send_json({"ms": INTERRUPT_DELAY["ms"] * 1000})
        if path == "/_mock/head/tool":
            # A spec's letibot-tool fence: the row's output and target, as the fence carries them.
            with CARDS_LOCK:
                HEAD_TOOL.clear()
                HEAD_TOOL.update(body or {})
            return self.send_json({"tool": HEAD_TOOL})
        if path == "/_mock/head/tool-full":
            # The whole call the payload route answers for one id; a body with no id clears it.
            global HEAD_TOOL_FULL
            with CARDS_LOCK:
                HEAD_TOOL_FULL = body if isinstance(body, dict) and body.get("id") else None
            return self.send_json({"tool_full": HEAD_TOOL_FULL})
        if path == "/_mock/head/card":
            # The card the chat completion's fence raises, until the next reset.
            with CARDS_LOCK:
                HEAD_CARD.clear()
                HEAD_CARD.update(body or {})
                rebuild_open_card()
            return self.send_json({"card": HEAD_CARD})
        if path == "/_mock/head/models":
            with CARDS_LOCK:
                HEAD_MODELS[:] = [m for m in (body or {}).get("models", []) if isinstance(m, str) and m.strip()]
            return self.send_json({"models": HEAD_MODELS})
        if path == "/_mock/head/model_refusal":
            # The refusal one session's next model switch answers with: the golden for
            # `unknown_model`, or the counts for `window_too_small`. `{}` puts it back.
            for model, refusal in (body or {}).items():
                if refusal:
                    HEAD_MODEL_REFUSAL[model] = refusal
                else:
                    HEAD_MODEL_REFUSAL.pop(model, None)
            return self.send_json({"refusals": HEAD_MODEL_REFUSAL})
        if path == "/_mock/head/selection-unsupported":
            # `{model, on}`: that session's head-api answers as one whose daemon has no selections.
            with SELECTION_LOCK:
                if body.get("on", True):
                    HEAD_SELECTION_UNSUPPORTED.add(body.get("model", ""))
                else:
                    HEAD_SELECTION_UNSUPPORTED.discard(body.get("model", ""))
            return self.send_json({"unsupported": sorted(HEAD_SELECTION_UNSUPPORTED)})
        if path.startswith("/_mock/head/selection/"):
            # The other head (the TUI) writes the session's selection; head-api pushes the change.
            model = unquote(path[len("/_mock/head/selection/") :])
            with SELECTION_LOCK:
                status, payload = write_selection(model, body)
            if status == 200:
                notify_selection(model)
            return self.send_json(payload, status)
        if path == "/_mock/head/reset":
            with PROBE_LOCK:
                PROBE_CALLS.clear()
            seed_head_attention({"reset_marks": True})
            with CARDS_LOCK, SESSIONS_LOCK:
                HEAD_CARDS.clear()
                HEAD_ANSWERS.clear()
                HEAD_FOLLOW.clear()
                HEAD_TURN_LIVE.clear()
                FOLLOWS.clear()
                with LONG_TURN_LOCK:
                    HEAD_LONG_TURN.clear()
                HEAD_TOOL.clear()
                HEAD_TOOL.update(HEAD_TOOL_DEFAULT)
                HEAD_TOOL_FULL = None
                HEAD_CARD.clear()
                HEAD_CARD.update(HEAD_CARD_DEFAULT)
                rebuild_open_card()
            with STATUS_LOCK:
                HEAD_NOTICES.clear()
                HEAD_HISTORY.clear()
                HEAD_INTERRUPTS.clear()
            INTERRUPT_DELAY["ms"] = 0.0
            with SESSION_LOCK:
                SESSION_RUN.clear()
                SESSION_SHAPED.clear()
                HEAD_LLMS[:] = [dict(m) for m in HEAD_LLMS_SEEDED]
            HEAD_MODEL_REFUSAL.clear()
            with SESSIONS_LOCK:
                HEAD_SESSIONS.clear()
                HEAD_WAKEUPS.clear()
                HEAD_MODELS[:] = HEAD_MODELS_SEEDED
            HEAD_VERBS_RUN.clear()
            with SELECTION_LOCK:
                HEAD_SELECTION.clear()
                HEAD_SELECTION_UNSUPPORTED.clear()
            with DRAWERS_LOCK:
                HEAD_CHILDREN.clear()
                HEAD_TODOS.clear()
                HEAD_TODO_WRITES.clear()
            with ROOMS_LOCK:
                HEAD_ROOMS.clear()
                HEAD_ROOM_FOREIGN.clear()
                HEAD_ROOM_SPOKEN.clear()
                HEAD_ROOM_SEATS.clear()
                HEAD_ROOM_BLOBS.clear()
                HEAD_ROOMS[DM_ROOM] = new_room_state()
                for inbox in ROOM_SUBSCRIBERS:
                    inbox.put(None)
                global HEAD_ROOM_UNREACHABLE, HEAD_ROOM_WHO, HEAD_ROOM_NO_BEFORE
                HEAD_ROOM_UNREACHABLE = False
                HEAD_ROOM_NO_BEFORE = False
                HEAD_ROOM_REPLAY = False
                HEAD_ROOM_WHO = True
                HEAD_KEY_REJECTED = False
            with VISIBILITY_LOCK:
                HEAD_VISIBILITY.clear()
            with SEATS_LOCK:
                for inbox in SEAT_SUBSCRIBERS:
                    inbox.put(None)
                HEAD_SEAT_UNREACHABLE = False
            reset_head_seats()
            seed_head_projects({})
            HEAD_STARTS.clear()
            return self.send_json({"ok": True})
        if path.startswith("/push"):
            # A push service only relays: it answers 201 and keeps the encrypted body in the log.
            return self.send_json({"ok": True}, 201)
        if path == "/v1/audio/speech":
            return self.send_bytes(wav_silence(), "audio/wav")
        if path == "/v1/audio/transcriptions":
            # A take may carry the words it stands for after `e2e-say:`, so a spec can speak a request.
            said = re.search(rb"e2e-say:([^\x00\r\n]{1,200})", body if isinstance(body, bytes) else b"")
            if said:
                return self.send_json({"text": said.group(1).decode("utf-8", "replace").strip()})
            return self.send_json({"text": "hello from the e2e microphone"})
        if path == "/imagegen/segment":
            return self.segment(body if isinstance(body, dict) else {})
        if path == "/imagegen/mcp" and IMAGEGEN["down"]:
            # The editor is down: every call to it fails as an unreachable server's would.
            msgs = body if isinstance(body, list) else [body]
            if any(isinstance(m, dict) and m.get("method") == "tools/call" for m in msgs):
                return self.send_json({"error": "image editor down"}, 503)
        if path in MCP_SERVERS:
            msgs = body if isinstance(body, list) else [body]
            out = [r for r in (mcp_handle(path, m) for m in msgs if isinstance(m, dict)) if r]
            headers = {"Mcp-Session-Id": self.headers.get("Mcp-Session-Id") or uuid.uuid4().hex}
            if not out:
                self.send_response(202)
                self.send_header("Content-Length", "0")
                for k, v in headers.items():
                    self.send_header(k, v)
                self.end_headers()
                return None
            return self.send_json(out if isinstance(body, list) else out[0], headers=headers)
        return self.send_json({"error": "not found", "path": path}, 404)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    print(f"mock listening on {PORT}", flush=True)
    server.serve_forever()
