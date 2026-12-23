#!/usr/bin/env bash
# Build the three.js subset the 3D boards draw with, from the pinned tarballs
# in SOURCES. The bundle is committed, so the service needs no JS toolchain and
# no network to build. --check rebuilds into a scratch file and fails on a diff.
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
manifest=$here/SOURCES
# Committed next to its sources: the repo's .gitignore excludes any dist/,
# and cargo build reads this file.
out=$here/three.bundle.js
work=${GAMES_THREE_BUILD_DIR:-${TMPDIR:-/tmp}/games-three-build}
mode=${1:-build}

if [ "$mode" != build ] && [ "$mode" != --check ]; then
	echo "usage: build.sh [--check]" >&2
	exit 2
fi

say() { printf '%s\n' "$*"; }

# Unpack one pinned source into $dest after checking it against the manifest.
fetch() {
	local name=$1 version=$2 url=$3 want=$4 dest=$5
	local tgz=$work/cache/$name-$version.tgz
	mkdir -p "$work/cache"
	if [ ! -f "$tgz" ] || ! (cd "$work/cache" && sha256sum -c --quiet <(printf '%s  %s\n' "$want" "$name-$version.tgz")); then
		if [ "$mode" = --check ]; then say "fetch $name@$version (cache miss)"; fi
		curl -fsSL --retry 3 -o "$tgz" "$url"
		if ! (cd "$work/cache" && sha256sum -c --quiet <(printf '%s  %s\n' "$want" "$name-$version.tgz")); then
			say "sha256 mismatch for $name@$version: expected $want" >&2
			exit 1
		fi
	fi
	rm -rf "$dest"
	mkdir -p "$dest"
	tar xzf "$tgz" --strip-components=1 -C "$dest"
}

rm -rf "$work/node_modules"
mkdir -p "$work/node_modules" "$here/licences"

esbuild=
while IFS=$'\t' read -r kind name version url want; do
	case "$kind" in
	'' | '#*') continue ;;
	esac
	case "$kind" in
	lib)
		fetch "$name" "$version" "$url" "$want" "$work/node_modules/$name"
		license=$(sed -n 's/.*"license"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$work/node_modules/$name/package.json" | head -1)
		[ -n "$license" ] || license=UNKNOWN
		[ -f "$work/node_modules/$name/LICENSE" ] || {
			say "$name@$version ships no LICENSE file" >&2
			exit 1
		}
		cp "$work/node_modules/$name/LICENSE" "$here/licences/$name.$license.txt"
		say "licence $name@$version -> licences/$name.$license.txt"
		;;
	tool)
		fetch "$name" "$version" "$url" "$want" "$work/$name"
		esbuild=$work/$name/bin/$name
		;;
	*)
		say "SOURCES: unknown kind \"$kind\" for $name" >&2
		exit 1
		;;
	esac
done < <(grep -v '^[[:space:]]*#' "$manifest" | grep -v '^[[:space:]]*$')

[ -n "$esbuild" ] || {
	say "SOURCES names no tool to bundle with" >&2
	exit 1
}
"$esbuild" --version >/dev/null

cp "$here/three-entry.js" "$work/"
tmp=$work/three.bundle.js
# The licence header stays in the bundle: MIT asks for the notice in copies.
"$esbuild" "$work/three-entry.js" \
	--bundle \
	--platform=browser \
	--format=iife \
	--target=es2020 \
	--minify \
	--charset=utf8 \
	--legal-comments=eof \
	--outfile="$tmp"

if [ "$mode" = --check ]; then
	if [ -f "$out" ] && cmp -s "$tmp" "$out"; then
		say "three.bundle.js is what SOURCES builds"
		exit 0
	fi
	say "three.bundle.js is NOT what SOURCES builds" >&2
	say "  built $(wc -c <"$tmp") bytes, committed $(wc -c <"${out:-/dev/null}")" >&2
	say "  rerun without --check to write it" >&2
	exit 1
fi

cp "$tmp" "$out"
say "built $(basename "$out"): $(wc -c <"$out") bytes, sha256 $(sha256sum "$out" | cut -d' ' -f1)"
