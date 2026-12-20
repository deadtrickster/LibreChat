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
- **Push-to-talk.** The composer mic is a big hold-to-talk button: hold and release to record
  one take, or tap to start and tap again to stop. A ring around it follows the voice level.
  "Send on release" (Settings, Speech) sends the take as soon as it ends; it is on by default on
  touch screens. Takes stop after 60 seconds. A blocked, missing or busy microphone gets its own
  message and the button shows it. No language is sent unless the user picks one, so an
  OpenAI-compatible Whisper server detects it per take. See [Voice input](#voice-input).
- **MCP images out of model context.** On custom endpoints an MCP image result reached the model as
  base64 text and was resent every turn. The model now gets `[image shown to the user]`; the image
  still reaches the user as an attachment.
- **Mind map.** Daily and weekly topic maps of your conversations, each node linked back to
  its chat. See [Mind map](#mind-map).
- **Conversation gallery.** Opening an image shows every image of the conversation in message
  order: swipe, arrow keys or chevrons, a position counter, stops at both ends. Previous, current
  and next are kept decoded on a sliding track, so a swipe never shows a loading frame.
- **letibot card buttons.** Against a letibot session served through `letibot-mcp head-api`, a
  question or permission card arrives as markdown with numbered options. The client draws those
  options as buttons under the message; a click sends the option's number as the next message,
  which is the answer the API takes. `allow_always` is shown disabled - a durable rule is the
  operator's own at a TUI head. Plain OpenAI clients still see and answer the numbered list.
- **Mermaid render service for letibot's TUI.** `services/mermaid-render/` renders a mermaid code
  fence with the exact mermaid build and `mermaid.initialize` config the in-chat diagram uses and
  hands letibot a PNG (or SVG). `POST /render` `{source, theme: dark|light, width?, format?}`
  answers an `image/png` (or `image/svg+xml`, `Accept: image/svg+xml`), a bearer token in
  `Authorization: Bearer …` is required, errors are JSON with an error kind (`parse`, `render`,
  `bad_request` or `unauthorized`) and mermaid's message, and `GET /health` reports
  `{ok, mermaid}`. No route was added to LibreChat's api: the renderer is a separate small
  container (node:24-alpine + chromium) so the api image gains no browser. The one source of truth
  for the look is `client/src/utils/mermaidConfig.ts` - theme, themeVariables hand-off, flowchart
  config and page CSS - imported by `client/src/hooks/Mermaid/useMermaid.ts`,
  `client/src/utils/mermaid.ts` and the service's `render.mjs`. The mermaid version is declared
  once, in `client/package.json`, and the service image installs that range and serves the
  installed `mermaid/dist/mermaid.min.js` to headless chromium. Its render page widens the SVG
  edge-label boxes by the same `EDGE_LABEL_PAD` the client's `padEdgeLabelRects` uses, so the
  picture letibot draws carries the same label padding as the in-chat diagram. See
  `services/mermaid-render/docker-compose.mermaid-render.yml` for a deploy snippet.

## Configuration

Server-side env for the Share button:

- `ARTIFACTD_URL` - base URL of the artifactd server
- `ARTIFACTD_TOKEN` - its publish token

The mermaid render service runs as its own container (see `services/mermaid-render/`):

- `MERMAID_RENDER_TOKEN` - required bearer token every `POST /render` must present
- `PORT` - listen port (default `3088`), published on `127.0.0.1` for letibot on the same host
- `CHROMIUM` - browser binary (defaults to `chromium-browser` in the image)
- `MERMAID_RENDER_TIMEOUT_MS` - one render's browser timeout (default 20000)

The letibot head reads it from `~/.config/letibot/leticode.toml`:

```toml
[render]
mermaid_url = "http://127.0.0.1:3088/render"
mermaid_token_file = "~/.config/letibot/mermaid.token"
```

Nothing else needs configuring; the other patches use LibreChat's existing settings.
A letibot session is an ordinary custom endpoint: its name, base URL and per-account token
(`apiKey: user_provided`) are deployment settings and are not part of this repository.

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

## Voice input

The mic records in the browser and posts the take to `/api/files/speech/stt`, which relays it to
the configured `speech.stt` server. A local faster-whisper server (for example speaches) with
`large-v3-turbo` detects the language and punctuates on its own. `speech.stt.openai.prompt` is
passed to Whisper as its initial prompt; a short one with a persona's name ("Vega.") fixes how
the name is spelled without costing punctuation. Mixed-script prompts can change the script of
the transcript, so keep it in one script.

```yaml
speech:
  stt:
    openai:
      url: 'http://whisper:8000/v1/audio/transcriptions'
      apiKey: 'local'
      model: 'deepdml/faster-whisper-large-v3-turbo-ct2'
      prompt: 'Vega.'
  speechTab:
    speechToText:
      engineSTT: 'external'
```

## Build

```
docker build -f Dockerfile \
  --build-arg BUILD_BRANCH=letibot --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) \
  -t librechat-letibot .
```

Tests run with the repo's jest setup, e.g.
`npx jest packages/api/src/mcp/__tests__/parsers.test.ts` and the client specs next to each
changed component. The mermaid render service has node:24 tests of its own:
`node --test services/mermaid-render/test/`.
