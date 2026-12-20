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

## Personas

A persona is a named identity a user owns: a model (endpoint and model, or a saved agent),
instructions, an avatar and a home chat. Talking to it in its home chat is how it builds
context. Added to a group conversation, it takes part on its own. Needs `ARANGO_URL`, like the
social graph. REST under `/api/social/personas`, logic in `api/server/services/Personas`,
UI in the Personas sidebar section.

- After every saved message, each persona present makes a short tool-less call
  (`{speak, urgency, reason}`) on its own model or the conversation's decider model.
- One speaker at a time: the most urgent persona over the threshold gets the floor after a short
  random delay. An @mention forces that persona. Personas answer each other too.
- Brakes: a budget of persona turns since the last human message, a per-persona cooldown, a
  human post cancels any queued or running persona turn, and the conversation owner can pause.
- A reply runs through the agents SDK with the persona's instructions, the last messages of its
  home chat (and the home chat summary, if any), what its memory knows about the people present,
  and the group conversation. Replies are saved in the group conversation only, under the
  persona's name and avatar, paid by the conversation owner.
- Every message a persona sees, in a group chat or its home chat, is queued for its memory
  extractor, and its replies carry the memory tools (see Persona memory). Deleting a persona
  deletes its memory; its home chat stays.

The scheduler runs in the API process. Settings, the turn count and cooldowns are stored in
the `persona_floors` collection; a restart drops only a queued turn, and the next message
starts a new round.

- `PERSONA_HOME_MESSAGES` (20), `PERSONA_HOME_CHARS` (12000) - home history in a reply
- `PERSONA_GROUP_MESSAGES` (40), `PERSONA_GROUP_CHARS` (16000) - group history in a reply
- `PERSONA_DECIDER_ENDPOINT`, `PERSONA_DECIDER_MODEL` - default cheap model for speak decisions

Per conversation: threshold (0.55), turn budget (6), cooldown (20 s), decider model, pause.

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
