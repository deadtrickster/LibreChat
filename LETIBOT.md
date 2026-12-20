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
- **Mermaid render service for letibot's TUI.** `services/mermaid-render/` renders a ```mermaid
  fence with the exact mermaid build and `mermaid.initialize` config the in-chat diagram uses and
  hands letibot a PNG (or SVG). `POST /render` `{source, theme: dark|light, width?, format?}`
  answers an `image/png` (or `image/svg+xml`, `Accept: image/svg+xml`), a bearer token in
  `Authorization: Bearer …` is required, errors are JSON (`{"error":{"kind":"parse"|"render"|
  "bad_request"|"unauthorized","message":"…"}}` with mermaid's parse error), and `GET /health`
  reports `{ok, mermaid}`. No route was added to LibreChat's api: the renderer is a separate small
  container (node:24-alpine + chromium) so the api image gains no browser. The one source of truth
  for the look is `client/src/utils/mermaidConfig.ts` - theme, themeVariables hand-off, flowchart
  config and page CSS - imported by `client/src/hooks/Mermaid/useMermaid.ts`,
  `client/src/utils/mermaid.ts` and the service's `render.mjs`. The mermaid version is declared
  once, in `client/package.json`, and the service image installs that range and serves the
  installed `mermaid/dist/mermaid.min.js` to headless chromium. See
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
