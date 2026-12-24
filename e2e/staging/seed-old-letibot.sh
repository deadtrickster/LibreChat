#!/usr/bin/env bash
# Seed a letibot chat for Alex stored the way rc-31 stored a turn: the head's fences and their
# readable fallbacks raw in the message text, no content parts. The read path has to map it.
set -euo pipefail

# shellcheck source=e2e/staging/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MONGO="$(container_id mongodb)"
if [[ -z "$MONGO" ]]; then
	log "staging is not up under project $STAGING_PROJECT; up.sh first"
	exit 1
fi

docker exec -i "$MONGO" mongosh --quiet LibreChat <<'JS' >/dev/null
const user = db.users.findOne({ email: 'alex@e2e.test' });
if (!user) throw new Error('seed users first');
const uid = String(user._id);
const convo = '6f1d3e1a-5c3b-4a51-9a3e-0000000000a3';
const ask = '6f1d3e1a-5c3b-4a51-9a3e-0000000001a3';
const reply = '6f1d3e1a-5c3b-4a51-9a3e-0000000002a3';
const at = new Date(Date.now() - 86400000);
const fence = {
  version: 1,
  id: 'call_old_read',
  name: 'read',
  target: 'notes.txt',
  outcome: 'ok',
  summary: '1| 412 passed',
  output: '     1| 412 passed\n',
};
const text = [
  'Checked the notes.',
  '```letibot-tool',
  JSON.stringify(fence),
  '```',
  '<!-- letibot:fallback:start -->',
  '> read: notes.txt - ok, 1| 412 passed',
  '<!-- letibot:fallback:end -->',
  'The session continues with postgres.',
].join('\n');
const base = { conversationId: convo, user: uid, endpoint: 'letibot', model: 'e2e-session@staging', unfinished: false, error: false, createdAt: at, updatedAt: at };
db.messages.deleteMany({ conversationId: convo });
db.conversations.deleteMany({ conversationId: convo });
const ids = [];
ids.push(db.messages.insertOne({ ...base, messageId: ask, parentMessageId: '00000000-0000-0000-0000-000000000000', sender: 'User', text: '1', isCreatedByUser: true }).insertedId);
ids.push(db.messages.insertOne({ ...base, messageId: reply, parentMessageId: ask, sender: 'e2e-session@staging', text, isCreatedByUser: false, createdAt: new Date(at.getTime() + 1000), updatedAt: new Date(at.getTime() + 1000) }).insertedId);
db.conversations.insertOne({ conversationId: convo, user: uid, title: 'old letibot e2e', endpoint: 'letibot', model: 'e2e-session@staging', messages: ids, isArchived: false, createdAt: at, updatedAt: at });
JS
log "old-format letibot chat seeded"
