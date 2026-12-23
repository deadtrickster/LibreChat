#!/usr/bin/env bash
# Run the 3D grid-push browser check: start gamesd, read the board document
# the way the host does, and drive it in headless Chromium behind a fake host.
# Screenshots go to $1 (default ./sokoban-3d-shots). Needs docker and a built
# gamesd (cargo build).
set -euo pipefail

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
crate=$(cd -- "$here/../.." && pwd)
out=$(mkdir -p "${1:-$PWD/sokoban-3d-shots}" && cd -- "${1:-$PWD/sokoban-3d-shots}" && pwd)
image=${PLAYWRIGHT_IMAGE:-mcr.microsoft.com/playwright:v1.62.1-noble}
version=${PLAYWRIGHT_VERSION:-1.62.1}
cache=${GAMES_CHECK_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/games-browser-check}
gamesd=${GAMESD:-$crate/target/debug/gamesd}

work=$(mktemp -d)
pid=
cleanup() {
	if [ -n "$pid" ]; then kill "$pid" 2>/dev/null || true; fi
	rm -rf "$work"
}
trap cleanup EXIT

# A throwaway service token, only for this run's own daemon.
head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n' >"$work/token"
"$gamesd" --db "$work/games.db" --addr 127.0.0.1:0 --mcp-token-file "$work/token" >"$work/gamesd.log" 2>&1 &
pid=$!
addr=
for _ in $(seq 50); do
	addr=$(sed -n 's/.*listening on \([0-9.:]*\).*/\1/p' "$work/gamesd.log" | head -1)
	[ -n "$addr" ] && break
	sleep 0.1
done
[ -n "$addr" ] || {
	cat "$work/gamesd.log" >&2
	exit 1
}

curl -fsS "http://$addr/mcp" \
	-H 'Content-Type: application/json' \
	-H "Authorization: Bearer $(cat "$work/token")" \
	-H 'X-User-Id: check' \
	-d '{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"ui://games/board"}}' |
	python3 -c 'import json,sys; c=json.load(sys.stdin)["result"]["contents"][0]; assert c["mimeType"]=="text/html;profile=mcp-app", c["mimeType"]; sys.stdout.write(c["text"])' \
		>"$work/board.html"

cp "$here/sokoban-3d.mjs" "$work/"
cp "$crate/templates/grid-push/rules.js" "$work/rules.js"
cp "$crate/libs/grid.js" "$work/grid.js"
mkdir -p "$cache"
docker run --rm --init --ipc=host \
	--user "$(id -u):$(id -g)" \
	-e HOME=/cache -e npm_config_cache=/cache/npm \
	-v "$cache:/cache" -v "$work:/work:ro" -v "$out:/out" \
	-w /cache "$image" \
	sh -c "[ -d node_modules/playwright ] || npm i --no-audit --no-fund --no-save playwright@$version >/dev/null; cp /work/sokoban-3d.mjs /cache/ && node /cache/sokoban-3d.mjs /work/board.html /work/rules.js /work/grid.js /out"
