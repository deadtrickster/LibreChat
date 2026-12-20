# LibreChat with letibot patches

A stack on top of LibreChat v0.8.9. Each patch is one commit with its tests.

## Patches

- **artifactd Share button.** The artifact panel gets a Share button that publishes the artifact
  to an artifactd server and copies the link.
  Server route `POST /api/artifacts/share`; ids are `lc-<identifier>-<conversation>`, private,
  project `librechat`.
- **Follow later edits.** A shared artifact is republished when its message is saved again, so the
  link shows the latest version. Shares are tracked in the Mongo collection `artifactd_shares`.
- **GLM tool calls.** GLM streams its first tool-call delta without a `role`; LangChain then builds
  a chunk type that drops `tool_calls` and the tool never runs. For GLM endpoints a missing role
  defaults to `assistant`, and GLM reasoning is replayed in tool loops as for DeepSeek.
- **Read-aloud controls.** The read-aloud button is play, pause, resume, with a separate Stop.
  The whole message goes to the TTS server in one request and plays as the response streams.
- **MCP images out of model context.** On custom endpoints an MCP image result reached the model as
  base64 text and was resent every turn. The model now gets `[image shown to the user]`; the image
  still reaches the user as an attachment.
- **Conversation gallery.** Opening an image shows every image of the conversation in message
  order: swipe, arrow keys or chevrons, a position counter, stops at both ends. Previous, current
  and next are kept decoded on a sliding track, so a swipe never shows a loading frame.
- **Persona memory.** Each persona keeps a graph of what it knows in ArangoDB: facts linked to
  the people they are about, who said them, and the message they came from. It recalls by words
  and through the graph; the owner sees and deletes facts on the persona's Memory tab.

## Social graph

Contacts, contact groups and conversation membership live in ArangoDB; Mongo keeps users and
conversations, and graph vertices are keyed by Mongo ids. REST API under `/api/social`
(`api/server/routes/social.js`), logic in `api/server/services/Social`.

- `ARANGO_URL` - turns the feature on; unset, `/api/social/*` answers 404 and `/enabled` false
- `ARANGO_DB` - database name, default `librechat_social`, created on first use
- `ARANGO_USER`, `ARANGO_PASSWORD` or `ARANGO_PASSWORD_FILE` - credentials

Collections, created with their indexes on first use:

- vertices `users` (name, username), `groups` (owner, name; unique per owner),
  `conversations` (owner)
- edges `contact` (users to users, relation, status pending|accepted, one per pair),
  `in_group` (users to groups), `member_of` (users or personas to conversations,
  role owner|member|persona)

Only accepted contacts can be added to a group or a conversation, and only by its owner.
Removing a contact keeps existing conversation membership.

Tests run against a scratch ArangoDB: set `ARANGO_TEST_URL`, otherwise those specs are skipped.

## Shared conversations

The owner of a conversation invites contacts; members read it, post into it, regenerate and see
its files, and everyone sees the others' turns as they stream. Membership comes from the social
graph; Mongo keeps one conversation document per participant. Logic in
`api/server/services/Collab`.

- The owner keeps their document. Each member gets a seat: the same `conversationId`, their own
  user, `collabOwner` set to the owner. Both sides carry `collabOwner`, which is the sidebar marker.
- Messages stay stored under their author. Reads of a shared history (the message list, a turn's
  model context, files uploaded into it) cover the owner and every member ever admitted, recorded
  in `collabAuthors` on the owner's document.
- A member's turn runs as that member: their keys, memories and agent permissions. They can use an
  agent only if it is shared with them.
- Human messages carry their author's name and avatar in the UI, and reach the model as
  `Name: text`. Persona replies reach it as `Persona: text`.
- One turn at a time: a human post while another participant's turn generates answers 409
  `collab_busy`; a running persona turn is pre-empted. Continuing or editing another
  participant's turn answers 403.
- Live events: `GET /api/convos/:id/events` (server-sent) carries turns starting and ending,
  typing, persona activity and membership changes; the stream closes when the caller is removed.
  Participants attach to each other's generations through the resumable stream routes, read-only.
  `POST /api/convos/:id/typing` reports typing. Events are in-process: one API instance.
- Fork, duplicate and public share links answer 409 for shared conversations. A member deleting
  the conversation leaves it; the owner deleting it removes everyone's rows and memberships.
- Conversations that were never shared have no `collabOwner` and take the unchanged owner-only
  paths. The added fields are optional, so existing documents need no migration.

## Configuration

Server-side env for the Share button:

- `ARTIFACTD_URL` - base URL of the artifactd server
- `ARTIFACTD_TOKEN` - its publish token

Nothing else needs configuring; the other patches use LibreChat's existing settings.

## Persona memory

Server module `api/server/services/PersonaMemory`, off unless `ARANGO_URL` is set (same
`ARANGO_*` settings as the social graph).

Graph:

- vertices `facts` (text, kind fact|preference|event|relation|belief, importance 1-10,
  confidence, accessCount/lastAccessed, validFrom/validTo, createdAt/expiredAt),
  `messages` (what a persona saw: speaker, text, time, `seenBy`), `people` (one per human
  `user:<id>` and persona `persona:<id>`, third parties per persona with aliases)
- edges `knows` persona->fact, `about` fact->person|fact, `said_by` fact->person,
  `derived_from` fact->message, `supersedes` new fact->old, `knows_person` persona->person
  carrying the persona's summary of that person
- ArangoSearch view `memory_search` over fact and message text and people names

Facts are never overwritten. A correction expires the old fact and links it with `supersedes`,
and only the same speaker, or the person the fact is about, can supersede. Recall is one AQL
query fusing BM25 with a graph walk from the people present and the text hits (hub people
capped) by reciprocal rank, plus a small importance/recency/access bonus.

Personas get four tools while they generate: `memory_remember`, `memory_recall`,
`memory_forget` (outdated or delete), `memory_about`. Before each turn, what the persona knows
about the people present goes into its context. A background extractor on a cheap model turns
new messages into ADD/UPDATE/INVALIDATE ops, off the reply path:

- `PERSONA_MEMORY_EXTRACTOR_ENDPOINT`, `PERSONA_MEMORY_EXTRACTOR_MODEL` - the model it runs on
- `PERSONA_MEMORY_EXTRACT_EVERY` - messages per extraction pass, default 1

The owner reads memory grouped by person at `GET /api/social/personas/:id/memory` and deletes
a fact with `DELETE /api/social/personas/:id/memory/:factId`. Anyone else gets 403.

TODO: a reflection job that rebuilds person summaries from valid facts, vector recall as a
third channel, topic vertices.

## Build

```
docker build -f Dockerfile \
  --build-arg BUILD_BRANCH=letibot --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) \
  -t librechat-letibot .
```

Tests run with the repo's jest setup, e.g.
`npx jest packages/api/src/mcp/__tests__/parsers.test.ts` and the client specs next to each
changed component.
