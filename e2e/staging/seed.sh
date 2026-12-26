#!/usr/bin/env bash
# Seed a running staging stack: users Alex (admin), Sam (role ADULT), Kid and Pip (role KID),
# public agents, model specs.
set -euo pipefail

# shellcheck source=e2e/staging/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

: "${E2E_PASSWORD:=staging-pass-1}"
API="$(container_id api)"
MONGO="$(container_id mongodb)"
if [[ -z "$API" || -z "$MONGO" ]]; then
	log "staging is not up under project $STAGING_PROJECT; up.sh first"
	exit 1
fi

create_user() {
	local email=$1 name=$2 username=$3
	docker exec -i "$API" npm run --silent create-user -- \
		"$email" "$name" "$username" "$E2E_PASSWORD" --email-verified=true </dev/null >/dev/null
	log "user $name <$email>"
}

create_user alex@e2e.test Alex alex
create_user sam@e2e.test Sam sam
create_user kid@e2e.test Kid kid
create_user pip@e2e.test Pip pip

docker exec "$MONGO" mongosh --quiet LibreChat --eval \
	'db.users.updateOne({email: "alex@e2e.test"}, {$set: {role: "ADMIN"}}).modifiedCount' >/dev/null
# A child's role and an adult's: the user role's permissions under other names. The role table
# decides what each may do beyond them.
docker exec "$MONGO" mongosh --quiet LibreChat --eval '
	for (const name of ["KID", "ADULT"]) {
		const user = db.roles.findOne({name: "USER"});
		if (user && !db.roles.findOne({name})) {
			delete user._id;
			db.roles.insertOne(Object.assign(user, {name}));
		}
	}
	db.users.updateOne({email: "pip@e2e.test"}, {$set: {role: "KID"}});
	db.users.updateOne({email: "sam@e2e.test"}, {$set: {role: "ADULT"}});' >/dev/null

# A letibot chat stored the way rc-31 stored it, for the read path that maps old fences.
"$STAGING_DIR/seed-old-letibot.sh"

# Agents go in through the REST API, as an admin would create them; prints the model spec block.
specs="$(docker exec -i -e E2E_PASSWORD="$E2E_PASSWORD" "$API" node - <"$STAGING_DIR/seed-agents.mjs")"
printf '\n%s\n' "$specs" >>"$STAGING_STATE/librechat.yaml"

# The mock's notify pushes are Alex's: the label maps to the id the seed just made. The env file
# is read at container creation, so the api is recreated rather than restarted.
alex_id="$(docker exec "$MONGO" mongosh --quiet LibreChat --eval \
	'db.users.findOne({email: "alex@e2e.test"})._id.toString()')"
sed -i '/^LETIBOT_NOTIFY_USERS=/d' "$STAGING_STATE/env"
printf 'LETIBOT_NOTIFY_USERS=staging:%s\n' "$alex_id" >>"$STAGING_STATE/env"

LIBRECHAT_IMAGE="$(docker inspect -f '{{.Config.Image}}' "$API")"
export LIBRECHAT_IMAGE
if ! compose up -d --no-deps --force-recreate --wait --wait-timeout 240 api >/dev/null; then
	log "api did not come back after seeding"
	exit 1
fi
log "seeded"
