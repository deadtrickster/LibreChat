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
- **letibot card buttons.** Against a letibot session served through `letibot-mcp head-api`, a
  question or permission card arrives as markdown with numbered options. The client draws those
  options as buttons under the message; a click sends the option's number as the next message,
  which is the answer the API takes. `allow_always` is shown disabled - a durable rule is the
  operator's own at a TUI head. Plain OpenAI clients still see and answer the numbered list.

## Configuration

Server-side env for the Share button:

- `ARTIFACTD_URL` - base URL of the artifactd server
- `ARTIFACTD_TOKEN` - its publish token

Nothing else needs configuring; the other patches use LibreChat's existing settings.
A letibot session is an ordinary custom endpoint: its name, base URL and per-account token
(`apiKey: user_provided`) are deployment settings and are not part of this repository.

## Build

```
docker build -f Dockerfile \
  --build-arg BUILD_BRANCH=letibot --build-arg BUILD_COMMIT=$(git rev-parse --short HEAD) \
  -t librechat-letibot .
```

Tests run with the repo's jest setup, e.g.
`npx jest packages/api/src/mcp/__tests__/parsers.test.ts` and the client specs next to each
changed component.
