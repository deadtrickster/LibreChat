#!/usr/bin/env bash
# Start the staging stack on an image: up.sh [image-tag]. Fresh databases every time.
set -euo pipefail

# shellcheck source=e2e/staging/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

LIBRECHAT_IMAGE="$(image_ref "${1:-v0.8.9-19}")"
export LIBRECHAT_IMAGE

docker image inspect "$LIBRECHAT_IMAGE" >/dev/null

if compose ps -q 2>/dev/null | grep -q .; then
	log "staging is already running; down.sh first"
	exit 1
fi

mkdir -p "$STAGING_STATE"/{images,uploads,logs,data}
chmod 700 "$STAGING_STATE"

hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

umask 077
cat >"$STAGING_STATE/env" <<EOF
DOMAIN_CLIENT=$(staging_url)
DOMAIN_SERVER=$(staging_url)
NO_INDEX=true
SEARCH=false
CONSOLE_JSON=false
DEBUG_LOGGING=true
ALLOW_EMAIL_LOGIN=true
ALLOW_REGISTRATION=true
ALLOW_SOCIAL_LOGIN=false
ALLOW_SOCIAL_REGISTRATION=false
ALLOW_PASSWORD_RESET=false
ALLOW_UNVERIFIED_EMAIL_LOGIN=true
SESSION_COOKIE_SECURE=false
SCHEDULES_SINGLE_PROCESS=true
CREDS_KEY=$(hex 32)
CREDS_IV=$(hex 16)
JWT_SECRET=$(hex 32)
JWT_REFRESH_SECRET=$(hex 32)
ARANGO_DB=librechat_social
LETIBOT_NOTIFY_TOKEN=$(hex 16)
PERSONA_DECIDER_ENDPOINT=Mock
PERSONA_DECIDER_MODEL=mock-chat
PERSONA_MEMORY_EXTRACTOR_ENDPOINT=Mock
PERSONA_MEMORY_EXTRACTOR_MODEL=mock-chat
LOGIN_MAX=10000
LOGIN_WINDOW=1
REGISTER_MAX=10000
REGISTER_WINDOW=1
BAN_VIOLATIONS=false
LIMIT_CONCURRENT_MESSAGES=false
LIMIT_MESSAGE_IP=false
LIMIT_MESSAGE_USER=false
EOF
umask 022

cp "$STAGING_DIR/librechat.staging.yaml" "$STAGING_STATE/librechat.yaml"

log "starting $LIBRECHAT_IMAGE on $(staging_url)"
compose up -d --wait --wait-timeout 300
log "up"
