#!/usr/bin/env bash
# Start the staging stack on an image: up.sh [image-tag]. Fresh databases every time.
set -euo pipefail

# shellcheck source=e2e/staging/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

LIBRECHAT_IMAGE="$(image_ref "${1:-v0.8.9-19}")"
export LIBRECHAT_IMAGE
# The games service image. `compose up` builds it when it is missing; GAMES_BUILD=1 forces a
# fresh one after the service changed, and GAMES_IMAGE points the stack at a prebuilt reference.
: "${GAMES_IMAGE:=librechat-games:staging}"
export GAMES_IMAGE

docker image inspect "$LIBRECHAT_IMAGE" >/dev/null

if compose ps -q 2>/dev/null | grep -q .; then
	log "staging is already running; down.sh first"
	exit 1
fi

mkdir -p "$STAGING_STATE"/{images,uploads,logs,data,android}
chmod 700 "$STAGING_STATE"

hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

# The games service is closed until it holds a token, and the api presents the same one.
# The file is world-readable because the service runs as its own uid; the directory above it
# is 700, so on this host only the owner and root can reach it. Never commit a token: this
# file lives in $STAGING_STATE, outside the repository.
GAMES_MCP_TOKEN=$(hex 24)
umask 022
printf '%s\n' "$GAMES_MCP_TOKEN" >"$STAGING_STATE/games-token"
umask 077

# A VAPID key pair for web push, minted inside the image's own node (there is none on the host).
# The scalar is padded to 32 bytes: ECDH#getPrivateKey() drops a leading zero byte about once in
# 200 keys, and a JWK needs all 32.
vapid() {
	docker run --rm --entrypoint node "$LIBRECHAT_IMAGE" -e '
		const crypto = require("node:crypto");
		const ecdh = crypto.createECDH("prime256v1");
		ecdh.generateKeys();
		const scalar = ecdh.getPrivateKey();
		const padded = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
		console.log(ecdh.getPublicKey().toString("base64url") + " " + padded.toString("base64url"));
	'
}
read -r VAPID_PUBLIC_KEY VAPID_PRIVATE_KEY < <(vapid)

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
# The update spec boots an older image on this config, which rejects keys it predates (the
# letibot section dead-provider added); staging bypasses that check, the newer image needs no bypass.
CONFIG_BYPASS_VALIDATION=true
SCHEDULES_SINGLE_PROCESS=true
CREDS_KEY=$(hex 32)
CREDS_IV=$(hex 16)
JWT_SECRET=$(hex 32)
JWT_REFRESH_SECRET=$(hex 32)
ARANGO_DB=librechat_social
# The games MCP server presents this to gamesd, which reads its half from the file above.
GAMES_MCP_TOKEN=$GAMES_MCP_TOKEN
LETIBOT_NOTIFY_TOKEN=$(hex 16)
# A dead provider is re-probed every 30 s here (10 min in production), so spec 29 can watch one.
LETIBOT_REPROBE_INTERVAL_MS=30000
# The signal watcher reads the head every 5 s here (60 s in production), so a spec can watch a push.
LETIBOT_SIGNALS_POLL_MS=5000
VAPID_PUBLIC_KEY=$VAPID_PUBLIC_KEY
VAPID_PRIVATE_KEY=$VAPID_PRIVATE_KEY
VAPID_SUBJECT=mailto:staging@e2e.test
# The App View's proxy document is served on a second origin (the loopback IP), and only an
# ancestor named here may frame it.
MCP_SANDBOX_FRAME_ANCESTORS=$(staging_url)
WEB_PUSH_ALLOWED_ADDRESSES=mock:8000
PERSONA_DECIDER_ENDPOINT=Mock
PERSONA_DECIDER_MODEL=mock-chat
PERSONA_MEMORY_EXTRACTOR_ENDPOINT=Mock
PERSONA_MEMORY_EXTRACTOR_MODEL=mock-chat
ASSISTANT_ENDPOINT=Mock
ASSISTANT_MODEL=mock-chat
ASSISTANT_WEB_SERVER=web
ASSISTANT_WEB_SAFESEARCH_ARG=safesearch
# Reminders fire only on a stack that asks for it; the assistant spec's stack does.
ASSISTANT_SCHEDULER=${STAGING_ASSISTANT_SCHEDULER:-off}
LOGIN_MAX=10000
LOGIN_WINDOW=1
REGISTER_MAX=10000
REGISTER_WINDOW=1
BAN_VIOLATIONS=false
LIMIT_CONCURRENT_MESSAGES=false
LIMIT_MESSAGE_IP=false
LIMIT_MESSAGE_USER=false
ANDROID_APK_DIR=/app/android
CAD_MCP_URL=http://cadmcp:8080
CAD_MCP_TOKEN=staging-cad
LIBRARY_URL=http://mock:8000
# letichat looks: other specs hold USER accounts to the admin stock look, so here only role KID
# gets a kid look by role. The family-rule default is unit-tested.
LETICHAT_ROLE_THEMES=USER=default,KID=bananas
LIBRARY_TOKEN=e2e-library
EOF
# Extra api settings for one run (e.g. a real segmenter for the smart wand), appended as given.
if [[ -n "${STAGING_EXTRA_ENV:-}" ]]; then
	cat "$STAGING_EXTRA_ENV" >>"$STAGING_STATE/env"
