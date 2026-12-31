# letichat

Letichat is LibreChat with letibot patches: a stack on top of LibreChat v0.8.9, MIT licensed like
upstream. Each patch is one commit with its tests.

## Patches

- **artifactd Share button.** The artifact panel gets a Share button that publishes the artifact
  to an artifactd server and copies the link.
  Server route `POST /api/artifacts/share`; ids are `lc-<identifier>-<conversation>`, private,
  project `librechat`.
- **Follow later edits.** A shared artifact is republished when its message is saved again, so the
  link shows the latest version. Shares are tracked in the Mongo collection `artifactd_shares`.
- **An edit of a shared artifact reaches its chat.** artifactd posts every viewer edit to
  `POST /api/artifacts/edited` under a bearer it holds (`ARTIFACTD_NOTIFY_TOKEN`), and LibreChat
  sends the edit line as the operator's own prompt into the chat the artifact came from: the
  publish meta carries the origin (`kind: librechat`, conversation, user, message, identifier), and
  a letibot origin is woken only when its session is remote-controlled and bound to that chat —
  anything else is skipped and named in the answer. `POST /api/artifacts/edit-check` answers the
  viewer that same question before it offers an edit. Neither route takes a key from the browser;
  a token that is not configured is a 503 and another bearer is a 401.
- **GLM tool calls.** GLM streams its first tool-call delta without a `role`; LangChain then builds
  a chunk type that drops `tool_calls` and the tool never runs. For GLM endpoints a missing role
  defaults to `assistant`, and GLM reasoning is replayed in tool loops as for DeepSeek.
- **Read-aloud controls.** The read-aloud button is play, pause, resume, with a separate Stop.
  The whole message goes to the TTS server in one request and plays as the response streams.
