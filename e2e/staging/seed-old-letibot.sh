#!/usr/bin/env bash
# Seed letibot chats for Alex stored the way rc-31 stored a turn: the head's fences and their
# readable fallbacks raw in the message text, no content parts. The read path has to map them.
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

// A second old chat with every other fence the head writes, a card saved before cards were
// fences, and a stopped turn: the read hands all of it over as parts.
const parts = '6f1d3e1a-5c3b-4a51-9a3e-0000000000a4';
const block = (tag, body, fallback) => {
  const lines = ['```letibot-' + tag, JSON.stringify(body), '```'];
  if (fallback) lines.push('<!-- letibot:fallback:start -->', fallback, '<!-- letibot:fallback:end -->');
  return lines.join('\n');
};
const question = {
  version: 1,
  kind: 'question',
  title: 'The session asks a question',
  body: 'Which database should the migration target?',
  because: 'the schema depends on it',
  target: '',
  options: [
    { number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false },
    { number: 2, label: 'sqlite', option_id: null, kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
};
const replies = [
  [
    'Looking at the migration first.',
    block('tool', { ...fence, id: 'call_old_parts' }, '> read: notes.txt - ok, 1| 412 passed'),
    block('notice', { version: 1, level: 'warn', code: 'provider_stall', text: 'The provider did not answer for 90 s; the session waited.', model: 'e2e-session@staging', since_ms: 0 }),
    'I changed two files.',
    block('files', { version: 1, files: [{ path: 'db/migrate/0042_add_index.sql', added: 12, removed: 0, created: true }, { path: 'src/store.rs', added: 3, removed: 1, created: false }] }, 'Files changed: `db/migrate/0042_add_index.sql` (+12 -0), `src/store.rs` (+3 -1)'),
    block('card', question, '**The session asks a question**\nWhich database should the migration target?\n1. postgres\n2. sqlite'),
  ].join('\n'),
  [
    'Before the deploy.',
    '**The session needs permission**',
    'run the migration on the staging database',
    '`psql -f db/migrate/0042_add_index.sql`',
    '1. Allow once',
    '2. Allow always _(shown; only answerable from a TUI head)_',
    '3. Deny',
    '',
    'Reply with an option number.',
  ].join('\n'),
  'Half a reply before the stop.\n_Stopped._',
  [
    'Going with the answer.',
    block('card', { ...question, settled: true, note: 'answered in this chat', answer: 'postgres' }, '**The session asks a question**\nWhich database should the migration target?\n_(answered in this chat)_'),
  ].join('\n'),
];
const pbase = { ...base, conversationId: parts };
db.messages.deleteMany({ conversationId: parts });
db.conversations.deleteMany({ conversationId: parts });
const pids = [];
let parent = '00000000-0000-0000-0000-000000000000';
replies.forEach((text, n) => {
  const t = new Date(at.getTime() + n * 2000);
  const askId = `6f1d3e1a-5c3b-4a51-9a3e-00000000${String(n).padStart(2, '0')}b4`;
  const replyId = `6f1d3e1a-5c3b-4a51-9a3e-00000000${String(n).padStart(2, '0')}c4`;
  pids.push(db.messages.insertOne({ ...pbase, messageId: askId, parentMessageId: parent, sender: 'User', text: String(n + 1), isCreatedByUser: true, createdAt: t, updatedAt: t }).insertedId);
  const later = new Date(t.getTime() + 1000);
  const metadata = n === 1 ? { metadata: { letibotReqId: 'req-old-legacy' } } : {};
  pids.push(db.messages.insertOne({ ...pbase, messageId: replyId, parentMessageId: askId, sender: 'e2e-session@staging', text, isCreatedByUser: false, ...metadata, createdAt: later, updatedAt: later }).insertedId);
  parent = replyId;
});
db.conversations.insertOne({ conversationId: parts, user: uid, title: 'old letibot parts e2e', endpoint: 'letibot', model: 'e2e-session@staging', messages: pids, isArchived: false, createdAt: at, updatedAt: at });

// A third old chat as a person reads one back: files and a card, then a run of the harness's notes
// stored as prose (a daemon line, a room line, a monitor note and the no-op answers between them),
// then a picture. The picture's id is the one the mock derives for the media golden's call, so the
// media route answers for it once that golden has been served for this session.
const notes = '6f1d3e1a-5c3b-4a51-9a3e-0000000000a5';
const session = 'e2e-session@staging';
const pictureId = 'm-' + require('crypto').createHash('sha256').update(`${session}:call_read_pic:0`).digest('hex').slice(0, 24);
const notesReplies = [
  [
    'Looking at the migration first.',
    block('files', { version: 1, files: [{ path: 'db/migrate/0042_add_index.sql', added: 12, removed: 0, created: true }, { path: 'src/store.rs', added: 3, removed: 1, created: false }] }, 'Files changed: `db/migrate/0042_add_index.sql` (+12 -0), `src/store.rs` (+3 -1)'),
    block('card', question, '**The session asks a question**\nWhich database should the migration target?\n1. postgres\n2. sqlite'),
  ].join('\n'),
  [
    '[restart] The daemon restarted (down 1s). Nothing was running.',
    '#7471 [host] from alex@box1 (box1/cc-e90320f4-b550-4aa0) to all\n> "stack 10 deployed, head-api restarted."',
    'Standing by.',
    '[monitor] beyond the ask: wrote /tmp/spill/a.js outside the worktree',
    'Nothing pending.',
  ].join('\n\n'),
  [
    'The login page as the session saw it.',
    block('media', { version: 1, call_id: 'call_read_pic', items: [{ id: pictureId, kind: 'image', mime: 'image/png', name: 'shot.png', bytes: 332, width: 8, height: 8 }] }, '> media: shot.png - image image/png, 8×8, 332 B'),
  ].join('\n'),
];
const nbase = { ...base, conversationId: notes };
db.messages.deleteMany({ conversationId: notes });
db.conversations.deleteMany({ conversationId: notes });
const nids = [];
let nparent = '00000000-0000-0000-0000-000000000000';
notesReplies.forEach((text, n) => {
  const t = new Date(at.getTime() + n * 2000);
  const askId = `6f1d3e1a-5c3b-4a51-9a3e-00000000${String(n).padStart(2, '0')}b5`;
  const replyId = `6f1d3e1a-5c3b-4a51-9a3e-00000000${String(n).padStart(2, '0')}c5`;
  nids.push(db.messages.insertOne({ ...nbase, messageId: askId, parentMessageId: nparent, sender: 'User', text: String(n + 1), isCreatedByUser: true, createdAt: t, updatedAt: t }).insertedId);
  const later = new Date(t.getTime() + 1000);
  nids.push(db.messages.insertOne({ ...nbase, messageId: replyId, parentMessageId: askId, sender: session, text, isCreatedByUser: false, createdAt: later, updatedAt: later }).insertedId);
  nparent = replyId;
});
db.conversations.insertOne({ conversationId: notes, user: uid, title: 'old letibot notes e2e', endpoint: 'letibot', model: session, messages: nids, isArchived: false, createdAt: at, updatedAt: at });
JS
log "old-format letibot chats seeded"
