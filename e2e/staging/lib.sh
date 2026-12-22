#!/usr/bin/env bash
# Shared settings for the staging scripts. Sourced, not run.
# Host-specific values (port, state dir, project) may be overridden in ~/.config/librechat-staging/env
# or in the environment, so a second stack can run beside the first under its own project, ports
# and state dir.

STAGING_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -f "${STAGING_CONFIG:-$HOME/.config/librechat-staging/env}" ]]; then
	# shellcheck source=/dev/null # operator file outside the repo
	source "${STAGING_CONFIG:-$HOME/.config/librechat-staging/env}"
fi

: "${STAGING_STATE:=$HOME/.local/state/librechat-staging}"
: "${STAGING_PORT:=3380}"
: "${STAGING_MOCK_PORT:=3381}"
: "${STAGING_IMAGE_REPO:=local/librechat-artifactd}"
: "${STAGING_PROJECT:=librechat-staging}"
STAGING_UID="$(id -u)"
STAGING_GID="$(id -g)"
export STAGING_STATE STAGING_PORT STAGING_MOCK_PORT STAGING_PROJECT STAGING_UID STAGING_GID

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

# container_id SERVICE -> the id of a running service's container. The project names the containers,
# so a script that names them by hand would reach another stack's.
container_id() {
	LIBRECHAT_IMAGE=unused compose ps -q "$1"
}

staging_url() {
	printf 'http://localhost:%s\n' "$STAGING_PORT"
}

log() {
	printf '[staging] %s\n' "$*" >&2
}
