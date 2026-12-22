"""Deterministic stand-ins for everything staging LibreChat talks to.

/v1/...            OpenAI-compatible chat (streaming, reasoning and tool-call deltas), speech
/broke/v1/...      a provider in trouble: each model answers with one HTTP error
/head/v1/...       a letibot head-api: session models with letibot-card / letibot-tool /
                    letibot-notice fences, /sessions/{model}/interrupt and /status, and the
                    owner-only session, host and folder lists and a session wake. A prompt naming
                    a file change (e2e-diff-edit, e2e-diff-write) is answered with head-api's own
                    completion golden, event for event
/cad/mcp           MCP server with a CAD tool returning an STL, its SCAD source and a PNG
/imagegen/mcp      MCP server with image generate, upload and edit tools returning PNGs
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

PORT = int(os.environ.get("MOCK_PORT", "8000"))
CHUNK_DELAY = float(os.environ.get("MOCK_CHUNK_DELAY", "0.03"))
# A real model takes a moment before its first token.
FIRST_TOKEN_DELAY = float(os.environ.get("MOCK_FIRST_TOKEN_DELAY", "0"))
HEAD_SESSION = "e2e-session@staging"
# Further sessions so cards can wait in a conversation the browser is not looking at, one per
# spec that needs its own count.
NOTICE_SESSION = "notices@staging"
HEAD_MODELS = [HEAD_SESSION, "artifacts@staging", "notes@staging", "boardcards@staging", NOTICE_SESSION, "secrets@staging", "modelmode@staging", "follow@staging", "switcher@staging", "verbs@staging"]
# A wake adds the session it made live to that list; the control reset puts it back to this.
HEAD_MODELS_SEEDED = list(HEAD_MODELS)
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

# The session state of each model: its latest unresolved notice, the slow stream in flight (its
# turn id and the event an interrupt sets), and every interrupt it took.
HEAD_NOTICES = {}
HEAD_STREAMS = {}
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
# What head-api says about a session the spec has not shaped: a run in flight, a sixth of the way
# into its window.
HEAD_STATUS_DEFAULT = {"state": "running", "notice": None, "context_tokens": 41234}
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
HEAD_SESSION_CONTROL = ("archived", "held")
# Every verb line the mock ran, so a spec can tell a picked verb from a typed prompt.
HEAD_VERBS_RUN = []


def head_fixture_json(name):
    """A parity fixture as JSON: line 1 is `HTTP/1.1 <status>`, the rest the body head-api sent."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "head_api", name)
    with open(path, encoding="utf-8") as handle:
        status, _, body = handle.read().partition("\n")
    return int(status.split()[1]), json.loads(body)


HEAD_VERBS_STATUS, HEAD_VERBS = head_fixture_json("verbs-list.json")
HEAD_ALLOWED_VERBS = {entry["verb"] for entry in HEAD_VERBS["verbs"]}
# The daemon knows these and a chat may never run them: the operator's own commands.
HEAD_DENIED_VERBS = {"login", "logout", "quit", "exit", "pair"}
HEAD_VERB_REPLIES = {
    "compact": head_fixture_json("verb-run-compact.json")[1],
    "effort": head_fixture_json("verb-run-effort.json")[1],
}
# `/head/v1/sessions/<model>/verbs` lists what a chat may run; `/verb` runs one line of it.
HEAD_VERB_PATH = re.compile(r"^/head/v1/sessions/([^/]+)/(verbs|verb)$")

# The streaming completions head-api answered a turn that changed files with, replayed for a
# prompt carrying the marker: an edit of an existing file, a new file. A spec seeds nothing.
COMPLETION_GOLDENS = {
    "e2e-diff-edit": "completion-edit-diff.sse",
    "e2e-diff-write": "completion-write-new-file.sse",
}
# What a golden's placeholders become here. The ids are fixed: nothing a spec reads depends on them.
GOLDEN_VALUES = {
    "chatcmpl-<id>": "chatcmpl-e2e-diff-1",
    "<created>": "1734567890",
    "<session>": "e2e-session-id",
    "<turn_id>": "turn-e2e-1",
    "<workspace>": HEAD_WORKSPACE,
}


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
    """A streaming golden's `data:` payloads in order, `[DONE]` last, its placeholders filled."""
    values = {**GOLDEN_VALUES, "<model>": model, "<model_id>": model}
    lines = []
    for raw in golden_body(name).split("\n"):
        if not raw.startswith("data: "):
            continue
        line = raw[6:]
        for placeholder, value in values.items():
            line = line.replace(placeholder, value)
        lines.append(line)
    return lines


