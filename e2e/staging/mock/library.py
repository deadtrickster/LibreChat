"""The library service as the staging stack sees it: cited pages, fact-check and shares.

A drawn page stands in for a book page: grey text lines on white, the cited lines boxed by the
same fractions the real service returns. Shares move one state per status read.
"""
import hashlib
import struct
import threading
import zlib

TOKEN = "e2e-library"
PAGE_W, PAGE_H = 612, 792
LINES = [(72 + i * 18, 72, 540 - (i % 5) * 30) for i in range(36)]
CITED = range(8, 14)
TEXT = (
    "Chapter 7. The campout.\n\n"
    "Students camped out for two weeks to have a chance at a ticket. "
    "At the end the tickets were given by lottery, and the winners valued theirs far more "
    "than the others were willing to pay.\n\nThe next section turns to ownership."
)
PASSAGE = "Students camped out for two weeks to have a chance at a ticket."
STEPS = ["queued", "parsing", "embedding", "indexing", "searchable"]
JOBS = {}
LOCK = threading.Lock()


def page_png():
    """White page, grey text bars; drawn once."""
    rows = []
    bars = {}
    for top, x0, x1 in LINES:
        for y in range(top, top + 9):
            bars[y] = (x0, x1)
    for y in range(PAGE_H):
        row = bytearray([0])
        span = bars.get(y)
        for x in range(PAGE_W):
            row += b"\x8a\x8a\x8a" if span and span[0] <= x <= span[1] else b"\xff\xff\xff"
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", PAGE_W, PAGE_H, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", raw) + chunk(b"IEND", b"")


PNG = page_png()


def boxes():
    return [
        [round(LINES[i][1] / PAGE_W, 4), round((LINES[i][0] - 3) / PAGE_H, 4),
         round(LINES[i][2] / PAGE_W, 4), round((LINES[i][0] + 12) / PAGE_H, 4)]
        for i in CITED
    ]


def page(cite):
    start = TEXT.index(PASSAGE)
    base = {"cite_id": cite, "highlights": [[start, start + len(PASSAGE)]], "terms": [], "boxes": [],
            "text": TEXT, "passage": PASSAGE, "url": None}
    if cite.startswith("e2ebook."):
        return dict(base, kind="pdf", book_id="e2ebook", title="Irrational Choices, a Field Guide",
                    author="A. Writer", page=12, pages=240, image=True, boxes=boxes(),
                    aspect=round(PAGE_H / PAGE_W, 4))
    if cite.startswith("e2edoc."):
        return dict(base, kind="passage", book_id="e2edoc", title="Notes on Campouts", section="Tickets",
                    page=None, pages=None, image=False)
    return None


def factcheck(claim):
    return {
        "verdict": "PARTIAL",
        "reason": "The excerpt gives the two weeks; it is silent on the price.",
        "claim": claim,
        "checked": True,
        "evidence": [{"n": 1, "cite_id": "e2ebook.12.p0123456789ab", "title": "Irrational Choices, a Field Guide",
                      "page": 12, "quote": "Students camped out for two weeks"}],
        "passages": [{"n": 1, "cite_id": "e2ebook.12.p0123456789ab", "title": "Irrational Choices, a Field Guide",
                      "page": 12, "text": PASSAGE}],
    }


def ingest(body):
    seed = str(body.get("client_id") or body.get("url") or body.get("filename") or "")
    job = "j" + hashlib.sha256(seed.encode()).hexdigest()[:15]
    with LOCK:
        if job not in JOBS:
            JOBS[job] = {"step": 0, "fail": "fail" in (body.get("url") or body.get("filename") or ""),
                         "url": body.get("url"), "filename": body.get("filename")}
        return view(job)


def view(job):
    j = JOBS[job]
    status = STEPS[j["step"]]
    if j["fail"] and j["step"] >= 2:
        status = "failed"
    out = {"job": job, "status": status, "url": j["url"], "filename": j["filename"]}
    if status == "searchable":
        out.update(chunks=12, summary="parsed, 12 chunks, searchable",
                   proof={"found": True, "rank": 1, "cite_id": "e2ebook.12.p0123456789ab"})
    elif status == "failed":
        out.update(error="no text found", summary="failed: no text found")
    else:
        out["summary"] = status + "..."
    return out


def job_status(job):
    with LOCK:
        if job not in JOBS:
            return None
        j = JOBS[job]
        j["step"] = min(j["step"] + 1, len(STEPS) - 1)
        return view(job)


def reset():
    with LOCK:
        JOBS.clear()


def route(handler, method, path, query, body):
    """True when the request was the library's and has been answered."""
    if not path.startswith("/lib/"):
        return False
    if handler.headers.get("Authorization", "") != f"Bearer {TOKEN}":
        handler.send_json({"error": "unauthorized"}, 401)
        return True
    if method == "POST" and path == "/lib/page":
        p = page(str(body.get("cite") or ""))
        handler.send_json(p if p else {"error": "no such cite"}, 200 if p else 404)
    elif method == "GET" and path == "/lib/pageimg":
        handler.send_bytes(PNG, "image/png")
    elif method == "POST" and path == "/lib/factcheck":
        handler.send_json(factcheck(str(body.get("claim") or "")))
    elif method == "POST" and path == "/lib/ingest":
        handler.send_json(ingest(body))
    elif method == "GET" and path == "/lib/job":
        v = job_status((query.get("id") or [""])[0])
        handler.send_json(v if v else {"error": "no such job"}, 200 if v else 404)
    elif method == "POST" and path == "/lib/_reset":
        reset()
        handler.send_json({"ok": True})
    else:
        handler.send_json({"error": "not found"}, 404)
    return True
