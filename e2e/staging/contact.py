"""Contact sheets for the reflow gate: one per feature and theme, its widths side by side.

Run from the repo root against a shot directory filled by 90-reflow.spec.ts:

    docker run --rm -v "$PWD/e2e/staging:/s:ro" -v ~/parity-shots/reflow:/shots \
      python:3 sh -c "pip install -q pillow && python /s/contact.py /shots"

Each sheet is /shots/<feature>/contact-<theme>.png: every width of that theme, scaled to one
height, four to a row, labelled with its viewport.
"""

import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROW_HEIGHT = 480
PER_ROW = 4
GAP = 12
LABEL = 28
BACKGROUND = (120, 120, 128)
NAME = re.compile(r"^(?P<state>.+)-(?P<width>\d+)x(?P<height>\d+)-(?P<theme>[a-z-]+)\.png$")


def sheet(files: list[tuple[str, int, int]], out: Path) -> None:
    tiles: list[tuple[Image.Image, str]] = []
    for name, width, height in files:
        image = Image.open(out.parent / name).convert("RGB")
        scale = ROW_HEIGHT / image.height
        tiles.append((image.resize((round(image.width * scale), ROW_HEIGHT)), f"{width}x{height}"))
    columns = min(PER_ROW, len(tiles))
    rows = -(-len(tiles) // columns)
    cell = max(tile.width for tile, _ in tiles) + GAP
    page = Image.new(
        "RGB", (columns * cell + GAP, rows * (ROW_HEIGHT + LABEL + GAP) + GAP), BACKGROUND
    )
    draw = ImageDraw.Draw(page)
    font = ImageFont.load_default(size=18)
    for index, (tile, label) in enumerate(tiles):
        x = GAP + (index % columns) * cell
        y = GAP + (index // columns) * (ROW_HEIGHT + LABEL + GAP)
        page.paste(tile, (x, y + LABEL))
        draw.text((x, y + 4), label, fill=(255, 255, 255), font=font)
    page.save(out)
    print(out)


def main(shots: Path) -> None:
    for folder in sorted(p for p in shots.iterdir() if p.is_dir()):
        by_theme: dict[str, list[tuple[str, int, int]]] = {}
        for file in sorted(folder.glob("*.png")):
            match = NAME.match(file.name)
            if match:
                by_theme.setdefault(match["theme"], []).append(
                    (file.name, int(match["width"]), int(match["height"]))
                )
        for theme, files in by_theme.items():
            files.sort(key=lambda entry: (entry[1], entry[2]))
            sheet(files, folder / f"contact-{theme}.png")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
