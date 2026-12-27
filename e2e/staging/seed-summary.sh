#!/usr/bin/env bash
# Seed a chat for Alex whose reply opens with a long conversation summary written in markdown,
# so a spec can read how the summary row draws headings, lists, bold and inline code.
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
const convo = '6f1d3e1a-5c3b-4a51-9a3e-0000000000b1';
const ask = '6f1d3e1a-5c3b-4a51-9a3e-0000000001b1';
const reply = '6f1d3e1a-5c3b-4a51-9a3e-0000000002b1';
const at = new Date(Date.now() - 3600000);
const summary = [
  '## Goal',
  'Let the operator add tags to artifacts from the viewer.',
  '',
  '## Constraints & Preferences',
  '- Answer in English unless the operator writes another language.',
  '- Never push or merge `main`; push branches only.',
  '- Prod changes use `.bak` backups; config lives in `/home/alex/.config/artifactd/config.json`.',
  '- Go commands require `/home/alex/.local/go/bin/go` and builds run with `memory: "2G"`.',
  '',
  '## Progress',
  '### Done',
  '- **Viewer identity via the proxy (step 2)**',
  '  - Branch `ik/data-viewer-session`, commit `c1f6215`, worktree `/build/artifactd-viewer`.',
  '  - Added config `proxy-secret-file` / env `ARTIFACTD_PROXY_SECRET_FILE`.',
  '- **Tag editing**: `POST /api/artifact/{id}/tags` accepts `{tags: [...]}`.',
  '### In progress',
  '1. Playwright check of the `+ tag` chip.',
  '2. Release notes.',
  '',
  '## Next steps',
  '- Deploy `3deac6a` after review.',
].join('\n');
const base = { conversationId: convo, user: uid, endpoint: 'openAI', model: 'gpt-4o-mini', unfinished: false, error: false };
db.messages.deleteMany({ conversationId: convo });
db.conversations.deleteMany({ conversationId: convo });
const ids = [];
ids.push(db.messages.insertOne({ ...base, messageId: ask, parentMessageId: '00000000-0000-0000-0000-000000000000', sender: 'User', text: 'continue', isCreatedByUser: true, createdAt: at, updatedAt: at }).insertedId);
const later = new Date(at.getTime() + 1000);
ids.push(db.messages.insertOne({
  ...base,
  messageId: reply,
  parentMessageId: ask,
  sender: 'Assistant',
  text: '',
  isCreatedByUser: false,
  content: [
    { type: 'summary', content: [{ type: 'text', text: summary }], tokenCount: 812, model: 'gpt-4o-mini', provider: 'openAI', summarizing: false },
    { type: 'text', text: 'Picked up from the summary: the tag chip is next.' },
  ],
  createdAt: later,
  updatedAt: later,
}).insertedId);
db.conversations.insertOne({ conversationId: convo, user: uid, title: 'summary e2e', endpoint: 'openAI', model: 'gpt-4o-mini', messages: ids, isArchived: false, createdAt: at, updatedAt: later });
JS
log "seeded the summary chat"