- **Persona voices.** A persona has a voice per language and reads its replies aloud as they
  arrive. See [Persona voices](#persona-voices).
- **Push-to-talk.** The composer mic is a big hold-to-talk button: hold and release to record
  one take, or tap to start and tap again to stop. A ring around it follows the voice level.
  "Send on release" (Settings, Speech) sends the take as soon as it ends; it is on by default on
  touch screens. Takes stop after 60 seconds. A blocked, missing or busy microphone gets its own
  message and the button shows it. No language is sent unless the user picks one, so an
  OpenAI-compatible Whisper server detects it per take. See [Voice input](#voice-input).
- **MCP images out of model context.** On custom endpoints an MCP image result reached the model as
  base64 text and was resent every turn. The model now gets `[image shown to the user]`; the image
  still reaches the user as an attachment.
- **An attached image a tool can open.** A photo the user attaches reaches the model as pixels
  only, so a tool that takes an image URL had nothing to call. Each attached image now has a handle
  in the turn's context, `attachment:<file_id>`; an MCP tool call whose `url`, `data_url`, `image` or
  `image_url` argument carries that handle has it replaced, before the call leaves the server, with a
  `data:image/...;base64,...` URL read from the requesting user's own file storage (images only,
  10 MB cap, other users' files refused). The handle is per message, so a photo attached on an
  earlier turn is still reachable. A tool that returns an image keeps its text output in the
  history, so an id it hands back (an `image_id`) is still in context on the next turn. See
  [Attachment handles for tools](#attachment-handles-for-tools).
- **Mind map.** Daily and weekly topic maps of your conversations, each node linked back to
  its chat. See [Mind map](#mind-map).
- **Conversation gallery.** Opening an image shows every image of the conversation in message
  order: swipe, arrow keys or chevrons, a position counter, stops at both ends. Previous, current
  and next are kept decoded on a sliding track, so a swipe never shows a loading frame.
- **letibot cards and tool rows.** Against a letibot session served through `letibot-mcp head-api`, a
  card arrives as a fenced `letibot-card` JSON contract followed by readable markdown between
  `letibot:fallback` markers. The client draws the contract as read-only history (title, session
  reason, numbered options, and whether the card is open or was answered); its buttons are gone and
  a chat message is always a prompt. A tool result arrives as a `letibot-tool` JSON fence and draws
  as a tool row with its outcome; a status chip shows running, waiting on a card, or done. Plain
  OpenAI clients still see the fallback markdown and numbered list. See
  [The card dock](#the-card-dock) for where a card is answered now.
- **Diff cards.** A `letibot-tool` fence whose call changed a file carries `edits`, one per file:
  the path, whether it was created, the lines added and removed, and the hunks as unified-diff
  lines numbered on each side. The client draws each as a diff card under the tool row (the path,
  `+N -M`, coloured lines with both gutters, folded past twelve lines behind "Show all", and what
  the head said of the change above the lines), and the turn's `letibot-files` fence as the list
  of files it changed, each row a jump back to its diff. A fence without `edits` is the tool row it
  always was. See [Diff cards](#diff-cards).
- **Media a tool made.** Right after a call's tool fence, head-api may put a `letibot-media` fence
  naming the picture, STL, clip or file the call made, with no byte in it. Under the tool row the
  client draws the pictures as thumbnails that open the gallery, an STL in the 3D viewer, a clip
  in the browser's own player and a file as a named row with its size; the bytes come through the
  fork's `GET /api/letibot/media/{id}`, read from head-api with the user's own key, and nothing is
  fetched until the row is on screen. See [Media a tool made](#media-a-tool-made).
- **The card dock.** Open cards of a letibot session sit pinned above the composer, one at a time
  with `1 of 3`; arrows skip between cards, a click, a digit or the card's own reply box answers
  exactly the card on screen by its `req_id`, and a hide button collapses the dock to a `3 cards`
  pill remembered per conversation. The sidebar badge and the tab title count a user's open cards,
  and a small island opens the chat cards are waiting in; below the drawer breakpoint it is a
  full-width line under the chat header, not a pill over it. See [The card dock](#the-card-dock).
- **Stop and notices.** The composer's Stop on a letibot chat asks head-api to interrupt the
  session first (`POST /api/letibot/interrupt`), since closing the stream does not stop its turn;
  the button spins until head-api answered and the stream is left a moment to end with `_Stopped._`.
  A provider notice is one line in its level's colour where it arrives in a reply, and the latest
  one (`GET /api/letibot/status`) a banner above the composer: since when, Dismiss, Retry on error.
- **A card that asks for a value.** A `sudo`, `secret` or `text` card is answered in its own field
  above the composer — masked for a password, plain for a value — and its answer goes to
  `POST /api/letibot/cards/secret`, forwarded to head-api with the user's own key. The value is kept
  nowhere: not in a message, not in Mongo, not in the query cache or an atom, not in localStorage,
  not in a server log. A failure says what went wrong here and never repeats what head-api said;
  Cancel sends `{"refuse":true}` and no value at all. See
  [A card that asks for a value](#a-card-that-asks-for-a-value).
- **The turn goes on after the answer.** When answering a dock card unblocks a session whose turn is
  still running, head-api's answer reply carries `follow: true`. The chat then starts a turn with no
  prompt and no user bubble of its own — `letibot: { follow: true }` on the payload, `text` empty —
  and the endpoint streams the rest of that turn into the chat. An answer that left nothing running
  ends the turn as before.
- **Session commands (slash verbs).** A letibot chat runs head-api's verbs only from an explicit act:
  the `/` button by the composer's `+` (`Ctrl+/` with the caret inside) lists what
  `GET /v1/sessions/{model}/verbs` offers, each with the arguments it takes; the chat header's
  overflow menu carries the same list on a phone. A pick posts the whole line to
  `POST /api/letibot/verb` and shows head's own answer beside it. Typed text stays a prompt, and a
  key that is not the session's owner is told to pair one.
- **Fresh model list for a changing endpoint.** A custom endpoint's `models.fetchNoCache: true` skips
  the model-query cache for that endpoint, and `validateAgentModel` reloads its list once when a
  request names a model the list lacks. The client asks for the selected endpoint's list when the
  model selector opens and on window focus, and the header's label follows the conversation: it
  shows the conversation's own model name while the selector's list has not resolved its endpoint
  or spec yet, and reads `Select a model` only for a conversation without a model.
- **A provider that is out hides itself.** A turn that ends `out_of_balance` or `invalid_key`
  greys its endpoint in the model picker, with the reason, and takes no new chats on it; the
  failed turn's error card has one button, `Switch to <fallback>`, that moves the chat onto the
  deployment's fallback model and leaves one row saying so. A provider that answers again is let
  back in: every 10 minutes, on an administrator's models request, or when a chat that stayed on
  it gets an answer. See [A provider that is out](#a-provider-that-is-out).
- **A custom endpoint's per-user key.** A custom endpoint with `apiKey: user_provided` is validated
  with the requesting user's own stored key, never a server key. When that key is missing, expired
  or unreadable the send is refused with `no_user_key`, `expired_user_key` or `invalid_user_key`
  (naming the endpoint, and the expiry for an expired key) before the model list is consulted, so
  the error offers the key dialog instead of reporting the model as unavailable; the model list
  itself still falls back to `models.default` for a user with no key. `GET /api/keys?name=` answers
  `{ expiresAt: null }` for a key that does not exist, which the client now reads as no key rather
  than `never` - the provider-keys settings row shows Not set, and the composer asks for the key.
  A saved key no longer expires unless its user picks an expiry: the "Set API key" dialog offers
  `never` first (it offered 12 hours, and the Key collection's TTL index on `expiresAt` deleted
  the key the next day). The dropdown keeps every shorter option, and `interface.userKeyExpiry`
  in `librechat.yaml` (`never`, `30m`, `2h`, `12h`, `1d`, `7d`, `30d`; default `never`) picks
  what the dialog offers first.
- **Verbosity.** A chat's verbosity is letibot's TUI `/verbosity` ladder: Conversation (your
  messages and the answers), Read edits (plus each edit with its diff), Terse (plus one row per tool
  call), Normal (plus thinking, folded; the default) and Loud (plus who else changed what in a
  shared chat, and background notes and wake turns unfolded). Below Loud each run of notes or wake
  turn is one line, drawn at every rung: a delivery and the session's answer to it are the
  conversation. Switches for edits, tool calls, tool payloads, thinking and system rows make a
  custom set, refused where no rung could draw it, as the TUI refuses it. It only hides or folds
  rows: cards, notices, errors and the user's own messages and acts are never hidden, and an edit
  row is its title and diff, with the raw arguments only when tool payloads are open. Per chat, kept
  in the browser; the header button, or the overflow menu on a phone; the default in Settings, Chat.
- **Human tool labels.** A tool row, the live line above it, a group header, a background task
  card, a subagent progress row and a letibot tool row name the tool the way a person would
  ("Preparing Web Search", not `brave_web_search` or `search_mcp_Google`), and the expanded panel's
  header keeps the raw id beside the label. One resolver, `getToolDisplayLabel` in
  `packages/chat/src/core/parts/toolLabels.ts`. See [Tool labels](#tool-labels).
- **Readable provider failures, one switch row.** A provider that fails a turn (402, 401, 429,
  5xx, a refused connection) ends it with a sentence naming the endpoint and saying what to do
  ("Broke is out of balance (status 402): ..."), on every member's page of a shared chat; the
  provider's own words stay under it. A model switch in a shared chat is one event row,
  `Kid switched the model: Mock Assistant → broke-402`, with its time in sight and no actions: a
  saved turn's bookkeeping `agent_id` no longer writes a second line, and an agents spec is named
  by its agent, not "another model". See [Shared conversations](#shared-conversations).
- **A background model call queues behind the turn.** A self-hosted llama server schedules by
  `X-Llama-Priority`: `batch` queues behind live turns, and every call LibreChat made counted as
  interactive, so a title or the memory pass took the chair in front of the person's own turn. The
  mark is per call — `background` on the provider's initialize params — and `getOpenAIConfig` turns
  it into the header only when the base URL is a private address or a bare compose name (ip's
  `isPrivateIP`, so no host is written down); a cloud endpoint is never marked. Marked: conversation
  titles, the memory agent, summarisation (and the copy a self-summarizing agent hands the SDK,
  never the agent's own), activity labels, mind-map summaries, the persona memory extractor and the
  speak decision. The person's own turn and persona replies stay interactive.
- **A turn after a model switch, and a refused turn's trace.** A shared chat's settings answer
  carried `null` for fields it no longer held, which the client schema refused, so after a
  fallback switch every later turn from that page never left: an empty selection field is now
  unset, never stored as `null`, and the answer names every field so the page clears what the
  chat dropped. A send that never leaves says why in one line under the composer, gone on the
  next edit, and a failed start hands the typed words back to the box; a turn the server refuses
  writes one small line the chat reads, live and after a reload. In the model picker a greyed
  row no longer closes the list under the click. A letibot turn that ends with nothing readable
  in it — empty text, or only a notice — shows one faint line ("The session ended its turn
  without a reply.") instead of a blank bubble. See
  [Shared conversations](#shared-conversations).
- **Waiting letibot cards.** `POST /api/letibot/notify` (shared secret, `Authorization: Bearer`)
  lets head-api deliver a card raised while no LibreChat request is attached: the label maps to an
  account, the account's most recent conversation with that session (matched by endpoint and
  model/session id, or created) is found, and the card is announced on the server event bus — the
  dock, the sidebar badge, the island, the tab title and web push all follow it. A pushed card is
  never a chat message, whichever seat raised it; a `resolved` notice only announces that the card
  was answered elsewhere. See [Waiting letibot cards](#waiting-letibot-cards).
- **letibot pairing (device code).** A custom endpoint marked `letibotPairing: true` links its
  LibreChat account to `letibot-mcp head-api` without pasting a key: the API-key dialog asks for
  a device code, shows `type /login chat <code> in a letibot head`, and the spoken approval lands
  the token as that user's key for the endpoint. See
  [letibot pairing](#letibot-pairing-device-code).
- **Android app download.** With `ANDROID_APK_DIR` set, the server hands out `letichat.apk` and
  its `version.json` at `/download/android/`, with no login, and Settings > About links to the
  download page. Unset, the routes are 404 and the link is hidden. See
  [Android app download](#android-app-download).
- **Sign in with your phone.** A TV or other keyboard-less device opens `/device-login`, shows a
  code and a QR, and a signed-in phone approves it on `/activate`; the device gets a normal
  session. See [Sign in with your phone](#sign-in-with-your-phone).
- **Personal assistant.** One assistant per person with a pinned Assistant chat, reminders and
  timers on a wall-clock scheduler, a talk endpoint that routes by rules, one model call or a
  queued handoff, and family roles with per-kid safety levels. See
  [Personal assistant](#personal-assistant).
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
- **Persona memory.** Each persona keeps a graph of what it knows in ArangoDB: facts linked to
  the people they are about, who said them, and the message they came from. A fact is recalled
  only into a conversation whose every human was in the audience it was said to. It recalls by
  words and through the graph; the owner sees and deletes facts on the persona's Memory tab. See
  [Persona memory](#persona-memory).
- **Question cards.** Personas post tappable question cards for quizzes and polls. See
  [Question cards](#question-cards).
- **Quick questions and the chat list.** The sidebar no longer grows into a wall of one-question
  chats: it shows a bounded page with a Load more button and ranks chats by importance instead of
  plain recency. An optional Auto-archive setting can move old single-question chats into the
  existing Archived chats view.
- **draw.io diagrams.** A ` ```drawio ` fence, a `.drawio` / `.drawio.svg` / `.drawio.png`
  file attachment and an artifact of type `drawio` all render as a diagram with pinch, pan and
  double-tap-to-fit on a phone; Edit opens the vendored draw.io editor and saves the new XML back
  into the message, live for every participant of a shared chat. draw.io 31.1.8 is vendored under
  `client/public/drawio/` (Apache-2.0) and served same-origin, so nothing calls
  app.diagrams.net. See [draw.io diagrams](#drawio-diagrams).
- **Web push notifications.** A card opened in a letibot session, an @mention of the user, and a
  message in a shared chat they are not looking at reach their phone and desktop as a standard
  Web Push notification (VAPID, `aes128gcm`), through the service worker. Settings > Notifications
  holds "enable on this device", a test button and the three per-kind toggles. See
  [Web push](#web-push).
- **The session's LLM and mode in the header.** In a letibot chat the model picker names the session,
  so two chips beside it name what the session actually runs: its LLM and its working mode. Picking
  an LLM posts `{endpoint, model, llm, when}`, where `when` is `now` or `turn_end` - during a run
  `turn_end` is the default, so a switch never cuts a turn in half. `allow-all` is not set by the
  click: it answers 202 with a consent card, which the dock opens and only an act on that card
  answers. The line above the composer reads the session's state (running, asking, idle) and how much
  of its context window is used - amber at four fifths, red near the end. It is a caption on the
  message column, not a box, and a folded card pill above it keeps the same edges. Each chip carries
  an icon and a whole short value (the model's last path segment, the mode, the drawer, the priority);
  the chips that do not fit the header's spare width go into one more menu, in that order, rather
  than every chip cut to a letter. On a phone the chips are one session menu. No endpoint reports the mode a session runs in, so the mode chip remembers
  what the user set in this tab and otherwise only says "Mode". Every call goes with the requesting
  user's own stored key, as the cards do.
- **letibot session switcher.** A sidebar panel lists the sessions of the user's letibot head,
  grouped by the machine each one runs on, with state, model, last activity and open cards. A row
  opens its chat; a stopped one wakes the session first and opens it on the model it woke on, and a
  wake that another machine holds or that is no longer stored is said on that row. Routes
  `GET /api/letibot/sessions` and `POST /api/letibot/sessions/:id/wake` answer in head-api's own row
  and refusal codes, and typed text stays a prompt.
- **The session drawer: subagents and board.** One entry point opens what a letibot session is
  running and its board: the header's session chip from `md`, the first item of the phone's session
  menu below it. The subagents tab lists the session's children as head-api lists them and opens one
  child's transcript read-only, paged towards the top with the `before` cursor, each tool row the
  stream's own version 2 fence drawn by the chat's tool row. The board tab gives every row a status
  checkbox: an operator's row ticks and a new one is added, a model's row is read-only with the rows
  it waits on, and a write is drawn at once and rolled back when head-api refuses it, said by its
  code (`not_yours`, `no_row`, `already_there`). From `md` the drawer is the side panel
  `Presentation` lays out beside the chat, so the transcript and the composer keep their column;
  under the side panel's own sheet threshold (868 px) it is a bottom sheet whose floor is the
  composer band's top edge, so it never covers it. Routes `GET /api/letibot/children`,
  `GET /api/letibot/children/:child/transcript` and `GET|POST|PATCH /api/letibot/todos` forward to
  head-api with the requesting user's own stored key, and the drawer addresses the chat by its own
  `endpoint` and `model` - not the effective endpoint, which is `custom` for a letibot chat.
- **The box's rooms.** A sidebar panel lists the rooms of the user's letibot head — the box's
  shared rooms, not the user's chats — with the unread the operator seat still has, and one room
  opens to its lines: an answer sits under the line it answers, "load older" widens the window,
  and the composer sends the line as the operator. Routes `GET /api/letibot/rooms`,
  `GET /api/letibot/rooms/:room/messages` and `POST /api/letibot/rooms/:room/messages` answer in
  head-api's own row and refusal codes, and `GET /api/letibot/rooms/events` is a private stream of
  the lines the room pushes. See [The box's rooms](#the-boxs-rooms).
- **MCP Apps.** A tool of an MCP server can carry an interactive view: its result points at a
  `ui://` resource the host renders in a frame the view cannot step out of, and every call the view
  makes goes through the host and asks the user first. Upstream ships the renderer with it turned
  off, so the work here is the settings that turn it on and a staging server that proves the whole
  path. See [MCP Apps](#mcp-apps).
- **Chat trash.** A deleted chat goes to the Trash for `TRASH_RETENTION_DAYS` (30), with Undo,
  Restore, Delete forever and Empty trash. See [Chat trash](#chat-trash).
- **Waiting on you.** One list of every open card, room blocker, board question, outside wait and
  provider notice on the head's box, oldest first, a top-level sidebar panel with a count on its
  icon and on the installed app. Each item is answered by its own buttons. Each signal kind is
  pushed now, kept for a morning digest or dropped, per user, with quiet hours; the digest is
  built from data, pushed and pinned on the list. See [Waiting on you](#waiting-on-you).

## Branding

The product shows as letichat ("Letichat" at the start of a sentence). Internal names stay
upstream's: package names, env vars, API paths, the Mongo database and the `librechat.yaml` file.

- `APP_TITLE` still renames everything a user sees (tab title, login page, sidebar mark, emails,
  the TOTP issuer, the passkey name); unset, it is `letichat`.
- The generic footer reads "letichat, based on LibreChat <version>"; `CUSTOM_FOOTER` replaces it.
  Settings, About keeps the "based on LibreChat (MIT)" line whatever the footer says.
- The PWA manifest name and the page `<title>` are build-time values in `client/vite.config.ts`
  and `client/index.html`.
- The icon sources are `client/brand/icon.svg` (the mark), `client/brand/icon-maskable.svg` (full
  bleed, for the maskable PWA icon and the iOS touch icon) and `client/brand/icon-mono.svg` (one
  colour, for the push badge). `scripts/brand-icons.sh` renders `client/public/assets/letichat-*`
  and `client/public/favicon.ico` from them in a container. The app refers only to the
  `letichat-*` names: browsers keep a favicon or logo under its old URL for days, so a new mark
  ships under new names. The same mark in `currentColor` is `components/Brand/LetichatMark.tsx`,
  the default agent avatar.

## draw.io diagrams

A diagram is draw.io XML: an `<mxfile>` with a `<diagram>` in it, or a bare `<mxGraphModel>`.
It reaches a chat in one of three ways, and all three draw in the same card:

- a ` ```drawio ` fenced block in a message (a model's reply, or a person's),
- a file attachment named `.drawio` (the XML), `.drawio.svg` or `.drawio.png` (an export carrying
  the XML in its `content` attribute or its `mxfile` PNG text chunk),
- an artifact block, `:::artifact{type="drawio"}` (or `type="application/vnd.drawio"`), shown in
  the artifacts panel with its XML on the code tab.

The card zooms and pans: pinch or ctrl-wheel to zoom, drag to pan, double-tap to fit, and the
buttons under it do the same. A plain wheel over the card scrolls the chat, not the diagram. The
drawing is the vendored viewer (`client/public/drawio/viewer.html` + `gestures.js`) in a
same-origin frame; the editor is draw.io's own `index.html` in embed mode (`embed=1&proto=json&
offline=1`), framed by the Edit dialog. Nothing is fetched from app.diagrams.net.

**Editing and where a diagram lives.** A fenced diagram lives in the message part that holds the
fence, and that is where a save writes: the card's Edit button opens the editor, Save replaces the
fence body in the message's text (or its text content part) through
`POST /api/messages/drawio/:conversationId/:messageId` `{xml, previous}` and saves the message, so
the diagram redraws where it stands. `previous` is the XML the editor opened with, which is how
the right fence is picked when a message holds several. The author of the message, or any
participant of a shared chat, may edit a diagram; the message keeps its author. Because the save
goes through `saveMessage`, the Collab events publish the new message to every participant of a
shared chat (and an artifactd share of the message is republished).

A `.drawio` **attachment** is a file: its bytes are the file, so its card is read-only (viewer and
download). Its edits have nowhere native to be written; an attachment's diagram is not edited in
place. The Edit dialog exports the diagram it holds as PNG, SVG (both with the XML embedded, so
draw.io reopens them) and `.drawio`, all drawn in the browser. Browsers report no MIME type for
the `.drawio` extension, so the client infers it as `application/xml`; an endpoint that narrows
`fileConfig.endpoints.<endpoint>.supportedMimeTypes` has to allow `application/xml` for it (the
defaults do).

A diagram whose XML is not valid draw.io says so and offers its source; one that is still
streaming shows its source without calling it broken.

**Telling a model to draw one.** Any agent or prompt that should draw diagrams needs the fence
language, not an API:

````text
Draw a diagram as a ```drawio fenced block containing draw.io XML: an <mxfile> with one
<diagram> holding an <mxGraphModel><root> of <mxCell> elements (id="0", id="1" parent="0", then
vertex="1" cells with <mxGeometry x y width height as="geometry"> and edge="1" cells with
source/target). One diagram per fence; do not wrap it in any other fence.
````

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
- A turn this chat refuses leaves one line every participant reads, live and after a reload:
  `metadata.collabSystem.kind: 'refused'` (`Kid’s message was not sent: this chat answers only
  when the bot is mentioned.`, `... another turn was still generating.`, `... tried to change a
  turn someone else started; nothing was changed.`, `... they are not part of this chat.`), saved
  under the sender when they are an author of the shared history and under the owner otherwise,
  with one warning an operator can find. A member list that cannot be read answers 503 rather
  than treating the chat as unshared.
- A selection change never stores `null`: a field with no value is unset in the document and
  absent from the settings answer, and the page clears every field the answer does not name, so
  a conversation that spread the answer stays one the client can send on. A send the pane or the
  server refuses says why in one line under the composer (`data-testid="turn-refusal"`, gone on
  the next edit); a turn whose start failed hands its words back to an empty box.
- Live events: `GET /api/convos/:id/events` (server-sent) carries turns starting and ending,
  typing, persona activity, every saved message (human, assistant and persona) and membership
  changes; the stream closes when the caller is removed. A message saved in a shared
  conversation is published with its author, so participants see it without reloading.
  Participants attach to each other's generations through the resumable stream routes, read-only.
  `POST /api/convos/:id/typing` reports typing. Events are in-process: one API instance.
- A message that mentions only people is a post to the room: `@Alex hi` goes to
  `POST /api/social/conversations/:id/messages` (or the persona route when a persona is
  addressed), is saved once under its author and reaches everyone live, with no model turn and
  no persona round; personas still remember it. The composer decides from `resolveMentions` in
  `librechat-data-provider`, shared with the server.
- Typed `@name` invites too. The route resolves every `@` against the people in the chat, the
  sender's accepted contacts (name or username, case-insensitively) and the personas; the owner
  naming a contact who is not a member brings them in, and a member naming one is not refused:
  the message posts and the composer shows that only the owner can invite.
- A shared chat that answers only when mentioned posts a photo or a file the same way. The
  composer uploads it first through the files API and names its `file_id` on the room post; the
  route attaches only the sender's own file records, saves the message with them (text may be
  empty), and publishes it live. Images show inline and the gallery picks them up; the message
  is the participants' claim on the file, as for any other upload. Nothing there runs a model
  turn. A message that names `@bot` or a persona still takes the turn, with its files.
- Every participant sees and downloads every file and image attached to a message of the chat,
  whichever participant's turn made it (generated images, uploads, persona images). `/images/*`
  and `/api/files/*` admit a non-owner through the message that attaches the file, and only while
  the viewer is a participant of that shared conversation; a message naming someone else's file
  path grants nothing.
- Fork, duplicate and public share links answer 409 for shared conversations. A member deleting
  the conversation leaves it; the owner deleting it removes everyone's rows and memberships.
- Conversations that were never shared have no `collabOwner` and take the unchanged owner-only
  paths. The added fields are optional, so existing documents need no migration.
- A shared model change is one event row in the chat (`metadata.collabSystem`, `kind: model`,
  `switch: { reason, from, to }`): `Kid switched the model: Mock Assistant → broke-402`, its time in
  sight, no actions on it, never a user bubble and never in the model's context. Only a change of
  the model a selection names counts (an agent by id, anything else by endpoint and model; a spec
  is a variant of it): the `agent_id` a saved turn writes back on a custom endpoint's conversation
  is bookkeeping, sent by no page and announced by no line. `reason` is `operator` for a person's
  switch; `Collab.recordModelSwitch` writes the same row with `fallback` (`Mock Assistant is out -
  now on Local Qwen`) or `out_of_balance` (`... is out of balance - now on ...`) for a change
  nobody in the chat made, stored under the participant it names.
- A turn a provider fails ends with a sentence a person can read, live and after a reload, on
  every member's page. The server classes the failure on the `upstream_model_error` payload
  (`reason`: `out_of_balance`, `invalid_key`, `busy`, `provider_down`, `unreachable`) and the
  client names the endpoint and says what to do; the provider's own words are the detail under it.

## Personas

A persona is a named identity a user owns: a model (endpoint and model, or a saved agent),
instructions, an avatar and a home chat. Talking to it in its home chat is how it builds
context. Added to a group conversation, it takes part on its own. Needs `ARANGO_URL`, like the
social graph. REST under `/api/social/personas`, logic in `api/server/services/Personas`,
UI in the Personas sidebar section.

- Direct address answers at once, with no speak decision and no delay: an @mention, the
  persona's name opening or closing the message ("Vega, ...", "Hallo Vega", "..., Vega?"), its
  Latin or Cyrillic form with Russian case endings ("Вега", "Вег", "Веге"), or a question in a
  conversation where it is the only persona, or a message whose `metadata.addressedPersonaId`
  names it (an answer to its card). Detection is `addressedPersona` in
  `librechat-data-provider`, shared by the server and the composer.
- The composer sends an addressed message to `POST /api/social/personas/conversations/:id/messages`
  instead of a model turn: the human message is saved, other participants get it as a live event,
  and only the persona answers. Messages with files take the normal turn.
- Otherwise, after every saved message each persona present makes a short tool-less call
  (`{speak, urgency, reason}`) on its own model or the conversation's decider model, and the most
  urgent one over the threshold gets the floor after a short random delay. Personas answer each
  other too.
- Replies stream: `persona_delta` events (`messageId`, character `index`, `delta`, the message
  skeleton with name and avatar) reach every participant on the conversation's live events, then
  `persona_stream_end` (`done`, `interrupted` or `dropped`) and the saved message, saved once.
- A human post stops a speaking persona. What it already said is kept, marked
  `metadata.interrupted`: everyone saw it and the next message hangs off it. A reply stopped
  before its first word is dropped. A human typing drops only a queued turn or a pending decision.
- Brakes: a budget of persona turns since the last human message, a per-persona cooldown, and
  the conversation owner can pause, which also silences direct address.
- A persona may name a fast model (`fast: {endpoint, model}`) for replies when addressed. Its home
  chat, which is always direct address, runs on it too.
- Personas speak Russian, English and German. The reply prompt and the home chat carry that rule,
  and each reply is told the language of the last human message.
- A reply runs through the agents SDK with the persona's instructions, the last messages of its
  home chat (and the home chat summary, if any) when nobody outside the home chat's audience is
  present, what its memory knows about the people present, and the group conversation. Replies are
  saved in the group conversation only, under the persona's name and avatar, paid by the
  conversation owner.
- Every message a persona sees, in a group chat or its home chat, is queued for its memory
  extractor, and its replies carry the memory tools (see [Persona memory](#persona-memory)).
  Deleting a persona deletes its memory; its home chat stays.

The scheduler runs in the API process. Settings, the turn count and cooldowns are stored in
the `persona_floors` collection; a restart drops only a queued turn, and the next message
starts a new round.

- `PERSONA_HOME_MESSAGES` (20), `PERSONA_HOME_CHARS` (12000) - home history in a reply
- `PERSONA_GROUP_MESSAGES` (40), `PERSONA_GROUP_CHARS` (16000) - group history in a reply
- `PERSONA_DECIDER_ENDPOINT`, `PERSONA_DECIDER_MODEL` - default cheap model for speak decisions

Per conversation: threshold (0.55), turn budget (6), cooldown (20 s), decider model, pause.

### Persona memory scope

`api/server/services/PersonaMemory`, on the social graph's ArangoDB. Facts and the raw messages
they come from are vertices; `knows`, `about`, `said_by` and `derived_from` are their edges.

- Who can read a conversation is its audience: its human members (`member_of`) and its owner.
  A conversation the graph does not know, the home chat included, is the persona owner's.
- Every fact and message is written with `owner` (the user whose message produced it), `scope`,
  and for facts `source` `{conversationId, messageId}`. `scope` is `private:<user ids>` for the
  audience it was said to, or `conv:<conversationId>` when no human is known. `family` is
  reserved for an explicit promotion and is never set automatically. The scope comes from the
  audience: no caller sets it and the model is never asked.
- Recall (the auto-recall before a persona turn, `memory_recall`, `memory_about`, the extractor's
  known facts) admits a fact only when every human in the current conversation is in its scope,
  or when a `conv:` scope is this conversation. Raw messages follow the same rule. The filter
  is in the AQL, with the audience bound.
- A fact without a scope (written before scopes), and one with `family` or an unknown kind, is
  its owner's alone: the fact's `owner`, else the source conversation's owner, else the
  persona's. With no owner, it goes to one human at most.
- From inside a conversation `memory_forget` and `supersedes` reach only what that conversation
  may recall. A repeat never widens a fact's scope, and its message is linked only when the
  scope already covers the audience it was repeated to.
- The extractor queue is per persona and conversation; each message keeps the audience of the
  moment it was seen.
- `node config/backfill-persona-memory-scope.js` scopes facts and messages written before
  scopes, from the membership of the source conversation when each was stored: a dry run by
  default (counts), `--apply` to write, `--persona <id>` for one persona. Run it in the api
  container after the image with this code is deployed.

## Question cards

A persona can post a question card: a prompt and 2-6 big buttons that people answer with one tap.
It is the base for quizzes, polls and games in family chats. Logic in
`api/server/services/Personas/cards.js`, UI in `client/src/components/Chat/Messages/Content/QuestionCard.tsx`.

- Persona replies carry the tool `question_card` next to the memory tools:
  `{prompt, choices: [{label, image?, icon?}], mode?: single|multi|poll, for?, reveal?, correct?}`.
  `for` is a person present (name or id), default everyone; `correct` is a 0-based index and
  `reveal` shows it after answering. Invalid arguments come back to the model as an error.
  At most two cards per reply.
- A card is stored as a content part of the persona's message,
  `{type: 'card', card: {id, version, prompt, choices, mode, for, reveal, correct, personaId,
personaName, createdAt}}`. The message `text` carries a numbered plain-text copy for clients and
  read-aloud; model contexts get the card as a text part.
- A tap calls `POST /api/social/personas/conversations/:id/cards/:cardId/answer` `{choices}`.
  It saves a message from the person who tapped (`→ Label`) with
  `metadata.cardAnswer = {cardId, cardMessageId, prompt, choices, labels, by, correct?}` and
  `metadata.addressedPersonaId`, and sends it to everyone live. One answer per person; `for`
  cards refuse everyone else (403), a second answer gets 409.
- A message whose `metadata.addressedPersonaId` names a persona is addressed to it: the floor's
  addressed check takes the same direct-answer path as an @mention, with no speak decision. It
  reads the answer as `Name: picked 2 (Robot battery) on "..."`.
- single and poll answer on tap; multi toggles picks and sends them with one button. Answered
  cards lock. Poll cards show the votes per choice with names; other cards list who answered.
  Quiz cards with `reveal` mark the right choice and a wrong pick after answering.

Plain assistants (agents that are not personas) do not get the tool yet: the card renderer and
the answer route only need a `card` part, but LibreChat's tool registry has no slot for a tool
that writes message parts.

## Persona voices

A persona can have a voice for Russian, English and German, and one voice for every language
that fills the gaps (PersonaDialog, stored as `voices: {ru, en, de, all}`). The language of the
text picks the voice: Cyrillic against Latin letters, then German against English by common
words and umlauts, ignoring code and links (`client/src/utils/speechLanguage.ts`). The message
read-aloud button uses the persona voice too.

Persona replies are read aloud as they arrive: in a group chat when the reply lands, in the home
chat while it streams. A finished reply goes to the TTS server whole, so the server's own text
normalization sees all of it; a streaming one starts at its first whole sentence and sends the
next sentences as they complete (`hooks/Audio/speechSentences.ts`, which skips abbreviations,
numbers and lowercase continuations). Pieces append to one media stream, so they play without
gaps. Replies play one after another.

The entry point is `speakPersonaText({messageId, text, done, voices, fallbackVoice})` in
`hooks/Audio/personaSpeaker.ts`: call it with the text so far and again as it grows, last with
`done`. `usePersonaAutoRead` calls it from the message cache; a stream of persona replies
from elsewhere calls it the same way, or upserts messages with `unfinished: true`.

One voice plays at a time across the app (`hooks/Audio/activeSpeech.ts`). Typing in the
composer or starting the microphone stops every voice and silences the rest of that reply.

Settings: Speech > "Read persona replies aloud" (on by default on touch devices, off elsewhere),
and a per-chat switch in the Personas panel. Both need the external TTS engine. In a chat
where a persona speaks, the app's own automatic playback stays off.

## Quick questions

The chat list ranks conversations by an importance score computed on the server and stored on the
conversation (`importanceScore`), built from the message counters kept on save (`userTurnCount`,
`totalCharCount`, `attachmentCount`), attachments, bookmarks (tags), a pin and a share, with a
weekly half-life decay so an old long conversation stops blocking new ones. The default ordering is
that score, shown as one list; Updated / Created / Title remain selectable from the sort menu. The
list API (`GET /api/convos?sortBy=importance`) returns the score and the counters so other views can
reuse them.

A conversation is not importance-scored until its third user turn. Until then the list places it in
the new-chat band: above every scored conversation, and inside the band ordered by last activity, so
the chat you are typing in stays where you left it instead of dropping to wherever its first answer
happened to score. The band is stored as a key of its own (`importanceRank`, the score once a chat
has three turns) rather than computed in the query, which keeps the ranked list on one indexed field
and on the same keyset cursor. When a chat's third turn ends the band it is ranked by its score from
then on, and that is when it moves.

Each page of the list holds 30 chats by default (Settings > Chat > Chats per page offers 20, 30, 50
or 100) and asks for the next page only when **Load more** is clicked. Scores and missing counters
are refreshed lazily when the list is requested, bounded per call; a row that already has a score but
no rank takes part in the band on that same request. `node
config/backfill-conversation-importance.js` fills the whole collection in one pass and drops the
index the list paged by before the band existed.

Settings > Chat > Archive quick questions is off by default. Set to a number of days, the server
files away conversations with at most one user message, no pin, bookmark, share or project, and no
activity for that long: they keep their last-activity date and appear under Archived chats. A
conversation with a second user message is never archived.

## Personal assistant

Server module `api/server/services/Assistant`, routes `api/server/routes/assistant.js`, client
`client/src/components/Assistant`. Off unless `ASSISTANT_ENDPOINT` and `ASSISTANT_MODEL` name a
custom endpoint and its model (an OpenAI-compatible server; tier 1 calls it directly with tools).

- **Pinned chat.** `GET /api/assistant/me` creates the person's assistant on first call: a persona
  marked `assistant` (with the social graph on) whose home chat is the Assistant chat, else a plain
  chat. It sits above every sidebar section, cannot be deleted (409), and comes back empty after
  "delete all". Typed messages there go to the router, not a model turn. A person names their own
  assistant; a kid's is named by a guardian. The assistant's chat is not mined for memory.
- **Family.** `assistant_family`: guardians and age band (set by an ADMIN), safety level with
  overrides, allowed hours and a daily budget (set by a guardian). A kid is an account with a child
  age band, or a role in `ASSISTANT_KID_ROLES` (default `USER`). Guardians read a kid's Assistant
  chat and search log read-only (`/family/:id/chat`, `/family/:id/searches`); the kid's chat says
  so. With the social graph on, guardianship is mirrored as `guardian_of` edges.
- **Safety levels.** Strict: pages only from an allow-list plus kid-safe sites, no image search,
  short answers, every search pushed to the guardians. Standard (default): each fetched page
  checked by the model before the assistant reads it, blocked pages logged with the reason.
  Relaxed: no check, logged. One table in `safety.js`; the server applies it on every tool call.
  `ASSISTANT_WEB_SAFESEARCH_ARG` names `web_search`'s safe-search argument (`safesearch` on
  letibot-web) and, when set, every search carries one: a kid or any `USER` account (even one marked adult)
  always `strict`, whatever the level or an override says; an adult by level, strict `strict`, standard `moderate`, relaxed `off`.
- **Router.** `POST /api/assistant/talk` takes `{text}` or a multipart `audio` take (through the
  configured STT), answers JSON or an event stream (`transcript`, `route`, `delta`, `action`,
  `card`, `audio`, `done`). Tier 0 is a ru/en/de grammar (timers, reminder list, snooze, done,
  time, date, unit conversion, status). Tier 1 is one model call with fixed tools: reminders,
  `memory_remember`/`memory_recall` on the assistant persona, `kb_search`, `web_search`,
  `web_fetch`, `home` (reads and switching off only; its `tool` is an enum of the device tools
  the home server lists, refreshed every 5 minutes, and home is left out while it lists none)
  and, for adults, `handoff_to_session`.
  Tier 2 queues the request in `assistant_handoffs` for the person's long-lived session. Kids get
  tiers 0 and 1, the kid tool set, allowed hours and the daily budget. A reminder for someone else
  is a card the person confirms. `assistant_routes` keeps timings and the decision, never words.
- **Reminders.** `assistant_reminders`, RFC 5545 subset (DAILY/WEEKLY/MONTHLY, INTERVAL, BYDAY,
  BYMONTHDAY, BYHOUR, BYMINUTE, COUNT, UNTIL), IANA zones: a one-shot local time is fixed in the
  creator's zone, a repeating one floats with its owner, a relative one is absolute. A DST gap
  moves to the next valid minute, a repeated hour takes the first. The scheduler runs only with
  `ASSISTANT_SCHEDULER=on`, holds a Mongo lease, claims an occurrence before it sends, and
  delivers a push (`kind: reminder`, TTL 15 min for timers, up to 24 h for reminders, Snooze and
  Done buttons with a signed token) and a message in the Assistant chat. A parent-set reminder
  lets the kid snooze twice, then tells the guardians; unanswered for 15 minutes, it pushes them.
  `registerMirror(name, fn)` is where another channel (the Android Clock app) plugs in.
- **Topics and the voice sheet.** A turn joins a topic of the pinned chat only by a rule the
  person sees: a tap on the sheet, a spoken "new topic" / "continue" (ru/en/de, tier 0, start of
  the utterance only), or the shown default (continue while the topic's last message is younger
  than N minutes; N is 10, 1-240, `PUT /api/assistant/me/settings`). A pause never ends a turn or
  a topic. Each message carries `metadata.assistant.context` `{id, label, mode, by, singleShot}`;
  only the same topic's turns reach the model. A timer or reminder request is single shot: no
  history, its own one-off context, and the topic before it stays current, unless the person
  continued explicitly. `GET /api/assistant/context` is what the sheet shows. `/voice` is the
  sheet itself (tap to talk and tap to send, or hold and release; silence or 120 s only stop
  listening), the page the Android app's side key, tile, widget and shortcuts open. With
  `locked` set (the phone's lock screen) only timers, snooze/done, time and creating a reminder
  run; anything else answers "unlock" and reads no memory or history.
- Env: `ASSISTANT_ENDPOINT`, `ASSISTANT_MODEL`, `ASSISTANT_SCHEDULER`, `ASSISTANT_KID_ROLES`,
  `ASSISTANT_WEB_SERVER` (`letibot-web`), `ASSISTANT_KB_SERVER` (`knowledge`),
  `ASSISTANT_HOME_SERVER` (`home`), `ASSISTANT_HOME_KIDS_SERVER` (`home-kids`),
  `ASSISTANT_HOME_SAFE_TOOLS`, `ASSISTANT_ACTION_SECRET` (else `JWT_SECRET`),
  `ASSISTANT_LOG_SALT`, `ASSISTANT_LLM_TIMEOUT_MS`, `ASSISTANT_TALK_MAX` (30) and
  `ASSISTANT_TALK_WINDOW` (1 minute): the per-person cap on `/talk` for everyone but kids, 0 for
  none.
- `node config/assistant-latency.js` measures the router through the talk endpoint.
  `config/assistant-router-set.json` is the labelled router set (en/de, kids and adults, each
  with its tier and tool); `routerSet.spec.js` runs it on the mock model, and
  `ROUTER_EVAL_URL=... node config/assistant-router-eval.js` scores a live model on it.

## Web push

A notification leaves the server for the browser's own push service, so it arrives with no
LibreChat tab open — on a phone that has the app added to the home screen, or on a desktop.

- **Cards.** A letibot card opened with no LibreChat request attached notifies the mapped account
  once, through the server's `card-opened` event: the title is the conversation's, the tag is
  `card:<req_id>` (`card:<decision_id>` for an older sender) so one card is one notification, and
  the click opens that conversation. The card message itself earns no shared-chat notification.
- **Mentions.** A message in a shared conversation that names someone (`@Sam`, `@Алекс` — the same
  `resolveMentions` the composer uses) is a mention for each person it names, a person's message
  and a persona's or assistant's reply alike. Tag `mention:<conversationId>`.
- **Shared chat messages.** Any other message in a shared conversation the person is a member of,
  from someone else (or from the AI), is a plain chat notification: tag is the conversation id, so
  a burst in one chat collapses to one notification that shows the newest.
- **Quiet while looking.** The open tab reports what it is looking at (`POST /api/push/presence`);
  a visible, focused tab on that conversation silences its notifications, on the server and again
  in the worker for the moment between sending and delivery. A blurred tab, another chat, or a
  closed tab does not.
- **Per kind.** Cards, mentions and shared-chat messages toggle separately (Settings >
  Notifications); the preferences are per account, the subscription is per device.
- **One device, one subscription.** A browser's subscription is stored in `push_subscriptions`
  (`user, endpoint, keys, ua, created, last_ok`); a 404 or 410 from the push service deletes the
  row, any other failure keeps it for the next notification. The endpoint and its keys are the
  device's credentials: never logged, never returned by a route, and kept out of RUM telemetry
  (`client/src/lib/rum/privacy.ts`).
- **iOS** needs the app installed to the home screen (16.4+); Settings says so when a Safari tab
  on iPhone or iPad asks for it.

Server-side env — with the keys unset the feature is off and hides itself (`webPush` is absent from
`/api/config`, every `/api/push/*` route answers 503, no settings row is shown):

```sh
npx web-push generate-vapid-keys --json   # into a 0600 file, never into a repo or a log
VAPID_PUBLIC_KEY=...                      # the `publicKey` it prints
VAPID_PRIVATE_KEY=...                     # the `privateKey` it prints
VAPID_SUBJECT=mailto:ops@example.com      # contact for the push services
WEB_PUSH_ALLOWED_ADDRESSES=mock:8000      # optional: host:port entries allowed a plain-http endpoint
```

`WEB_PUSH_ALLOWED_ADDRESSES` exists for a push service on a private network (the staging mock);
every push endpoint is otherwise https and goes through the same SSRF guard as the other outbound
calls.

The routes (`api/server/routes/push.js`, all `requireJwtAuth`): `POST /api/push/subscribe`,
`POST /api/push/unsubscribe`, `POST /api/push/test`, `GET|POST /api/push/prefs`,
`POST /api/push/presence`. Logic is `packages/api/src/push` (VAPID signing, `aes128gcm`
encryption, fan-out); the model, the transport and the presence map are
`api/server/services/Push`. The worker half is `client/sw/push.js`, emitted as `sw-push.js` and
pulled in beside `sw-heal.js` through workbox `importScripts`.

## Configuration

Server-side env for the Share button:

- `ARTIFACTD_URL` - base URL of the artifactd server
- `ARTIFACTD_TOKEN` - its publish token
- `ARTIFACTD_NOTIFY_TOKEN` - the bearer artifactd presents on `POST /api/artifacts/edited` and
  `POST /api/artifacts/edit-check`; unset, both answer 503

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

MCP Apps need a sandbox on an origin of their own; see [MCP Apps](#mcp-apps):

- `MCP_SANDBOX_FRAME_ANCESTORS` - the origins allowed to frame the sandbox document

Deleted chats wait in the trash; see [Chat trash](#chat-trash):

- `TRASH_RETENTION_DAYS` - days before a trashed chat is purged (default 30; 0 deletes at once)
- `TRASH_PURGE_INTERVAL_MS` - how often the purge runs (default one hour)

Nothing else needs configuring; the other patches use LibreChat's existing settings.
A letibot session is an ordinary custom endpoint: its name, base URL and per-account token
(`apiKey: user_provided`) are deployment settings and are not part of this repository. Its replies
are headed by the session: `sender` is the model (`artifacts@box1`), saved with the reply and shown
while it streams, whatever `modelLabel`, spec label or `modelDisplayLabel` the endpoint sets
(`resolveSender` in `packages/api/src/agents/sender.ts` and in `packages/chat/src/core/turns/`).

## Android app download

The Android app is a separate build. The server only hands it out: it never builds, signs or
hashes the APK.

```sh
ANDROID_APK_DIR=/app/android   # a directory mounted read-only into the api container
```

The directory holds exactly two files, and only these two names are served:

- `letichat.apk` at `/download/android/letichat.apk`, as `application/vnd.android.package-archive`
  with `Content-Disposition: attachment`;
- `version.json` at `/download/android/version.json`, which the app polls for its own update:

```json
{"versionCode": 3, "versionName": "0.3.0", "sha256": "<hex of letichat.apk>", "apk": "letichat.apk", "minSdk": 29}
```

`/download/android` is a small page with the version, the SHA-256 and the link. None of the three
needs a login, since a new device and the app's update check have none. Both files are sent with
`Cache-Control: no-cache`, so a replaced APK is seen on the next request. `/api/config` carries
`androidApp: true` for a signed-in user when the directory holds an APK, and Settings > About then
shows "Get the Android app". To publish a release, copy the APK first and `version.json` second,
so the update check never names a file that is not there yet.

The route is `api/server/routes/androidDownload.js`. Staging mounts a fixture APK (`e2e/staging/up.sh`),
`e2e/specs/staging/57-android-download.spec.ts` downloads it and checks its hash, and
`90-reflow.spec.ts` has an `about-android-app` row.

## Sign in with your phone

The OAuth device authorization grant (RFC 8628 shape) under `/api/auth/device`: `POST /code` and
`POST /token` for the device, with no login; `POST /lookup`, `/approve`, `/deny` and, for an
admin, `/accounts` for the signed-in approver. A non-admin approves only for their own account.
An admin may choose themselves, any non-admin, or a device account: provider `device`, no
password, role `USER` (or `DEVICE_ACCOUNT_ROLE`) unless the admin picks another non-admin role,
listed by `GET /api/admin/users` with `accountKind: "device"`.

User codes are 8 letters from `BCDFGHJKLMNPQRSTVWXZ`, shown `XXXX-XXXX`, valid 10 minutes, used
once. A poll inside the interval answers `slow_down`; wrong codes on `/activate` are limited to 10
per user and 30 per address in 15 minutes. Every step is logged and audited
(`device_login.approved`, `.denied`, `.completed`, `user.device_account_created`). Pending codes
live in the api process, so a restart drops them and the device asks for a new one.

Server: `api/server/routes/deviceLogin.js`, `api/server/services/DeviceLogin/grants.js`. Pages:
`client/src/components/Auth/DeviceLogin/`. Specs: `68-device-login.spec.ts`,
`94-reflow-device-login.spec.ts`.

## Waiting letibot cards

`letibot-mcp head-api` posts here when an exposed session raises a permission or question card and
no LibreChat completion request is attached (`--notify-url`, `--notify-token-file` on its side).
The route is `POST /api/letibot/notify` (`api/server/routes/letibot.js`):

- Auth is the shared secret, never a session: `Authorization: Bearer $LETIBOT_NOTIFY_TOKEN`.
  Unset token answers 503; a wrong one 401.
- `LETIBOT_NOTIFY_USERS=label:userId,label:userId` maps the head-api token label to the LibreChat
  account. An unmapped label answers 404.
- The account's conversation is the most recent one whose endpoint is `LETIBOT_NOTIFY_ENDPOINT`
  (default `letibot`) and whose model is the session's model id, session id, a previous model id
  the sender named, or the short `…last8@box` id the picker listed before auto-title; the session
  id is then stored on the row as `letibotSessionId`. With none it creates one titled with the
  session's name.
- A card is never a chat message, whichever seat raised it: the route only makes sure the
  conversation exists and emits `card-opened`. A card that arrives inside a completion keeps its
  one line in that message; one raised with no completion attached lives in the dock alone. So the
  conversation is not stamped unread and nothing is saved: the dock, the sidebar badge, the
  island, the tab title and web push follow the event, and the browser refetches
  `GET /api/letibot/cards`. A repeated push of one card (same `req_id`) is one announcement, kept
  in process; after a restart a repeat goes through, and every listener refetches rather than
  counts.
- A `resolved` notice emits `card-resolved` and edits nothing — an older message the route saved
  before this change is left as it is. The card leaves the dock on the event.
- Both notices emit on the server event bus (`packages/api/src/letibot/events.ts`): `card-opened`
  carries `{userId, conversationId, title, reqId}` (`reqId` is the `req_id`, or the `decision_id`
  an older sender named) and `card-resolved` carries
  `{userId, conversationId, reqId}`, as `letibotEvents` (from `@librechat/api`) under the names
  `LETIBOT_CARD_OPENED` / `LETIBOT_CARD_RESOLVED` (`'card-opened'` / `'card-resolved'`). Push
  notifications subscribe to `card-opened` there.

### Cleaning up the messages the old route wrote

Before the route stopped writing messages, every pushed card — a board question of another seat
included — landed as an assistant message in the conversation and stamped it as having a new
reply. `config/letibot-cleanup-notify-messages.js` removes them, in the api container:

```sh
node config/letibot-cleanup-notify-messages.js             # dry run: prints the count per conversation
node config/letibot-cleanup-notify-messages.js --apply     # deletes them and fixes the pointer
```

- It selects what the old route saved, by that signature alone: `isCreatedByUser: false`,
  `sender: 'Assistant'`, `endpoint` equal to `--endpoint=<name>` (default `letibot`), and
  `metadata.letibotDecisionId` present — the marker only the notify route wrote. A card a
  completion saved carries no decision id and is never matched.
- For each conversation whose `lastResponseMessageId` names a deleted row, the pointer moves to
  the newest reply still there (with its `lastResponseAt`); with no reply left, both are unset and
  the conversation is marked seen. A pointer naming another message is left alone.
- Dry run is the default: without `--apply` it prints one line per conversation and deletes
  nothing.

```sh
LETIBOT_NOTIFY_TOKEN=$(openssl rand -hex 32)   # the same value in head-api's notify token file
LETIBOT_NOTIFY_USERS=alice:<user-id>,phone:<user-id>
LETIBOT_NOTIFY_ENDPOINT=letibot
```

## The card dock

A letibot session's open cards live in head-api and are answered only through it: a chat message
is always a prompt, even while cards wait. The fork proxies the head-api card routes with the
requesting user's own stored key for the endpoint (never a server key; a user with no key gets
`400 {"error":"no_user_key"}`). Server logic is `packages/api/src/letibot/cards.ts`; the routes
are wired in `api/server/routes/letibot.js` and all need the usual JWT:

- `GET /api/letibot/cards?endpoint=&model=` forwards `GET {baseURL}/cards?model=` and answers
  `{"cards":[{req_id, kind, title, body, choices:[{index,label}], free_reply, created_ms}]}`, oldest
  first. A card whose answer is a value carries `masked` as head-api sent it; see
  [A card that asks for a value](#a-card-that-asks-for-a-value).
- A card says whose it is: `owner: "session"` for one this session raised, `owner: "board"` with
  `seat` (the asking seat's handle) and `board_row` (its row's title) for a board question relayed
  onto the session. Both kinds are answered the same way, by `req_id`; a board card is never
  written into a completion's text.
- `POST /api/letibot/cards/answer` takes `{endpoint, model, req_id}` and either `choice` (head-api's
  own index, 1-based) or `text`, never both. It forwards to `{baseURL}/cards/answer` and answers
  `200 {"answered":true}`, or passes head-api's `409 {"error":"stale"}` through unchanged.
- `GET /api/letibot/cards/open` answers `{total, conversations:[{conversationId, title, model,
count, req_ids}]}` for the user's letibot conversations. It is asked per distinct session model
  on every call instead of keeping a server-side map: head-api stays the one source of truth, so a
  count is right after a restart, after an answer in a TUI head, and after a missed webhook; the
  fan-out is bounded by the number of the user's sessions.
- `GET /api/letibot/events` is a server-sent stream of that user's `card-opened` / `card-resolved`
  events. The browser refetches the dock, the badge, the tab title and the island on every event;
  window focus and a 30 s interval cover a missed push.

Client: `client/src/components/Letibot/CardDock.tsx` is pinned above the composer by
`ComposerFrame`'s `dock` slot (primary composer only). It shows one card at a time with `1 of 3`,
skips with the on-screen arrows, Left/Right keys (when the dock has focus) or a horizontal swipe,
and answers the card on screen with a click, a digit or the card's own reply box. Bullets under the
card are labelled by position (`1. postgres`) while the `choice` sent is the card's own `index`.
Hiding writes `letibot-cards-hidden:<conversationId>` to localStorage; the pill beside the composer
re-opens it. Answered and stale cards leave at once and the list refetches. A board card's title is
`Board question from <seat>`, computed by the dock (head-api's own title text is never shown), and a
quiet `On the board · <row>` line above it names the board row, truncated with the full text in its
tooltip and omitted when the row is empty; a raw seat id head-api still sends reads as
`a seat on <box>` and is never shown. A board title wraps to two lines instead of truncating.

`client/src/components/Letibot/CardBadge.tsx` (sidebar row) and `CardIsland.tsx` (a pill at the top
of the window, carrying `N cards in <title>`, which navigates to that chat with its dock shown and
stays dismissed until a new `req_id` arrives there) read the same summary query; `Layer.tsx` runs
the event stream and mounts the island. Below `md` (the drawer breakpoint, where the header row
has no room to spare) the island is a full-width one-line bar 0.25rem under the `3.25rem` header,
with an ellipsis on the title; `md:` and up keep the centred floating pill. The tab title's `(N)`
prefix adds the open-card total to the unseen-chat count in `Root.tsx`'s reply badge.

## A card that asks for a value

head-api raises three kinds of card whose answer is a value rather than a choice: `sudo` (the
password for a command), `secret` (a token, a key) and `text` (any other value, "name the branch").
`GET /api/letibot/cards` lists them with their `kind` and, for one that hides what is typed,
`masked: true`; `masked: false` says the value is not sensitive and the field is plain.

- `POST /api/letibot/cards/secret` takes `{endpoint, model, req_id}` and either `value` or
  `refuse: true`, never both, and forwards it to `{baseURL}/cards/secret` with the requesting user's
  own stored key — never a server key. It answers `200 {"accepted":true}` or `200 {"refused":true}`;
  a request that stopped waiting is `404 {"error":"stale"}`, a card that takes no value is
  `400 {"error":"this card does not take a value"}`. A value is at most 4096 characters and is
  never trimmed: leading and trailing spaces are part of a password.
- **What is never stored.** The value is read from the field, sent once and dropped: no Mongo write,
  no message, no settlement of the message that held the card, no log line, no query cache entry, no
  atom. The client keeps it in one component's state and clears that state when the card changes,
  when the send fails and when the field unmounts, so nothing is left resting in the detached field
  either. The dock's own request is the only one that carries it, and there is no look at the card
  list on this path — one request travels with the value, and no other can.
- **A failure repeats nothing.** What a person reads is our own wording — `stale`, `this card does
  not take a value`, `letibot head-api could not take the value`, `letibot head-api is unreachable` —
  because an error about a value is free to quote it. A 404 reads `This request is no longer waiting`;
  every other refusal shows under the card.
- **The answer route refuses a value card** with `400 {"error":"use_secret_route"}` before it
  forwards anything, because `POST /api/letibot/cards/answer` writes its text into the message that
  held the card.
- The client sends the value with a plain `request.post` and not a mutation: a mutation keeps the
  variables it was called with, in the React Query cache, for as long as the cache lives. The field
  is `autocomplete="new-password"` rather than `off` — a password manager honours the first by not
  offering a saved password, while `off` is widely ignored — with spellcheck, autocapitalisation and
  autocorrect all off.
- A value card shows no choice buttons and no free-reply box: its own field is the only answer.
  Enter sends it, Cancel refuses it. The keystroke stops at the field, so the composer keeps its
  draft and a value never becomes a prompt.

## letibot pairing (device code)

A custom endpoint that sets `letibotPairing: true` links each LibreChat account to a letibot
`head-api` instead of asking for a pasted key. `api/server/routes/letibot.js` owns the browser side
(`POST /api/letibot/pair/start|poll|cancel`, all `requireJwtAuth`); the browser never sees the
device secret or the token.

```yaml
endpoints:
  custom:
    - name: 'letibot'
      apiKey: 'user_provided' # the paired token becomes this user's key
      baseURL: 'http://letibot-head:8792/v1'
      letibotPairing: true # pair routes live at ${baseURL}/pair/*
      models:
        default: ['letibot']
        fetch: true
```

- `pair/start` refuses an endpoint that is not a configured custom endpoint, does not set
  `letibotPairing: true`, or has no resolved http `baseURL` (400 with the reason). Otherwise the
  server asks head-api for a code, keeps `device_secret` in an in-memory map under a random
  `pairId` bound to the user, and answers `{pairId, code, expires_in, expires_at, interval}`.
  `account_hint` is the user's username, name or email cut to `[A-Za-z0-9._@-]`.
- `pair/poll` forwards pending / expired / denied to the browser. On `approved` it stores the
  token as that user's key for the endpoint (`JSON {apiKey, baseURL}`, no expiry - the `expiresAt`
  field is unset so the Key TTL index cannot delete a paired token, in the configured credentials
  write format) and answers `{state:'approved', label}`; the pairing is dropped, so a second poll
  is 404. A pairing past its own expiry reads `expired` without asking head-api.
- `pair/cancel` asks head-api to cancel and drops the pairing.
- head-api's 400 and 429 keep their status; anything else reads 502 with head-api's message.
- The pairings live in the API process, so a restart forgets them: the browser starts again.
- In the API-key dialog (`client/src/components/Input/SetKeyDialog`), `letibotPairing` adds a
  **Link letibot** button beside the manual key field. It shows the code and the instruction line
  `type /login chat <code> in a letibot head`, polls at the interval the server returns, offers
  Cancel, and on approval invalidates the user key, model list and token config queries and shows
  the linked label.

## Persona memory

Server module `api/server/services/PersonaMemory`, off unless `ARANGO_URL` is set (same
`ARANGO_*` settings as the social graph).

A fact or a message is recalled only inside its scope: [Persona memory scope](#persona-memory-scope).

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

## Attachment handles for tools

An image the user attaches is sent to the model as pixels, with no name and no URL, so a tool such
as an image editor had nothing to address. The turn's `fileContext` now names every attached image
(`BaseClient.addFileContextToMessage` -> `formatImageAttachmentRefs`):

```
Attached image(s). A tool that takes an image URL accepts a ref below:
- "cat.png": attachment:65f1c0d2e3a4b5c6d7e8f9a0
```

The handle is `attachment:<file_id>`. A photo attached on an earlier turn carries its own handle in
that turn's message context, which is re-sent when the history is, so "edit that photo" works a turn
later as well.

Before an MCP tool call leaves the server (`api/server/services/MCP.js`, `resolveAttachmentRefArguments`
-> `resolveAttachmentRefsInToolArguments` in `packages/api/src/files/attachmentRefs.ts`) any string
argument named `url`, `data_url`, `image` or `image_url` (underscores and dashes ignored, top level or
nested) whose value is a handle is replaced by `data:<mime>;base64,<bytes>` read from the requesting
user's own file storage. The lookup is owner-scoped (`db.getFiles({ file_id, user })`) and the record
is checked again for ownership, so another user's file is refused as not available. Non-image files,
records over 10 MB, and storage misses are refused with a message the model can read; the MCP server
is not called. The tool call's stored `args` keep the handle, so what the model asked for and what
the server sent stay distinguishable.

Nothing is configured for this. A tool that returns an image keeps its text output in the message,
so an id it hands back (an `image_id` from an upload or an edit) is still in the context of later
turns.

## Tool labels

`getToolDisplayLabel(rawName, localize, knownServerNames?, titles?)` in
`packages/chat/src/core/parts/toolLabels.ts` is the one place a tool id becomes words. In order:

1. the tool's own title, from the MCP server's `tools/list` (`title`, else `annotations.title`),
   carried through `LCFunctionTool.title`, `/api/mcp/tools` and the client's `ToolLabelTitlesProvider`
   (`client/src/Providers/ToolLabelTitlesContext.tsx`, mounted in `AuthLayout` and `ShareRoute`);
2. the server's title, `mcpServers.<name>.title` in `librechat.yaml` — it already existed in
   `BaseOptionsSchema.title` and already reached the client through `useMCPServersQuery`;
3. the built-in name of a known tool (`KNOWN_TOOL_LABELS`: `brave_web_search` is Web Search,
   `image_generate` is Create image, `cad_edit` is Edit CAD model, `web_fetch` is Read web page),
   else the localized name of the LibreChat tool it maps to;
4. the id in Title Case (`render_scad` is Render SCAD).

The same resolver names the server where the UI says which server a call went through
(`getServerDisplayName`). Providers receive no extra field: `toProviderToolDefinition` strips
`title`.

## A provider that is out

A chat turn that ends with `out_of_balance` or `invalid_key` (the class the error copy is written
from) marks its endpoint in the api process; a rate limit, a 5xx or a refused connection leaves it
selectable. `GET /api/endpoints` carries the mark as `availability: {unavailable, reason, since}`,
the client polls that route once a minute while anything is marked, and the picker shows the
endpoint greyed with its reason and refuses it for new chats, search results included. A chat
already on the endpoint keeps working; its next answered turn lifts the mark.

The mark is in-process: a restart forgets it, and the next failed turn re-learns it. The probe that
lifts it is one token (`POST <baseURL>/chat/completions`, `max_tokens: 1`) on the model that failed;
the model list is never consulted, because it answers 200 to a key that is out of balance. A probe
runs every `LETIBOT_REPROBE_INTERVAL_MS` (env, default 600000), and before an administrator's
`/api/models` response; one probe per endpoint is in flight at a time. An endpoint whose key is
`user_provided`, or that lists no model, is never probed.

Under the error, one button, `Switch to <fallback>`, calls `POST /api/convos/:id/fallback-switch`:
it moves the owner's document and every seat of a shared chat onto the deployment's fallback model,
records one model-switch row with reason `fallback` (`<model> is out - now on <fallback>`), and
publishes `conversation_settings` with `changed: ['model']`. Nothing is resent: the next message
typed is what the fallback answers. The fallback is a `librechat.yaml` key:

```yaml
letibot:
  fallbackModelSpec: 'Workstation::gpt-4o'
```

`<endpoint>::<model>` (a custom endpoint and one of its models), or a model spec's name. Unset, the
error says what happened and offers no button.

## Diff cards

head-api puts a file change on the tool call that made it and sums up the turn at its end (the
letibot side's `docs/remote-control.md`, "The files a turn changed"). Both are JSON fences that
carry the same readable fallback between `letibot:fallback` markers as every other block.

- **The tool fence's `edits`.** One entry per file the call changed: `path`, `created`, `added`,
  `removed`, `truncated`, `hunks`. A hunk is `old_start`, `old_lines`, `new_start`, `new_lines` and
  `lines`, each line `op` (`context`, `add` or `del`), the 1-based `old` and `new` file line it sits
  at (`null` on the side that has none), and `text`. A created file reads `-0,0 +1,N`, the way
  `diff -u /dev/null f` prints it. `note` is present when the call did not apply and the two sides
  are only what it proposed (a refused edit).
- **Fence versions.** A `letibot-tool` fence is `version` 1 or 2; 2 adds the call's arguments and
  the sizes of what was cut of them and of the output (`args`, `args_bytes`, `args_truncated`,
  `output_bytes`, `output_truncated`, `spill`). The edits read the same in both and the payload
  panel reads the rest ("Tool payloads" below); a key it does not know is ignored, another version
  is no contract, and the fence stays text.
- **The card** (`client/src/components/Letibot/DiffCard.tsx`) sits under the tool row, one per
  file. Its header is the path, its name kept whole and its folders cut to an ellipsis, a
  `new file` badge for a created file, and `+N -M` in the two status colours, read by a screen
  reader as "N added, M removed"; it folds the body. A `truncated` diff says so above its lines,
  and a refused one says `Not applied:` with the head's note, its counts named as a proposal.
  Under that each hunk sits under its `@@` header with both line-number gutters, the marker and
  the text: `context`, `add` and `del` lines take the neutral, success and error tints.
- **Twelve lines, then "Show all".** The first twelve diff lines show at once, the cut falling at a
  line with every hunk's header kept; the rest waits behind `Show all N lines`. A summary row that
  jumps to a card opens all of it.
- **It scrolls in its own box.** Lines keep their columns: the table is as wide as its longest
  line and the box under the header scrolls sideways, so the page never does. The box is a named
  region a keyboard can scroll, and the copy button puts the whole change on the clipboard as
  `git diff` prints it (`--- a/path`, `+++ b/path`, every hunk), folded or not.
- **The summary** (`FilesCard.tsx`) is the turn's `letibot-files` fence: one row per file in
  first-change order with the counts the cards showed and the `new file` badge. A file whose diff
  is in the same message is a button that opens that card and moves focus to its header; a file
  the head listed without hunks is a plain row.
- **A fence without `edits` is unchanged**: the tool row keeps its raw output and no card is drawn.
  A message is not assumed to end with a files fence (a follow-on completion streams only from
  the moment it attaches).
- **Phones.** Below the drawer breakpoint the header, the copy button, "Show all" and every
  summary row are at least 40x40px.
- **Staging.** `e2e/specs/staging/30-diff-cards.spec.ts` replays head-api's own
  `completion-edit-diff.sse` and `completion-write-new-file.sse` through the mock (a prompt with
  `e2e-diff-edit` or `e2e-diff-write` gets the golden event for event; the mock's own tests pin
  that) and reads what to expect off the golden. A third chat seeds a diff too long to show at
  once, a 400-character line, a cut by the head and a refused change. Every surface then goes
  through the reflow gate at the eight viewports in both themes, and `90-reflow.spec.ts` has a
  `diff-card` row of its own.

## Tool payloads

A `letibot-tool` fence's version 2 previews the call: `args` (the object the model sent while the
whole text fits, the bounded raw text as a string when it was cut, `{}` when there were none),
`args_bytes`, `args_truncated`, `output_bytes`, `output_truncated` (true when the fence cut the
output or the row is a seam) and `spill` only when the output spilled.

- **The panel** (`client/src/components/Letibot/ToolPayload.tsx`) is the tool row's expanded body:
  `Arguments` as pretty JSON, folded after eight lines behind `Show all N lines`, and `Output` in a
  named region that scrolls in its own box, each with its size in words (`812 B`, `12 KB`,
  `1.2 MB`, the token chip's rounding). The output copies as plain text. An edit's files are its
  diff cards under the row, so an edit row shows no output section.
- **Load full** (`client/src/data-provider/Letibot/tool.ts`) sits under whichever half was cut and
  reads `GET /api/letibot/tool?endpoint=&model=&call_id=`. The api route
  (`api/server/routes/letibot.js`) forwards with the requesting user's own stored key, so the
  head's key never reaches the browser: `fetchLetibotToolCall` in `packages/api/src/letibot/tool.ts`
  reads head-api's `GET /v1/sessions/<model>/tool/<call_id>` and answers `{version, id, name,
  target, outcome, args, args_bytes, args_truncated, output, output_bytes, full, spill?}`. Errors
  are `{error: {code, message}}`: `no_call` 404, `no_session` 404, `no_daemon` 502, `not_owner` 403.
  The whole answer replaces both halves; `full: false` (a spilled file that is gone) keeps what the
  row had and says so. One refusal line sits under the control that asked, and the preview stays.
- **Staging.** `e2e/specs/staging/33-tool-payloads.spec.ts` seeds four calls: a spilled one whose
  `Load full` answers head-api's `tool-missing-spill-200.json`, one with arguments past the fold and
  a seeded whole call, one the session does not hold (`tool-404-no-call.json`), and an edit row. The
  mock's `test_tool_payload.py` pins the route's shapes, and `90-reflow.spec.ts` has a
  `tool-payload` row of its own.

## Media a tool made

head-api names what a call made that a person can look at in a `letibot-media` fence right after the
call's own tool fence (the letibot side's `docs/remote-control.md`, "The media fence"): `version`,
`call_id`, and `items`, each with `id`, `kind` (`image`, `model`, `video` or `file`), `mime`, `name`,
and `bytes`, `width` and `height` where it has them. The fence carries no byte and no path; the
bytes are owner-only at `GET /v1/sessions/{model}/media/{id}`.

- **The fence** is read in `packages/data-provider/src/letibot.ts` beside the others: a `media`
  segment with its items, `bytes`, `width` and `height` `null` where the head left them out (absent
  is not 0), an item without an `id` or a known `kind` dropped, and a fence of another version, or
  with no whole item, left as text with its fallback line. A fence still streaming is hidden until it
  ends. `formatLetibotBytes` writes a size as the fallback line does (`332 B`, `17 KiB`).
- **The route** (`GET /api/letibot/media/:id?endpoint=&model=`, `api/server/routes/letibot.js` and
  `packages/api/src/letibot/media.ts`) resolves the user's own stored key as every session route
  does, asks head-api for the item and streams the answer through under the item's own
  `Content-Type`, with `Cache-Control: no-store` and `nosniff`; a browser that leaves mid-stream ends
  head-api's read. The id must be `m-` and hex, so nothing else is ever put on the wire. A refusal
  stays head-api's own: its status, its code (`no_media`, `outside_workspace`, `too_large`, ...) and
  its sentence, as `{ error: { code, message } }`. The key is in none of what the browser reads: it
  is only ever on the server's own request to head-api.
- **The card** (`client/src/components/Letibot/Media/`) sits under the tool row of its call (a media
  fence with no tool row of its own before it stands alone). A picture is a thumbnail whose box is
  the picture's shape before any byte arrives - the width and height the fence named are the
  `<img>`'s attributes - so the row never moves when it lands; a picture with no shape keeps a
  square, and one that will not decode becomes one quiet line. A click opens the gallery over the
  row's pictures. A model (`model/stl`, or a `.stl` by name) goes to the existing 3D viewer card with
  the item's bytes; a model that viewer cannot draw is a file row. A video is the browser's own
  `<video controls>` in a fixed 16:9 box. A file is a named row with its size in words; its bytes are
  fetched when the download is asked for and saved under the fence's own name.
- **Nothing is fetched until the row scrolls into view**, and what was read once stays read for the
  conversation. A refusal (403, 404, 413, an unreachable head) is one quiet line in the item's place
  - the name, `not shown`, and the reason in this fork's words, with the head's sentence in the
  tooltip - never a broken image.
- **Phones.** The thumbnail, the download button and the viewer card's controls are at least
  40x40px below the drawer breakpoint.
- **Staging.** `e2e/specs/staging/35-tool-media.spec.ts` replays head-api's own
  `completion-tool-media-image.sse` and `completion-tool-media-file.sse` through the mock (a prompt
  with `e2e-media-image` or `e2e-media-files` gets the golden event for event, the mock deriving each
  `m-<media_id>` as head-api does: the session, the call and the slot) and reads what to expect off
  the golden. Two more chats are the mock's own fences: three pictures behind a long text, which
  proves nothing is fetched until the row is on screen and that the boxes keep their shape, and a
  PDF beside three refusals. Every surface goes through the reflow gate at the eight viewports in
  both themes, and `90-reflow.spec.ts` has five `media-*` rows of its own.

## The box's rooms

A room is a conversation the box's seats have with each other, held by the coordinator at
`/run/letibot/room.sock`, and the operator seat is the one the chat posts as. Four doors, and the
panel uses no more of the room than these:

- `GET /v1/rooms` lists the rooms the seat can see as `{room, members, last_seq, unread}`. `dm` is
  not in the list; it is opened by name, and the panel opens whatever the list names.
- `GET /v1/rooms/{room}/messages?since=&last=&thread=` answers `{messages, last_seq}`, each message
  `{seq, ts, author, kind, to, thread, text}`. `last` is the window (50 lines to start, the room
  keeping it at 200), `since` is the tail a client follows from, and `thread` is one root's replies.
- `POST /v1/rooms/{room}/messages` with `{text, to?, thread?, kind?}` answers `201 {"seq":n}`, and
  the line is authored `operator` — the room has no other name for a person behind that key.
- `GET /v1/rooms/events` is an SSE stream of `event: message` whose `data` is one row of the read
  shape, with the `room` it was said in on a newer head, and `event: mark` when a pin or a
  reaction moved.

A pushed row that names its room is filed into the windows of that room already read, in seq order
and without a second copy, and only the room list is read again for its counts. A row with no room
is an older head's: the open room rereads, as it always did, so a line from another room never
lands in a list it is not part of. The stream
is attached only while the panel is open, since seeing a line is something the seat does for every
head it has. Neither a read nor an event moves the room's own `unread`, the operator principal's
cursor.

**Read marks are kept by the head.** The badges count `unread_since_read`, lines from others after
the reader's mark. head-api keeps the marks per key (`GET/POST /v1/rooms/read`, relayed as
`/api/letibot/rooms/read`), so the phone and the desktop of one account count from the same place.
A view acks what is on screen: the room's newest line, or a dm conversation's newest line under
`dm:<peer>`. A mark never moves back. A room seen for the first time is marked at its newest line,
and marks a browser kept before the head kept them are sent once. An older head without the route
answers 404 and the browser's own marks stand in.

**What the room refuses, in its own words.** The api passes a room's refusal through with its code
and its sentence: `chat_too_long` at 400 (a line is at most 4000 UTF-8 bytes, which the composer
counts before sending too, quoting the same sentence), `invalid_kind`, `not_owner` at 403,
`unknown_chat_room` at 404, a room that is not the seat's at 409, and no coordinator at 503 naming
the socket — never an empty list a chat could mistake for a quiet box. Anything else from head-api is
the head failing and reads as a 502. `kind` goes as it is: the room knows its own kinds and says so
about one it does not. A `to` is a direct message and never enters the room's log, though the line
still takes its `seq`, and the room takes ten lines per thirty seconds from a seat.

**The panel.** `client/src/components/Letibot/Rooms/` holds it: the list with unread and member
counts, one room's lines with the newest at the bottom, an answer indented under its root and a
count that opens the thread, and the composer (Enter sends, Shift+Enter is a newline, the byte count
appears as the cap nears). A line is text, never HTML: an `http` or `https` address in it becomes a
link with `rel="noopener noreferrer nofollow"` and enough padding to be a tap target, and a line
that contains a tag shows the tag. The area appears in the sidebar only for the owner of the head's
key — a `not_owner` means the key is someone else's and there is nothing to show — but a room that
will not answer keeps the area and says why, because a coordinator down is a thing the owner needs
to hear about.

**The seat list folds.** AGENTS lists the seats a person works with. A row the coordinator calls its
own machinery (`infra: true`, spelled by no kind this client knows) joins the infrastructure fold with
the coordinators and digests derived from an id; a seat it marks `gone` — nothing heard of it for a
day — is not listed at all; and a session whose `parent` is another row here rides under that row with
a count instead of taking a line of its own. A package whose parent is not listed keeps its own line:
a fold must never swallow a seat the head answered with. "Show hidden seats" asks the head for the
roster instead of the working list (`GET /v1/rooms/who?all=1`) and is kept in the browser, per
endpoint; the machinery then lists as a seat like any other and its own fold is gone, so one control
opens one thing. A head that sends none of these verdicts gets the list it sent, with no control that
does nothing. `129-rooms-agents-fold.spec.ts` drives the fold, and `49-rooms-people-resend.spec.ts`
the list a keyless head sends.

**Phones and staging.** Below the drawer breakpoint the row, the back button, the thread count, the
older button and the send button are at least 40x40px. `e2e/specs/staging/36-rooms.spec.ts` drives
the panel against the mock's rooms, and `90-reflow.spec.ts` has five rows of its own: the list, a
room with a long id holding a long line, a URL and a reply, the over-cap refusal, and no coordinator
at all.

## MCP Apps

An MCP App is a tool result with a view of its own. The server declares `_meta.ui.resourceUri` on
the tool, the host reads that `ui://` resource — which must answer `resources/read` under
`text/html;profile=mcp-app`, against a server that declared the `resources` capability — and renders
it in a frame. The view talks back over `postMessage` JSON-RPC (`ui/initialize`, `tools/call`,
`ui/notifications/*`) and never over the network: it has no origin to make a request from.

The renderer is upstream's and needed no fix to get here
(`client/src/components/MCPUIResource/`, `client/src/hooks/MCP/useAppBridge.ts`, the app routes in
`packages/api/src/mcp/apps/` and `packages/api/src/mcp/sandbox.ts`). What a deployment has to set,
and what staging proves, is this:

- **Turning it on.** `mcpSettings.apps: true` and `mcpAppSandbox.url` on an origin **other** than
  the chat's own — the same container reached as `localhost` and as `127.0.0.1` is two origins, and
  that is how staging does it. `GET /api/mcp/sandbox` serves the proxy document and frames only for
  the ancestors named in `MCP_SANDBOX_FRAME_ANCESTORS` (space- or comma-separated
  `scheme://host[:port]`; unset means `X-Frame-Options: DENY` and no `frame-ancestors`). The proxy
  refuses to build a view frame unless that route substituted both of its markers, so the static
  `client/public/mcp-sandbox.html` served on its own renders nothing.
- **Two frames, the inner one opaque.** The outer frame holds the fork's proxy document on the
  sandbox origin (`allow-scripts allow-same-origin allow-forms`). The view sits inside it with
  `allow-scripts allow-forms` and **no** `allow-same-origin`: its `location.origin` is the null
  origin, it has no storage, and it reads nothing of the page that hosts it. The proxy takes sandbox
  tokens only from its own allowlist, so a server cannot ask for more.
- **A tool call is the user's, not the app's.** A view's `tools/call` reaches the host, which shows
  "Run tool from app?" with the server, the tool and the arguments, and calls the server under the
  signed-in user only after they approve. A tool whose `_meta.ui.visibility` is `["app"]` is
  callable from the view and never offered to the model.
- **Names.** The model-facing key of an MCP tool is `<tool>_mcp_<server>` with a leading
  `<server>_` stripped (`stripServerNamePrefix`), so a tool called `counter_demo` on a server called
  `counter` is advertised to the model as `demo_mcp_counter`. The view's `tools/call` carries the
  **raw** upstream name, which is what the server's `knownToolNamesCache` validates.
- **Staging.** `e2e/staging/mock/server.py` serves `/counter/mcp`: `open_counter` carries the
  `ui://counter/view` app, `step_counter` (`visibility: ["app"]`) belongs to the view alone, and the
  count lives on the server, so a number that steps is the round trip and not the frame's arithmetic.
  The view is a hand-written MCP Apps client — the mock is one Python file with no bundler — and
  `e2e/staging/mock/test_counter_app.py` pins its shape. `up.sh` writes the stack's port into the
  sandbox URL and publishes the page origin as the allowed ancestor.
- **The spec.** `e2e/specs/staging/42-mcp-app.spec.ts` runs a turn that opens the app, presses +1
  twice through the approval dialog, and then checks the frame: its URL is on the sandbox origin, the
  inner frame's `sandbox` attribute is `allow-scripts allow-forms`, its `location.origin` is `null`,
  and none of the signed-in page's stored values or cookies appears inside it. `90-reflow.spec.ts`
  carries `mcp-app-card` and `mcp-app-view` rows across the eight viewports in both themes.

## Chat trash

Deleting a chat moves it to the Trash: from the row menu, the chat menu, the archive and
Settings > Data > Delete all chats. Nothing is destroyed. The chat sets `trashedAt` and leaves the
sidebar, the archive, search, project counts and shared-link access (a link to it answers 404, as
a missing one does). Its messages, files, shares and selection stay. The toast after a delete has
an Undo button.

The Trash opens from the account menu and from Settings > Data > Trash. It lists each chat with
its deletion date and the days left, and offers Restore, Delete forever and Empty trash, singly or
for a selection. Delete forever and Empty trash ask first.

```sh
TRASH_RETENTION_DAYS=30         # default; 0 turns the trash off and deletes at once
TRASH_PURGE_INTERVAL_MS=3600000 # how often the leader purges expired chats
```

The purge, Delete forever and a delete with the trash off share one path
(`destroyConversation` in `api/server/routes/convos.js`): running children are stopped,
checkpoints, messages, tool calls and shared links are removed, a shared chat is dissolved, the
`selections` row is dropped, and files that only this chat's messages refer to are expired so the
file sweep deletes their storage with the record.

What the trash does not do:

- A collab seat is not trashed: deleting it leaves the shared chat, as before. The owner's chat in
  the trash stays open to its members until it is purged.
- A chat on the OpenAI Assistants endpoint is deleted at once. Its history is a provider thread,
  which local rows cannot restore.
- A letibot chat in the trash is only the letichat view. The session keeps running.
- The pinned Assistant chat cannot be deleted or trashed (`Trash.isUndeletable`).
- A kid's trash is the kid's own. Guardians see a kid's Assistant chat, memory and search log, not
  the kid's other chats, so the trash is not shown to them.

Migration: none. Chats deleted before the trash were removed for good, and existing chats have no
`trashedAt`, which reads as "not in the trash".

Tests: `packages/data-schemas/src/methods/conversation.trash.spec.ts`,
`api/server/routes/__tests__/convos.trash.spec.js`, `api/server/services/Trash/Trash.spec.js`,
the client's `TrashModal.test.tsx` and `useTrashUndo.spec.tsx`, `ToastAction.spec.tsx`, staging
spec `66-chat-trash.spec.ts` and reflow rows `93-reflow-trash.spec.ts`.

## Banners at the top

`client/src/components/Letibot/Banners.tsx` sits above the app, under the upstream banner, and none
of its rows has a dismiss: each leaves when what it says stops being true.

- **This server away.** A failed read or write asks `/health`; only a failed `/health` shows "The
  chat server is restarting. Back soon." It is asked every 5 s until it answers, then every query
  is read again. Nothing is polled while things work. While it shows, no other banner does.
- **A letibot key that stopped working.** `GET /api/letibot/banners` reads head-api's
  `/v1/rooms/announcements` with the user's key: a 401 there is `key: "rejected"`, one banner with
  Pair again (the key dialog). A head-api 401 on every other letibot route is answered 502, so the
  browser does not start a LibreChat token refresh for the head's key.
- **A head that does not answer** in 5 s is one warning line.
- **Announcements.** Every `announce` line pinned in a room the owner reads, newest pin first: the
  newest shows with a count of the rest, which open in place. Unpinning the line in its room is how
  it is resolved. A key that is not the owner's has none.

The banners are read once a minute while the tab is visible, and again at once (at most every
15 s) when any letibot read fails. `e2e/specs/staging/44-gaps.spec.ts` drives each one, and
`90-reflow.spec.ts` has `banner-announce`, `banner-key` and `banner-restarting`.

## Waiting on you

`GET /v1/attention` on head-api lists what waits on the operator on its box: open cards of every
exposed session, room `blocker` lines no operator line has answered in their thread, board questions
not yet raised as a card, rows waiting on something outside, and provider trouble still standing.
The room refuses an ask of the operator, so a seat stopped on the person says a blocker. `GET /api/letibot/attention`
relays it with the newest undismissed digest. Reading it also puts that account's head under the
signal watcher.

A card is answered through the cards route, in the session the item names; a blocker by a reply
in its thread, through the rooms' own post; a value card and a notice open their session. Nothing typed into a chat answers an item. `allow_always` is not offered here: a
rule belongs in its session's dock.

**Signals.** `api/server/services/Letibot/signals.js` reads each watched head every minute
(`LETIBOT_SIGNALS_POLL_MS`, `LETIBOT_SIGNALS=off` stops it) with the account's own key. New cards,
blockers, board questions, notices, finished and stopped sessions, and room lines to or naming
`@operator` are signals.
Each kind is `realtime`, `digest` or `off`, set per user and endpoint at
`/api/letibot/signals/prefs` (Settings > Notifications). Inside quiet hours a realtime signal waits
for the digest, except a blocker. The first pass only learns where
things stand. A card's push keeps the `card:<req_id>` tag, so one card is one notification. A push
opens `/c/new?panel=letibot-attention`.

**The digest** is built from data: what waits now, what failed, what finished, the room `decision`
lines since the last digest, and the other signals it kept. One optional model call phrases it when
`LETIBOT_DIGEST_PHRASE_URL` names an OpenAI-compatible base (`LETIBOT_DIGEST_PHRASE_MODEL`, default
`qwen4`, `LETIBOT_DIGEST_PHRASE_KEY`); any failure keeps the plain one. It is pushed and pinned at
the top of the list until dismissed. `POST /api/letibot/digest/now` sends one at once.

`e2e/specs/staging/41-attention.spec.ts` drives the list, a push, the schedule and the digest, and
two devices agreeing on a room's read mark. `90-reflow.spec.ts` has `attention-list` and
`attention-signals`.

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
