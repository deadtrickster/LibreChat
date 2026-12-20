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
- **Mind map.** Daily and weekly topic maps of your conversations, each node linked back to
  its chat. See [Mind map](#mind-map).
- **Conversation gallery.** Opening an image shows every image of the conversation in message
  order: swipe, arrow keys or chevrons, a position counter, stops at both ends. Previous, current
  and next are kept decoded on a sliding track, so a swipe never shows a loading frame.
- **Quick questions and the chat list.** The sidebar no longer grows into a wall of one-question
  chats: it shows a bounded page with a Load more button and ranks chats by importance instead of
  plain recency. An optional Auto-archive setting can move old single-question chats into the
  existing Archived chats view.

## Quick questions

The chat list ranks conversations by an importance score computed on the server and stored on the
conversation (`importanceScore`), built from the message counters kept on save (`userTurnCount`,
`totalCharCount`, `attachmentCount`), attachments, bookmarks (tags), a pin and a share, with a
weekly half-life decay so an old long conversation stops blocking new ones. The default ordering is
that score, shown as one list; Updated / Created / Title remain selectable from the sort menu. The
list API (`GET /api/convos?sortBy=importance`) returns the score and the counters so other views can
reuse them.

Each page of the list holds 30 chats by default (Settings > Chat > Chats per page offers 20, 30, 50
or 100) and asks for the next page only when **Load more** is clicked. Scores and missing counters
are refreshed lazily when the list is requested, bounded per call; `node
config/backfill-conversation-importance.js` fills the whole collection in one pass.

Settings > Chat > Archive quick questions is off by default. Set to a number of days, the server
files away conversations with at most one user message, no pin, bookmark, share or project, and no
activity for that long: they keep their last-activity date and appear under Archived chats. A
conversation with a second user message is never archived.

## Configuration

Server-side env for the Share button:

- `ARTIFACTD_URL` - base URL of the artifactd server
- `ARTIFACTD_TOKEN` - its publish token

Nothing else needs configuring; the other patches use LibreChat's existing settings.

## Mind map

A daily and weekly mind map of your own conversations, under Mind map in the sidebar
(`/mindmap`). Topics sit around the day or week, conversations hang off their topic, and dashed
lines join related topics. Tap a conversation to open it, tap a topic for its summary. Pinch or
wheel to zoom, drag to pan.

The graph lives in the same ArangoDB as the social graph (`ARANGO_URL`, `ARANGO_DB`, ...). The
feature is off when `ARANGO_URL` is unset, or with `MINDMAP_ENABLED=false`.

- Vertices `periods` (one per user and UTC day or ISO week), `topics` (name, summary, centroid
  embedding), `conv_summaries` (one per conversation: summary, key points, embedding, turn count,
  importance, `conversationId`).
- Edges `covers` (period -> topic), `mentions` (topic -> conversation summary, weight is the
  similarity, `primary: false` for a secondary mention), `related` (topic - topic, weighted by
  centroid similarity and shared conversations), `rolls_up` (week -> day).

A period is built when it is first opened, and again when one of its conversations changed. The
view polls while it builds. Only new or changed conversations are summarised, so a day costs one
summary call per changed conversation, one batched embeddings call, and at most one call naming
the multi-conversation topics whose membership is new. A week reuses its days' summaries and
topic names.

- `MINDMAP_SUMMARY_ENDPOINT`, `MINDMAP_SUMMARY_MODEL` - a LibreChat endpoint name and model for
  summaries and topic names, run with the owner's keys like title generation. Unset: an
  extractive summary (title and first question), no model calls.
- `MINDMAP_EMBEDDINGS_URL`, `MINDMAP_EMBEDDINGS_MODEL`, `MINDMAP_EMBEDDINGS_API_KEY` - an
  OpenAI-compatible `/embeddings` endpoint. Unset: the RAG API settings `RAG_OPENAI_BASEURL`,
  `RAG_OPENAI_API_KEY`, `EMBEDDINGS_MODEL` when those are set, otherwise a local hashed
  bag-of-words embedding.
- `MINDMAP_TOPIC_THRESHOLD` - cosine similarity at which conversations share a topic (default
  0.55 for model embeddings, 0.2 for the local one).
- `MINDMAP_MAX_CONVERSATIONS` - most conversations per day, busiest first (default 200).

## Build

```
docker build -f Dockerfile \
  --build-arg BUILD_BRANCH=letibot --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) \
  -t librechat-letibot .
```

Tests run with the repo's jest setup, e.g.
`npx jest packages/api/src/mcp/__tests__/parsers.test.ts` and the client specs next to each
changed component.
