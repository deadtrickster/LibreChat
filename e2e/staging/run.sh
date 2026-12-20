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
PW_CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/librechat-staging/playwright-$PLAYWRIGHT_VERSION"
E2E_DIR="$(cd "$STAGING_DIR/.." && pwd)"
REPORT="$E2E_REPORTS/${TAG//[^A-Za-z0-9._-]/_}-$(date +%Y%m%d-%H%M%S)"

# shellcheck disable=SC2329 # invoked by the EXIT trap
teardown() {
	if [[ "$E2E_REUSE" != 1 && "$E2E_KEEP" != 1 ]]; then
		"$STAGING_DIR/down.sh" || true
	fi
}

collect_logs() {
	docker logs librechat-staging-api-1 >"$REPORT/api.log" 2>&1 || true
	docker logs librechat-staging-mock-1 >"$REPORT/mock.log" 2>&1 || true
}

mkdir -p "$REPORT"
if [[ "$E2E_REUSE" != 1 ]]; then
	trap teardown EXIT
	"$STAGING_DIR/up.sh" "$TAG"
	E2E_PASSWORD="$E2E_PASSWORD" "$STAGING_DIR/seed.sh"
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
docker run --rm --network host --ipc host -u "$(id -u):$(id -g)" -e HOME=/tmp \
	-e E2E_BASE_URL="$(staging_url)" -e E2E_REPORT_DIR=/report -e E2E_PASSWORD="$E2E_PASSWORD" \
	-v "$E2E_DIR:/work/e2e:ro" -v "$PW_CACHE/node_modules:/work/node_modules:ro" \
	-v "$REPORT:/report" -w /work "$PLAYWRIGHT_IMAGE" \
	npx playwright test -c e2e/playwright.config.staging.ts "$@" || status=$?

collect_logs
log "report: $REPORT/html/index.html (exit $status)"
exit "$status"
