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

## Build

```
docker build -f Dockerfile \
  --build-arg BUILD_BRANCH=letibot --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) \
  -t librechat-letibot .
```

Tests run with the repo's jest setup, e.g.
`npx jest packages/api/src/mcp/__tests__/parsers.test.ts` and the client specs next to each
changed component.
