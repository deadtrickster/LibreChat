#!/usr/bin/env bash
# Renders the app icons in client/public/assets from the SVGs in client/brand.
# Runs rsvg-convert and oxipng in a pinned Alpine container, so the PNGs are the same on any host.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

docker run --rm -v "$root/client:/w" -w /w -e OWNER="$(id -u):$(id -g)" alpine:3.22 sh -euc '
	apk add --no-cache -q rsvg-convert oxipng >/dev/null
	out=public/assets
	cp brand/icon.svg "$out/logo.svg"
	for s in 16 32 48; do
		rsvg-convert -w "$s" -h "$s" brand/icon.svg -o "$out/favicon-${s}x${s}.png"
	done
	rsvg-convert -w 192 -h 192 brand/icon.svg -o "$out/icon-192x192.png"
	rsvg-convert -w 512 -h 512 brand/icon.svg -o "$out/icon-512x512.png"
	# iOS draws transparency as black, so the touch icon is the full-bleed variant.
	rsvg-convert -w 180 -h 180 brand/icon-maskable.svg -o "$out/apple-touch-icon-180x180.png"
	rsvg-convert -w 512 -h 512 brand/icon-maskable.svg -o "$out/maskable-icon.png"
	oxipng -q -o 4 --strip all "$out"/favicon-*.png "$out"/icon-*.png \
		"$out/apple-touch-icon-180x180.png" "$out/maskable-icon.png"
	chown "$OWNER" "$out"/logo.svg "$out"/favicon-*.png "$out"/icon-*.png \
		"$out/apple-touch-icon-180x180.png" "$out/maskable-icon.png"
'
