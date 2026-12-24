#!/usr/bin/env bash
# Renders the app icons in client/public from the SVGs in client/brand.
# Runs rsvg-convert, oxipng and ImageMagick in a pinned Alpine container, so the files are the same on any host.
# Browsers keep a favicon or logo for days under its old URL, so a new mark goes out under new
# names rather than over the old ones.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

docker run --rm -v "$root/client:/w" -w /w -e OWNER="$(id -u):$(id -g)" alpine:3.22 sh -euc '
	apk add --no-cache -q rsvg-convert oxipng imagemagick >/dev/null
	out=public/assets
	p="$out/letichat"
	cp brand/icon.svg "$out/logo.svg"
	cp brand/icon.svg "$p-mark.svg"
	for s in 16 32 48 192 512; do
		rsvg-convert -w "$s" -h "$s" brand/icon.svg -o "$p-$s.png"
	done
	# iOS draws transparency as black, so the touch icon is the full-bleed variant.
	rsvg-convert -w 180 -h 180 brand/icon-maskable.svg -o "$p-touch-180.png"
	rsvg-convert -w 512 -h 512 brand/icon-maskable.svg -o "$p-maskable-512.png"
	# Android draws a notification badge from its alpha alone.
	rsvg-convert -w 96 -h 96 brand/icon-mono.svg -o "$p-badge-96.png"
	magick "$p-16.png" "$p-32.png" "$p-48.png" public/favicon.ico
	oxipng -q -o 4 --strip all "$p"-*.png
	chown "$OWNER" "$out/logo.svg" "$p"-* public/favicon.ico
'