fi
umask 022

cp "$STAGING_DIR/librechat.staging.yaml" "$STAGING_STATE/librechat.yaml"
# The sandbox URL carries the port this stack is on.
sed -i "s/__STAGING_PORT__/$STAGING_PORT/g" "$STAGING_STATE/librechat.yaml"

# The Blender service runs outside the stack (it sandboxes a Blender per chat on a box of its
# own): STAGING_BLENDER_MCP_URL is its /mcp URL and STAGING_BLENDER_MCP_TOKEN_FILE holds its
# staging token. The token goes file to file into the env file; without both, the server is left out.
if [[ -n "${STAGING_BLENDER_MCP_URL:-}" && -s "${STAGING_BLENDER_MCP_TOKEN_FILE:-}" ]]; then
	blender_addr="${STAGING_BLENDER_MCP_URL#*://}"
	blender_addr="${blender_addr%%/*}"
	sed -i "s|__BLENDER_MCP_ADDR__|$blender_addr|" "$STAGING_STATE/librechat.yaml"
	umask 077
	{
		printf 'BLENDER_MCP_URL=%s\n' "$STAGING_BLENDER_MCP_URL"
		printf 'BLENDER_MCP_TOKEN=%s\n' "$(tr -d '[:space:]' <"$STAGING_BLENDER_MCP_TOKEN_FILE")"
	} >>"$STAGING_STATE/env"
	umask 022
else
	sed -i -e "/__BLENDER_MCP_ADDR__/d" -e "/# blender-begin/,/# blender-end/d" "$STAGING_STATE/librechat.yaml"
fi

# A fixture APK and its version file for the Android download: random bytes, hashed as the
# release step hashes the real one.
head -c 65536 /dev/urandom >"$STAGING_STATE/android/letichat.apk"
apk_sha="$(sha256sum "$STAGING_STATE/android/letichat.apk" | cut -d' ' -f1)"
printf '{"versionCode":1,"versionName":"0.0.1-staging","sha256":"%s","apk":"letichat.apk","minSdk":29}\n' \
	"$apk_sha" >"$STAGING_STATE/android/version.json"
# The app-links file the release step writes beside them, with a made-up fingerprint.
printf '[{"relation":["delegate_permission/common.handle_all_urls"],"target":{"namespace":"android_app","package_name":"app.staging","sha256_cert_fingerprints":["%s"]}}]\n' \
	"$(printf '00:%.0s' $(seq 31))00" >"$STAGING_STATE/android/assetlinks.json"
chmod 755 "$STAGING_STATE/android"
chmod 644 "$STAGING_STATE/android/letichat.apk" "$STAGING_STATE/android/version.json" \
	"$STAGING_STATE/android/assetlinks.json"

log "starting $LIBRECHAT_IMAGE on $(staging_url)"
if [[ "${GAMES_BUILD:-0}" == 1 ]] || ! docker image inspect "$GAMES_IMAGE" >/dev/null 2>&1; then
	log "building $GAMES_IMAGE from services/games"
	compose build games
fi
compose up -d --wait --wait-timeout 300
log "up"