def golden_content(name, model=""):
    """What the golden's content deltas add up to: the message a chat client saves."""
    return "".join(
        json.loads(line)["choices"][0]["delta"].get("content", "")
        for line in golden_lines(name, model)
        if line != "[DONE]"
    )


def head_verb_run(model, line):
    """What the daemon answers one verb line with, replaying the fixture reply its verb owns."""
    parts = line.split()
    word = parts[0].lstrip("/") if parts else ""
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


def mermaid_reply():
    return "Here is the flow:\n\n```mermaid\ngraph TD\n  Start[e2e start] --> Check{ok?}\n  Check -->|yes| Done[e2e done]\n  Check -->|no| Start\n```\n"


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


def reply_plan(body):
    """Return (reasoning, text, tool_call) for an OpenAI chat request."""
    messages = body.get("messages") or []
    users = user_texts(messages)
    user = users[-1] if users else ""
    system = system_text(messages)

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

    if after_tool_result(messages):
        return None, "Tool finished: e2e tool result received.", None

    if "e2e-cad" in low:
        name = find_tool(body, "render_scad", "cad")
        if name:
            return None, None, (name, {"source": SCAD, "name": "e2e-cube"})

    if "e2e-image" in low:
        name = find_tool(body, "generate_image") or find_tool(body, "image")
        if name:
            return None, None, (name, {"prompt": "e2e image"})

    if "e2e-mermaid" in low:
        return None, mermaid_reply(), None

    if "e2e-reason" in low:
        return "Thinking about the e2e request step by step.", "Reasoned answer: 42.", None

    snippet = " ".join(user.split())[:80]
    return None, f"Mock reply: {snippet}", None


def chunk_text(text, size=12):
    return [text[i : i + size] for i in range(0, len(text), size)] or [""]


# What the mock's follow-on completion streams: the rest of the turn the answered card held open.
FOLLOW_TEXT = "after-the-card"


def is_follow_request(body):
    """Whether this completion is the follow-on a card answer asked for, not an answer to a prompt."""
    marker = body.get("letibot") if isinstance(body, dict) else None
    return isinstance(marker, dict) and marker.get("follow") is True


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
        name, args = tool_call
        call_id = "call_" + uuid.uuid4().hex[:10]
        raw = json.dumps(args)
        yield wrap({"tool_calls": [{"index": 0, "id": call_id, "type": "function", "function": {"name": name, "arguments": ""}}]})
        for piece in chunk_text(raw, 24):
            yield wrap({"tool_calls": [{"index": 0, "function": {"arguments": piece}}]})
        yield wrap({}, "tool_calls")
        return
    for piece in text_pieces(text or ""):
        # An interrupt ends the turn: head-api closes the stream itself, saying so.
        if stop_event is not None and stop_event.is_set():
            yield wrap({"content": "\n\n_Stopped._"})
            break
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


