#!/usr/bin/env bash
# Shared settings for the staging scripts. Sourced, not run.
# Host-specific values (port, state dir) may be overridden in ~/.config/librechat-staging/env.

STAGING_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STAGING_PROJECT=librechat-staging

if [[ -f "${STAGING_CONFIG:-$HOME/.config/librechat-staging/env}" ]]; then
	# shellcheck source=/dev/null # operator file outside the repo
	source "${STAGING_CONFIG:-$HOME/.config/librechat-staging/env}"
fi

: "${STAGING_STATE:=$HOME/.local/state/librechat-staging}"
: "${STAGING_PORT:=3380}"
: "${STAGING_MOCK_PORT:=3381}"
: "${STAGING_IMAGE_REPO:=local/librechat-artifactd}"
STAGING_UID="$(id -u)"
STAGING_GID="$(id -g)"
export STAGING_STATE STAGING_PORT STAGING_MOCK_PORT STAGING_UID STAGING_GID

# image_ref TAG -> a full image reference; a bare tag goes under STAGING_IMAGE_REPO.
image_ref() {
	case "$1" in
	*/* | *:*) printf '%s\n' "$1" ;;
	*) printf '%s:%s\n' "$STAGING_IMAGE_REPO" "$1" ;;
	esac
}

compose() {
	docker compose -p "$STAGING_PROJECT" -f "$STAGING_DIR/docker-compose.yml" "$@"
}

staging_url() {
	printf 'http://localhost:%s\n' "$STAGING_PORT"
}

log() {
	printf '[staging] %s\n' "$*" >&2
}
