#!/usr/bin/env python3
"""Checks one shot round before anyone reviews it.

usage: check-shots.py SHOTS_DIR [EARLIER_SHOTS_DIR ...]

A round fails when
- a shot its specs planned (planned.txt, one name per line) has no PNG,
- a PNG's pixels are not the viewport its name says (`...-<W>x<H>-<theme>.png`),
- two different shots of the round are byte-identical (a step that changed nothing),
- a shot is byte-identical to one of an earlier round (a file left over or copied in).
"""
import hashlib
import re
import struct
import sys
from pathlib import Path

VIEWPORT = re.compile(r"-(\d+)x(\d+)-(light|dark)\.png$")


def png_size(path: Path):
    with path.open("rb") as handle:
        head = handle.read(24)
    if len(head) < 24 or head[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    return struct.unpack(">II", head[16:24])


def md5(path: Path) -> str:
    return hashlib.md5(path.read_bytes()).hexdigest()


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__, file=sys.stderr)
        return 2
    shots = Path(sys.argv[1])
    earlier = [Path(p) for p in sys.argv[2:]]
    problems = []

    pngs = sorted(shots.rglob("*.png"))
    names = {p.relative_to(shots).as_posix()[: -len(".png")] for p in pngs}
    planned_file = shots / "planned.txt"
    planned = (
        {line.strip() for line in planned_file.read_text().splitlines() if line.strip()}
        if planned_file.exists()
        else set()
    )
    if not planned_file.exists():
        problems.append("planned.txt is missing: the round cannot say what it expected")
    for name in sorted(planned - names):
        problems.append(f"missing: {name}.png was planned and not taken")

    for png in pngs:
        match = VIEWPORT.search(png.name)
        size = png_size(png)
        if size is None:
            problems.append(f"not a PNG: {png.name}")
            continue
        if match and (int(match.group(1)), int(match.group(2))) != size:
            problems.append(
                f"wrong size: {png.name} is {size[0]}x{size[1]}, its name says "
                f"{match.group(1)}x{match.group(2)}"
            )

    by_hash = {}
    for png in pngs:
        by_hash.setdefault(md5(png), []).append(png.relative_to(shots).as_posix())
    for same in by_hash.values():
        if len(same) > 1:
            problems.append("identical shots, a step that changed nothing: " + ", ".join(same))

    seen = {}
    for root in earlier:
        for png in root.rglob("*.png"):
            seen.setdefault(md5(png), f"{root}/{png.relative_to(root).as_posix()}")
    for digest, same in by_hash.items():
        if digest in seen:
            problems.append(f"left over from an earlier round: {same[0]} equals {seen[digest]}")

    print(f"{len(pngs)} shots, {len(planned)} planned, {len(problems)} problem(s)")
    for line in problems:
        print(f"  {line}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