def completion_json(model, reasoning, text, tool_call):
    message = {"role": "assistant", "content": text or ""}
    if reasoning:
        message["reasoning_content"] = reasoning
    finish = "stop"
    if tool_call:
        name, args = tool_call
        message["content"] = None
        message["tool_calls"] = [
            {"id": "call_" + uuid.uuid4().hex[:10], "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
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

HEAD_TOOL = {
    "version": 1,
    "id": "call_read_1",
    "name": "read",
    "target": "notes.txt",
    "outcome": "ok",
    "summary": "1| 412 passed",
    "output": "     1| 412 passed\n",
}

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
HEAD_CARD_DEFAULT = json.loads(json.dumps(HEAD_CARD))
HEAD_MODELS_DEFAULT = list(HEAD_MODELS)


def rebuild_open_card():
    """HEAD_OPEN_CARD mirrors HEAD_CARD: the chat completion's fence raises it as open."""
    HEAD_OPEN_CARD["title"] = HEAD_CARD["title"]
    HEAD_OPEN_CARD["body"] = HEAD_CARD["body"]
    HEAD_OPEN_CARD["choices"] = [
        {"index": i + 1, "label": c["label"]} for i, c in enumerate(HEAD_CARD["options"])
    ]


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
    return card


def open_head_card(model, card):
    """Add a card to the model's open list once, by req_id."""
    with CARDS_LOCK:
        cards = HEAD_CARDS.setdefault(model, [])
        if not any(c["req_id"] == card["req_id"] for c in cards):
            cards.append(card)


def session_run(model):
    """What a session runs now: its LLM, the mode it was set to, and its reported status. Caller
    holds SESSION_LOCK when it writes."""
    state = SESSION_RUN.get(model)
    if state is None:
        status = dict(HEAD_STATUS_DEFAULT)
        status["context_window"] = next(
            (entry["window"] for entry in HEAD_LLMS if entry["id"] == HEAD_DEFAULT_LLM), None
        )
        state = {"llm": HEAD_DEFAULT_LLM, "mode": None, "status": status}
        SESSION_RUN[model] = state
    return state


def session_route(path, prefix="/head/v1/sessions/"):
    """`/head/v1/sessions/<model>/<tail>` as (model, tail). The model arrives percent-encoded."""
    if not path.startswith(prefix):
        return None, None
    raw, _, tail = path[len(prefix) :].partition("/")
    return (unquote(raw), tail) if raw else (None, None)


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


def head_status(model):
    """`GET /sessions/{model}/status`: the session's state and its latest unresolved notice.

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
        row = {"model": model, "llm": run["llm"], **run["status"]}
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
    }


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
            if given.get("archived"):
                row["archived"] = True
            if given.get("held"):
                row["held"] = True
            HEAD_SESSIONS[session_id] = row


def head_reply(body):
    """The session's reply: its cards and tool rows, or the notice a prompt marker asks for."""
    user = last_user_text(body.get("messages")).strip()
    model = body.get("model") or HEAD_SESSION
    minute = 60_000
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
ROOMS_LOCK = threading.Lock()
HEAD_ROOMS = {}
# Rooms of another box: they are not this seat's to read, and the room says so with its own code.
HEAD_ROOM_FOREIGN = set()
# Every line said through any door, in order, so a spec can read what the stream carried.
HEAD_ROOM_SPOKEN = []
# One queue per open `/rooms/events` connection. What a stream carries is marked *seen* for the
# seat, as the coordinator marks it; `unread` is the cursor's business and nothing here moves it.
ROOM_SUBSCRIBERS = []
# The seat a seeded line is said from: an outside seat, so the operator's own lines stand out.
HEAD_ROOM_SEAT = "writer@box2"
# No coordinator at this socket: every room route then answers the room's 503, naming it.
HEAD_ROOM_SOCKET = "/run/letibot/room.sock"
HEAD_ROOM_UNREACHABLE = False
ROOM_KEEPALIVE_S = 15.0
ROOM_TEXT_CAP = 4000
# The `kind` words a post may name; any other word is refused before a frame is sent.
ROOM_POST_KINDS = ("post", "fyi", "ask", "blocker", "decision", "announce")
# A room is `host`, `dm` or `project/<key>`; the id may hold a slash, so it is the whole segment.
HEAD_ROOM_PATH = re.compile(r"^/head/v1/rooms/(.+)/messages$")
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


def head_room_row(room):
    """One room as `GET /rooms` lists it: who is in it, and where its seat stands."""
    state = HEAD_ROOMS[room]
    return {
        "room": room,
        "members": state["members"],
        "last_seq": state["next"] - 1,
        "unread": len(state["unread"]),
    }


def head_room_rows():
    with ROOMS_LOCK:
        return [head_room_row(room) for room in sorted(HEAD_ROOMS)]


def head_room_read(room, since=0, last=None, thread=None):
    """A room's lines, oldest first: those said after `since`, the newest `last` of them, and one
    `thread` by its root `seq` when named. Reading marks nothing seen."""
    with ROOMS_LOCK:
        state = HEAD_ROOMS.get(room)
        if state is None:
            return None
        rows = [line for line in state["lines"] if line["seq"] > since]
        if thread is not None:
            rows = [line for line in rows if line["seq"] == thread or line["thread"] == thread]
        if last is not None:
            rows = rows[-last:]
        return {
            "messages": [dict(line) for line in rows],
            # The room's counter, not its last row: a DM said from here took a seq and left no row.
            "last_seq": state["next"] - 1,
        }


def head_room_say(room, text, author=HEAD_ROOM_SEAT, kind="session", to=None, thread=None, unread=True):
    """Say one line in a room and carry it to every open stream. The room's own seat is the author's,
    so a line posted through the API is authored `operator` and a seeded one is not."""
    with ROOMS_LOCK:
        state = HEAD_ROOMS.setdefault(room, {"members": 3, "lines": [], "unread": set(), "next": 1})
        # The room's own counter: monotonic, so a seq a DM took is never handed to another line.
        seq = state["next"]
        state["next"] = seq + 1
        row = {
            "seq": seq,
            "ts": int(time.time()),
            "author": author,
            "kind": kind,
            "to": to,
            "thread": thread,
            "text": text,
        }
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


def seed_head_rooms(payload):
    """The spec seeds the rooms it wants to read: the rooms, their members and their lines."""
    global HEAD_ROOM_UNREACHABLE
    with ROOMS_LOCK:
        HEAD_ROOMS.clear()
        HEAD_ROOM_FOREIGN.clear()
        HEAD_ROOM_SPOKEN.clear()
        HEAD_ROOM_UNREACHABLE = bool((payload or {}).get("unreachable"))
        for room in (payload or {}).get("foreign") or []:
            HEAD_ROOM_FOREIGN.add(room)
        for entry in (payload or {}).get("rooms") or []:
            name = entry.get("room")
            if not isinstance(name, str) or not name:
                continue
            state = {"members": int(entry.get("members", 3)), "lines": [], "unread": set(), "next": 1}
            HEAD_ROOMS[name] = state
            for line in entry.get("lines") or []:
                seq = state["next"]
                state["next"] = seq + 1
                row = {
                    "seq": seq,
                    "ts": int(line.get("ts") or time.time()),
                    "author": line.get("author") or HEAD_ROOM_SEAT,
                    "kind": line.get("kind") or "session",
                    "to": line.get("to"),
                    "thread": line.get("thread"),
                    "text": line.get("text") or "",
                }
                state["lines"].append(row)
                if line.get("unread", True):
                    state["unread"].add(seq)
                HEAD_ROOM_SPOKEN.append(dict(row, room=name))
        return {"rooms": [head_room_row(room) for room in sorted(HEAD_ROOMS)]}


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
    text = (body or {}).get("text")
    text = text if isinstance(text, str) else ""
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
    )
    if to is not None:
        # A `to` is a DM, not a line in the room it was addressed from: the room answers the seq and
        # leaves its own log alone. The line is taken back out, and the seq stands.
        with ROOMS_LOCK:
            HEAD_ROOMS[room]["lines"].remove(row)
            HEAD_ROOM_SPOKEN.remove(dict(row, room=room))
    return ROOM_POST_STATUS, {"seq": row["seq"]}


def room_int(query, name):
    """One whole number of a query, or None when the query names none."""
    raw = (query.get(name) or [""])[0]
    return int(raw) if raw.isdigit() else None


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
    }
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


