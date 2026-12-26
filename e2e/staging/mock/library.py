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
        return dict(base, kind="pdf", book_id="e2ebook", base="library", title="Irrational Choices, a Field Guide",
                    author="A. Writer", page=12, pages=240, image=True, boxes=boxes(),
                    aspect=round(PAGE_H / PAGE_W, 4))
    if cite.startswith("e2edoc."):
        return dict(base, kind="passage", book_id="e2edoc", base="kids", title="Notes on Campouts", section="Tickets",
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


BASES = [
    {"base": "kids", "chunks": 3659, "langs": {"en": 1725, "de": 1034, "ru": 900},
     "description": "Children's stories, fairy tales and poems.", "audience": "family"},
    {"base": "library", "chunks": 38669, "langs": {"en": 35250, "ru": 3419},
     "description": "Books: popular science, history, philosophy, fiction.", "audience": "library"},
    {"base": "stem-wiki", "chunks": 4742445, "langs": {"en": 2833098, "de": 1157271, "ru": 752076},
     "description": "Science and nature encyclopedia articles.", "audience": "family"},
]
BOOKS = [
    {"id": "e2ebook", "title": "Irrational Choices, a Field Guide", "author": "A. Writer", "base": "library",
     "category": "behavioural", "audience": "adult", "format": "pdf", "lang": "en", "year": 2008,
     "chars": 633550, "sections": 0, "licence": "secret-licence-note", "content_notes": None},
    {"id": "e2efox", "title": "The Fox and the Grapes", "author": "Aesop", "base": "kids",
     "category": "children", "audience": "kids", "format": "html", "lang": "en", "year": None,
     "chars": 1200, "sections": 1},
    {"id": "e2estars", "title": "A Short Walk Through the Stars, with a Title Long Enough to Wrap Twice",
     "author": "B. Astronomer", "base": "library", "category": "science", "audience": "all-ages",
     "format": "epub", "lang": "en", "year": 2019, "chars": 410000, "sections": 24},
] + [
    {"id": f"e2eshelf{i:02d}", "title": f"Shelf book {i:02d}", "author": "C. Filler", "base": "library",
     "category": "science", "audience": "all-ages", "format": "pdf", "lang": "en", "year": 2000 + i,
     "chars": 100000 + i, "sections": 0}
    for i in range(40)
]
HITS = [
    {"cite_id": "stem-wiki.-.p2346b81d2b63", "title": "Giraffe", "section": "Appearance", "base": "stem-wiki",
     "url": "https://simple.wikipedia.org/wiki/Giraffe", "lang": "en", "audience": "all-ages",
     "text": "Giraffe > Appearance\n\nGiraffes have a very long neck and long legs. Fully grown giraffes "
             "stand 4.3\u20135.7 m tall, with males taller than females.",
     "score": 0.03, "bm25_rank": 1, "src": "primary"},
    {"cite_id": "e2ebook.12.p0123456789ab", "title": "Irrational Choices, a Field Guide",
     "base": "library", "book_id": "e2ebook", "page": 12, "lang": "en", "audience": "adult",
     "text": PASSAGE + " The tallest tent belonged to the giraffe club.", "score": 0.02},
    {"cite_id": "e2edoc.-.p89abcdef0123", "title": "Notes on Campouts", "section": "Tickets", "base": "kids",
     "lang": "en", "audience": "kids", "text": "A giraffe costume won the campout prize.", "score": 0.01},
]


def audience_ok(row, audiences):
    if not audiences:
        return True
    want = set(audiences)
    if "kids" in want:
        want.update({"8+", "6+", "4+", "10+", "12+"})
    return row.get("audience") in want


def kb(handler, method, path, body):
    """The family token's view of /kb_bases, /kb_books and /kb_search, from the rows above."""
    if path == "/kb_bases":
        handler.send_json({"version": "1", "bases": BASES})
    elif path == "/kb_books" and method == "POST":
        rows = [b for b in BOOKS if audience_ok(b, body.get("audience"))]
        if body.get("bases"):
            rows = [b for b in rows if b["base"] in body["bases"]]
        if body.get("category"):
            rows = [b for b in rows if b["category"] in body["category"]]
        q = str(body.get("query") or "").lower()
        if q:
            rows = [b for b in rows if q in b["title"].lower() or q in (b.get("author") or "").lower()]
        off, lim = int(body.get("offset") or 0), int(body.get("limit") or 50)
        handler.send_json({"version": "1", "total": len(rows), "offset": off, "books": rows[off:off + lim]})
    elif path == "/kb_search" and method == "POST":
        q = str(body.get("query") or "").lower()
        rows = [h for h in HITS if audience_ok(h, body.get("audience"))]
        if body.get("bases"):
            rows = [h for h in rows if h["base"] in body["bases"]]
        words = [w for w in q.split() if len(w) > 2]
        rows = [h for h in rows if any(w in h["text"].lower() or w in h["title"].lower() for w in words)]
        handler.send_json({"version": "1", "query": q, "took_ms": 3, "timing": {}, "results": rows})
    else:
        handler.send_json({"error": "not found"}, 404)


def route(handler, method, path, query, body):
    """True when the request was the library's and has been answered."""
    if path in ("/kb_bases", "/kb_books", "/kb_search"):
        if handler.headers.get("Authorization", "") != f"Bearer {TOKEN}":
            handler.send_json({"error": "unauthorized"}, 401)
        else:
            kb(handler, method, path, body or {})
        return True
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
