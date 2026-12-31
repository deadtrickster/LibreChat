#!/usr/bin/env bash
# Run the browser suite against staging on one image:
#   run.sh [image-tag] [playwright args...]
# Brings staging up, seeds it, runs every spec in a Playwright container, writes the report to
# ~/e2e-reports/<tag>-<date>/ and tears staging down. E2E_REUSE=1 runs against a stack that is
# already up and leaves it up; E2E_KEEP=1 skips the teardown.
set -euo pipefail

# shellcheck source=e2e/staging/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

TAG="${1:-v0.8.9-19}"
shift || true
: "${E2E_REUSE:=0}"
: "${E2E_KEEP:=0}"
: "${PLAYWRIGHT_IMAGE:=mcr.microsoft.com/playwright:v1.62.1-noble}"
: "${PLAYWRIGHT_VERSION:=1.62.1}"
: "${E2E_REPORTS:=$HOME/e2e-reports}"
: "${E2E_PASSWORD:=staging-pass-1}"
# Images the update spec may swap the api container onto, on the same databases as $TAG:
# E2E_UPDATE_TAG is a second build of the same code (a deploy to move to), E2E_LEGACY_TAG an older
# image whose client cannot update itself. Unset, the update spec skips.
: "${E2E_UPDATE_TAG:=}"
: "${E2E_LEGACY_TAG:=}"
E2E_SWAP_TAGS="$TAG $E2E_UPDATE_TAG $E2E_LEGACY_TAG"
PW_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/librechat-staging/playwright-$PLAYWRIGHT_VERSION"
# E2E_SHOTS_DIR on the host is mounted at /shots, where the specs copy their screenshots.
SHOTS_ARGS=()
if [[ -n "${E2E_SHOTS_DIR:-}" ]]; then
	mkdir -p "$E2E_SHOTS_DIR"
	SHOTS_ARGS=(-e E2E_SHOTS_DIR=/shots -v "$E2E_SHOTS_DIR:/shots")
fi
E2E_DIR="$(cd "$STAGING_DIR/.." && pwd)"
REPORT="$E2E_REPORTS/${TAG//[^A-Za-z0-9._-]/_}-$(date +%Y%m%d-%H%M%S)"

# shellcheck disable=SC2329 # invoked by the EXIT trap
teardown() {
	stop_swapper
	if [[ "$E2E_REUSE" != 1 && "$E2E_KEEP" != 1 ]]; then
		"$STAGING_DIR/down.sh" || true
	fi
}

# The update spec swaps the api container onto another image of the same databases: it writes the
# tag to $REPORT/swap-request and waits for $REPORT/swap-done. Only tags this run was given may
# be asked for.
swap_watcher() {
	local requested ref
	while true; do
		if [[ -f "$REPORT/swap-request" ]]; then
			requested="$(cat "$REPORT/swap-request")"
			if [[ " $E2E_SWAP_TAGS " != *" $requested "* ]]; then
				log "refusing swap to $requested: not one of $E2E_SWAP_TAGS"
				printf 'refused\n' >"$REPORT/swap-error"
			else
				ref="$(image_ref "$requested")"
				log "swapping the api container onto $ref"
				if ! LIBRECHAT_IMAGE="$ref" compose up -d --no-deps --wait --wait-timeout 300 api; then
					printf 'failed\n' >"$REPORT/swap-error"
				fi
			fi
			rm -f "$REPORT/swap-request"
			printf '%s\n' "$requested" >"$REPORT/swap-done"
		fi
		sleep 0.2
	done
}

# shellcheck disable=SC2329 # invoked by the EXIT trap
stop_swapper() {
	if [[ -n "${SWAPPER_PID:-}" ]]; then
		kill "$SWAPPER_PID" 2>/dev/null || true
		SWAPPER_PID=""
	fi
}

collect_logs() {
	docker logs "$(container_id api)" >"$REPORT/api.log" 2>&1 || true
	docker logs "$(container_id mock)" >"$REPORT/mock.log" 2>&1 || true
}

mkdir -p "$REPORT"
if [[ "$E2E_REUSE" != 1 ]]; then
	trap teardown EXIT
	"$STAGING_DIR/up.sh" "$TAG"
	E2E_PASSWORD="$E2E_PASSWORD" "$STAGING_DIR/seed.sh"
fi
if [[ -n "$E2E_UPDATE_TAG$E2E_LEGACY_TAG" ]]; then
	swap_watcher &
	SWAPPER_PID=$!
fi

# The test runner package, installed once per Playwright version into a cache outside the repo.
if [[ ! -d "$PW_CACHE/node_modules/@playwright/test" ]]; then
	log "installing @playwright/test@$PLAYWRIGHT_VERSION into $PW_CACHE"
	mkdir -p "$PW_CACHE"
	docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -e npm_config_cache=/tmp/npm \
		-v "$PW_CACHE:/pw" -w /pw "$PLAYWRIGHT_IMAGE" \
		sh -c "npm init -y >/dev/null && npm install --no-audit --no-fund @playwright/test@$PLAYWRIGHT_VERSION"
fi

log "running specs against $(staging_url), report in $REPORT"
status=0
# E2E_HEADED=1 runs the suite in a real browser on an Xvfb display inside the
# runner: headless Chromium draws overlay scrollbars, which take no layout
# space, so a spec that pins what a scrollbar costs can only be measured headful.
# Xvfb is raised by hand: the image's xvfb-run waits for a ready signal Xvfb
# never sends there, and hangs without ever starting its command.
PW_PREFIX=()
if [[ "${E2E_HEADED:-0}" == 1 ]]; then
	PW_PREFIX=(sh -c 'Xvfb :99 -screen 0 2560x1440x24 -nolisten tcp >/tmp/xvfb.log 2>&1 & sleep 3; DISPLAY=:99 exec "$@"' --)
fi
docker run --rm --network host --ipc host -u "$(id -u):$(id -g)" -e HOME=/tmp \
	-e E2E_BASE_URL="$(staging_url)" -e E2E_REPORT_DIR=/report -e E2E_PASSWORD="$E2E_PASSWORD" \
	-e E2E_MOCK_URL="http://localhost:${STAGING_MOCK_PORT}" \
	-e E2E_RUN_TAG="$TAG" -e E2E_UPDATE_TAG="$E2E_UPDATE_TAG" -e E2E_LEGACY_TAG="$E2E_LEGACY_TAG" \
	-e E2E_VIEWPORTS -e E2E_PANEL_VIEWPORTS -e E2E_THEMES -e E2E_PANES -e E2E_SETTINGS \
	-v "$E2E_DIR:/work/e2e:ro" -v "$PW_CACHE/node_modules:/work/node_modules:ro" \
	-v "$REPORT:/report" "${SHOTS_ARGS[@]}" -w /work "$PLAYWRIGHT_IMAGE" \
	"${PW_PREFIX[@]}" npx playwright test -c e2e/playwright.config.staging.ts "$@" || status=$?

collect_logs
stop_swapper
log "report: $REPORT/html/index.html (exit $status)"
exit "$status"