def image_result(args):
    return {
        "content": [
            {"type": "image", "data": base64.b64encode(PNG_IMAGE).decode(), "mimeType": "image/png"},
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
    return {
        "content": [
            {
                "type": "text",
                "text": f"Uploaded {len(data)} bytes of {mime} as img-e2e-upl1 (sha256 {digest}).",
            }
        ]
    }


def image_edit_result(args):
    args = args or {}
    image_id = args.get("image_id") or "img-unknown"
    instruction = args.get("instruction") or ""
    return {
        "content": [
            {"type": "text", "text": f"Edited {image_id} to img-e2e-edit1: {instruction}."},
            {"type": "image", "data": base64.b64encode(PNG_IMAGE).decode(), "mimeType": "image/png"},
        ]
    }


MCP_SERVERS = {
    "/cad/mcp": ("e2e-cad", CAD_TOOLS, {"render_scad": cad_result}),
    "/imagegen/mcp": (
        "e2e-imagegen",
        IMAGE_TOOLS,
        {"generate_image": image_result, "image_upload": image_upload_result, "image_edit": image_edit_result},
    ),
}


def mcp_handle(path, msg):
    name, tools, handlers = MCP_SERVERS[path]
    method = msg.get("method")
    mid = msg.get("id")
    if mid is None:
        return None
    if method == "initialize":
        version = (msg.get("params") or {}).get("protocolVersion") or "2025-03-26"
        result = {
            "protocolVersion": version,
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": name, "version": "1.0.0"},
        }
    elif method == "tools/list":
        result = {"tools": tools}
    elif method == "tools/call":
        params = msg.get("params") or {}
        handler = handlers.get(params.get("name"))
        if not handler:
            return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32602, "message": "unknown tool"}}
        result = handler(params.get("arguments"))
    elif method == "ping":
        result = {}
    elif method in ("resources/list", "prompts/list", "resources/templates/list"):
        key = method.split("/")[0] if method != "resources/templates/list" else "resourceTemplates"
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
        # A card value never enters the log a spec reads: only whether one was sent.
        if self.path.split("?")[0] == "/head/v1/cards/secret" and isinstance(body, dict):
            entry["body"] = {
                "model": body.get("model"),
                "req_id": body.get("req_id"),
                "has_value": isinstance(body.get("value"), str) and body.get("value") != "",
                "refuse": body.get("refuse") is True,
            }
        with LOG_LOCK:
            LOG.append(entry)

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

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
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
            return self.send_json({"rooms": head_room_rows()})
        if path == "/head/v1/rooms/events":
            return self.room_events_stream()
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
                    self.wfile.write(f"event: message\ndata: {json.dumps(row)}\n\n".encode())
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            with ROOMS_LOCK:
                if inbox in ROOM_SUBSCRIBERS:
                    ROOM_SUBSCRIBERS.remove(inbox)
        self.close_connection = True

    def do_GET(self):
        path = self.path.split("?")[0]
        query = parse_qs(urlparse(self.path).query)
        self.record(None)
        if path in ("/health", "/"):
            return self.send_json({"ok": True})
        if path == "/_log":
            with LOG_LOCK:
                return self.send_json(list(LOG))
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
            return self.send_json(state)
        if path == "/v1/models":
            ids = ["mock-chat", "mock-chat-2", "mock-text", "mock-title"]
            return self.send_json({"object": "list", "data": [{"id": i, "object": "model", "owned_by": "e2e"} for i in ids]})
        if path == "/broke/v1/models":
            return self.send_json(
                {"object": "list", "data": [{"id": i, "object": "model", "owned_by": "broke"} for i in BROKE_MODELS]}
            )
        if path == "/head/v1/models":
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            return self.send_json(
                {"object": "list", "data": [{"id": i, "object": "model", "owned_by": "letibot"} for i in HEAD_MODELS]}
            )
        if path == "/head/v1/cards":
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            model = (query.get("model") or [""])[0]
            with CARDS_LOCK:
                return self.send_json({"cards": list(HEAD_CARDS.get(model, []))})
        if path == "/head/v1/rooms" or path.startswith("/head/v1/rooms/"):
            return self.rooms_route(path, query)
        session, tail = session_route(path)
        if session is not None:
            if not (self.headers.get("Authorization") or "").startswith("Bearer "):
                return self.send_json({"error": {"message": "no token"}}, 401)
            model = self.head_model(session)
            if model is None:
                return None
            if tail == "models":
                with SESSION_LOCK:
                    current = session_run(model)["llm"]
                return self.send_json({"current": current, "models": list(HEAD_LLMS)})
            if tail == "status":
                return self.send_json(head_status(model))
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

    def do_DELETE(self):
        self.record(None)
        self.send_json({})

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

    def do_POST(self):
        path = self.path.split("?")[0]
        body = self.read_body()
        self.record(body if isinstance(body, dict) else {"bytes": len(body)})
        if path in ("/v1/chat/completions", "/head/v1/chat/completions"):
            model = body.get("model") or "mock-chat"
            stop_event = None
            delay = CHUNK_DELAY
            if is_follow_request(body):
                # The follow-on of an answered card: no prompt, the rest of that turn (nothing, once
                # the session has run out of turn). It only ever streams.
                if not body.get("stream"):
                    return self.send_json({"error": "follow_needs_stream"}, 400)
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
            if path.startswith("/head"):
                golden = completion_golden(last_user_text(body.get("messages")).strip())
                if golden is not None and body.get("stream"):
                    # head-api's own answer to a turn that changed a file, event for event.
                    return self.stream_lines(golden_lines(golden, model))
                plan = (
                    (None, golden_content(golden, model), None)
                    if golden is not None
                    else (None, head_reply(body), None)
                )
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
            if body.get("stream"):
                if stop_event is None:
                    return self.stream(completion_chunks(model, *plan))
                try:
                    return self.stream(completion_chunks(model, *plan, stop_event), delay)
                finally:
                    with STATUS_LOCK:
                        HEAD_STREAMS.pop(model, None)
            return self.send_json(completion_json(model, *plan))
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
            if tail == "model":
                llm = (body or {}).get("llm")
                when = (body or {}).get("when", "now")
                if not isinstance(llm, str) or llm not in {e["id"] for e in HEAD_LLMS}:
                    return self.send_json({"error": {"message": "unknown_model"}}, 400)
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
                return self.send_json({"mode": mode})
        if path == "/_mock/head/status":
            # The spec shapes what one session's status bar reads: its state, notice and context.
            with SESSION_LOCK:
                for model, shape in (body or {}).items():
                    state = session_run(model)
                    for key in ("state", "notice", "context_tokens", "context_window"):
                        if key in shape:
                            state["status"][key] = shape[key]
                            SESSION_SHAPED.setdefault(model, set()).add(key)
                return self.send_json({"sessions": SESSION_RUN})
        if path.startswith("/head/v1/sessions/") and path.endswith("/wake"):
            if not head_token(self):
                return self.send_json({"error": {"message": "no token"}}, 401)
            if not head_is_owner(self):
                return self.send_fixture("sessions-403-not-owner.json")
            session_id = unquote(path[len("/head/v1/sessions/") : -len("/wake")])
            status, payload = wake_head_session(session_id, (body or {}).get("model"))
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
        if path == "/_mock/head/rooms/say":
            # A line said by another seat while the spec watches: into the room, and to every stream.
            said = head_room_say(
                (body or {}).get("room") or "host",
                (body or {}).get("text") or "",
                author=(body or {}).get("author") or HEAD_ROOM_SEAT,
                kind=(body or {}).get("kind") or "session",
                thread=(body or {}).get("thread"),
            )
            return self.send_json({"seq": said["seq"]}, 201)
        if path == "/_mock/head/sessions":
            # The spec seeds the store: the rows head-api holds, live ones and stored ones.
            seed_head_sessions((body or {}).get("sessions") or [])
            with SESSIONS_LOCK:
                return self.send_json(
                    {"sessions": [head_session_row(row) for row in HEAD_SESSIONS.values()]}
                )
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
        if path == "/_mock/head/interrupt-delay":
            INTERRUPT_DELAY["ms"] = max(0.0, float((body or {}).get("ms") or 0)) / 1000
            return self.send_json({"ms": INTERRUPT_DELAY["ms"] * 1000})
        if path == "/_mock/head/tool":
            # A spec's letibot-tool fence: the row's output and target, as the fence carries them.
            with CARDS_LOCK:
                HEAD_TOOL.clear()
                HEAD_TOOL.update(body or {})
            return self.send_json({"tool": HEAD_TOOL})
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
        if path == "/_mock/head/reset":
            with CARDS_LOCK, SESSIONS_LOCK:
                HEAD_CARDS.clear()
                HEAD_ANSWERS.clear()
                HEAD_FOLLOW.clear()
                HEAD_TURN_LIVE.clear()
                FOLLOWS.clear()
                HEAD_TOOL.clear()
                HEAD_TOOL.update(HEAD_TOOL_DEFAULT)
                HEAD_CARD.clear()
                HEAD_CARD.update(HEAD_CARD_DEFAULT)
                rebuild_open_card()
            with STATUS_LOCK:
                HEAD_NOTICES.clear()
                HEAD_INTERRUPTS.clear()
            INTERRUPT_DELAY["ms"] = 0.0
            with SESSION_LOCK:
                SESSION_RUN.clear()
                SESSION_SHAPED.clear()
            with SESSIONS_LOCK:
                HEAD_SESSIONS.clear()
                HEAD_WAKEUPS.clear()
                HEAD_MODELS[:] = HEAD_MODELS_SEEDED
            HEAD_VERBS_RUN.clear()
            with ROOMS_LOCK:
                HEAD_ROOMS.clear()
                HEAD_ROOM_FOREIGN.clear()
                HEAD_ROOM_SPOKEN.clear()
                for inbox in ROOM_SUBSCRIBERS:
                    inbox.put(None)
                global HEAD_ROOM_UNREACHABLE
                HEAD_ROOM_UNREACHABLE = False
            return self.send_json({"ok": True})
        if path.startswith("/push"):
            # A push service only relays: it answers 201 and keeps the encrypted body in the log.
            return self.send_json({"ok": True}, 201)
        if path == "/v1/audio/speech":
            return self.send_bytes(wav_silence(), "audio/wav")
        if path == "/v1/audio/transcriptions":
            return self.send_json({"text": "hello from the e2e microphone"})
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
