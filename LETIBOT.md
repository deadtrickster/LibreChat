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
