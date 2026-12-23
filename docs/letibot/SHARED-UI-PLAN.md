# One render path for native chats and remote-controlled chats

**Headline: stop sending the contract inside the message text.** Map the head's fences onto
LibreChat's content parts in the api, add two part types and five fields of metadata to the native
union, and let the components that already draw a native agent chat draw a remote turn. 33 gaps; ten
work packages of one session each; about 1,700 lines of duplicate render code deleted; and one spec
that fails the moment the two kinds of chat stop sharing a component.

A remote-controlled chat (a coding-agent session reached through `letibot-mcp head-api`) is a
LibreChat conversation whose assistant turn is written by another program. Today that turn arrives
as text with JSON fences inside it, and the client has a second set of components to read them. The
result is two UIs for one product, drifting: a fence version bump in the head broke production
because the reader that knows the fence lives in the browser, and every native improvement to a tool
row, a diff or a markdown block skips a remote chat entirely.

The bar for this plan, from the operator (2026-12-23): a remote chat's tool rows, markdown output
and attachments are drawn by the exact components a native agent chat uses, and the components are
one set. The remote side is richer in places — verbosity control, actionable cards, diff cards,
payload drawers — so the goal is a **union**, not a subtraction: native gains that richness wherever
the native agent flow has an equivalent (MCP tool approval, code-execution output, file authoring),
and the remote side gains native's robustness (content parts, markdown, attachments, citations).
Where a letibot-specific component survives, it says in its own file why native cannot do it.

## How a remote turn reaches the screen today

The endpoint is an OpenAI-compatible `chat.completions` server. The conversation runs through the
agent path with an ephemeral agent (`packages/api/src/agents/__tests__/letibot-streaming.e2e.test.ts`
shows the shape: `endpoint: 'letibot'`, `Providers.OPENAI`), so a remote turn already shares the
plumbing a native agent turn uses: `delta.reasoning_content` becomes reasoning deltas and
`delta.content` becomes text deltas, and both become content parts.

What it does not share is the *content*. head-api writes its tool calls, cards, file lists and
notices as fenced JSON inside `delta.content`:

````text
```letibot-tool
{"version":2,"id":"call_read_1","name":"read","target":"notes.txt","outcome":"ok",...}
```
<!-- letibot:fallback:start -->
> read: notes.txt - ok, 1| one
<!-- letibot:fallback:end -->
````

so the assistant message persists as a `text` part whose text carries the fences, and the whole
contract is re-read in the browser on every render: `parseLetibotSegments` in
`packages/data-provider/src/letibot.ts` splits it into `{text, tool, files, media, notice, card}`
and `LetibotMessage` draws those. The readable fallback between the markers exists for plain
OpenAI clients and is thrown away by the parser.

That one decision is the source of nearly every gap below: the fences are a wire format invented
beside LibreChat's content parts, and a second renderer had to grow to read it.

## 1. Inventory

Every place the client or the api branches on a remote chat, what it draws, and what a native chat
uses for the same thing. "Visible" means a person who opens the two chats side by side sees a
difference; "silently" means the two differ in behaviour or in what survives a reload.

### 1.1 The transcript

| # | Site | What it does today | Native counterpart | Differs |
|---|---|---|---|---|
| T1 | `client/src/components/Chat/Messages/Content/Part.tsx:671` (the `ContentTypes.TEXT` renderer) | For a remote endpoint the text part is not handed to `Text`; it is handed to `LetibotMessage`, which re-parses it and renders its own segment list. | `Text` → `Markdown`, with the streaming cursor and citation handling. | **Yes.** This is the central fork: a remote chat's every text part goes through a private parser and a private segment list. |
| T2 | `client/src/components/Chat/Messages/Content/MessageContent.tsx:116` | The no-parts fallback (`DisplayMessage`) wraps every assistant message in `LetibotMessage` when `message.endpoint === 'letibot'`. | `Markdown` directly. | Yes: adds a status chip and re-splits the text on a surface where a native message is one markdown block. |
| T3 | `LetibotMessage.tsx:31` `LetibotToolRow` | Draws a tool call with the native `ToolCall`, but synthesises `args` as `{"intent": "<label>: <target> · <outcome>", "target": ...}`, pins `initialProgress={1}`, `isSubmitting={false}`, `isLast={false}`, and maps `outcome` onto `runStepStatus`. Output is passed only when the call has no diff cards, so a `read` result prints raw text and an `edit` result prints nothing. | `Part.tsx:216` `tools` registry: `read_file` → `ReadFileCall`, `create_file`/`edit_file` → `FileAuthoringCall` (diff through `DiffView`), `execute_code`/programmatic bash → `ExecuteCode`/`BashCall`, `retrieval`/`file_search` → `RetrievalCall`, `ask_user_question` → `AskUserQuestionCall`, else `renderDefaultTool`. | **Yes.** The expanded panel shows a made-up intent object instead of the call's arguments; there is no progress, no duration, no per-name renderer, and no attachments. A remote `edit` and a native `edit_file` are visibly different cards. |
| T4 | `LetibotMessage.tsx` `StatusChip` | A `Running` / `Waiting on you` / `Done` dot-and-label line above the whole turn, derived from `isSubmitting` plus whether an unsettled card is in the message. | None. A native turn shows progress inside each part (`BareStatus`, `ProgressText`, `ToolCall` progress). | Yes: a line no native chat has, and the only place a remote turn says it is waiting on a card. |
| T5 | `client/src/components/Letibot/DiffCard.tsx` (395 lines) | A `letibot-tool` fence's `edits[]`: one card per file, path + `+N -M` + gutters, folded past twelve lines, own copy button, sideways scroll box, `Not applied:` for a refused change. | `parts/DiffView.tsx` (`parseUnifiedDiff`, `buildEditPreviewDiff`) as used by `Parts/FileAuthoringCall.tsx`, plus `Parts/WorkspaceChanges.tsx`. | Yes: two diff renderers, different folding, different copy text, different a11y. Native's is inside the tool row's own panel; ours is a card below it. |
| T6 | `client/src/components/Letibot/FilesCard.tsx` | The turn's `letibot-files` fence: one row per changed file with counts, each a jump to its diff card. | `Parts/WorkspaceChanges.tsx` (the turn's changed files). | Yes: same information, two components, different rows. |
| T7 | `client/src/components/Chat/Messages/Content/LetibotCard.tsx` | A card fence renders as one truncated line with a state chip (`open` / `answered`); it is a button that opens the dock at that card. Also `legacyCardContract` for messages written before fences, and `settleLetibotCardText` which rewrites the stored fence when the card is answered. | `Content/QuestionCard.tsx` + the `card` part (`isCardPart`, `Part.tsx:591`) and `ask_user_question` → `AskUserQuestionCall`: an actionable card with its options, in the transcript. | **Yes, and in both directions.** Native asks in the transcript; remote asks in a dock and leaves a line. The remote card is read-only history, so an option list never renders where native renders one. |
| T8 | `client/src/components/Chat/Messages/Content/LetibotNotice.tsx` | A `letibot-notice` fence: one line in its level's colour where it arrived, with Retry on error. | None. A native failure is a `ContentTypes.ERROR` part → `ErrorMessage`, with recovery actions. | Yes: a notice is neither a reply nor an error today, so it has no native shape; a native error is not a line in a reply. |
| T9 | `packages/chat/src/components/parts/LetibotNoReply.tsx` + `isSilentLetibotTurn`, used at `packages/chat/src/components/messages/ContentRender.tsx:158` and `Content/SearchContent.tsx:125` | A remote turn that ended with nothing readable gets one faint line instead of a blank bubble. | None: an empty native message renders nothing. | Yes, and it is a **letibot-only feature worth keeping** — the case is real for native too (a turn that produced only tool calls), but native has no such line. |
| T10 | `packages/data-provider/src/letibot.ts` (668 lines) | The whole fence contract and its reader: four fence tags, `TOOL_FENCE_VERSIONS = [1, 2]`, partial-parse rules for a fence still streaming, fallback-marker skipping, card settling. | `ContentTypes` + `TMessageContentParts` in `packages/data-provider/src/types/runs.ts`, and the server's part builder. | Silently: a version the reader does not know is dropped back to raw text in the transcript (the incident), where an unknown native part type is simply not rendered. |
| T11 | rc-31 `client/src/components/Letibot/ToolPayload.tsx` + `packages/api/src/letibot/tool.ts` | The expanded panel shows the call's argument preview and, behind `Load full`, the whole call read back from head-api by id. Hooked into native `ToolCall` through a new `infoBody` prop (`packages/chat/src/components/parts/ToolCall.tsx`). | None: a native tool output is whatever the run produced, with no second read and no truncation contract. | No (rc-31 reuses the native row) but the **capability is remote-only**. This is verbosity-level 2 of the union: native has no "the head kept the rest". |
| T12 | rc-31 `client/src/components/Letibot/Media/` (`letibot-media` fence, `GET /sessions/{model}/media/{id}`) | Media a tool produced: image, video, audio, STL, file, drawn under its tool row, streamed by id. | Tool **attachments** (`TAttachment` on a tool_call part, `Parts/attachmentHost.tsx` → `AttachmentGroup` + `ToolArtifactCard`) and `ContentTypes.IMAGE_URL` / `IMAGE_FILE` parts. | Yes: two ways to show a picture that came out of a tool. Native's has the gallery, the artifact panel and the file preview; ours has its own status and download rows. |

### 1.2 Around the transcript

| # | Site | What it does today | Native counterpart | Differs |
|---|---|---|---|---|
| S1 | `client/src/components/Letibot/CardDock.tsx` (714 lines) + `CardIsland.tsx`, `CardBadge.tsx`, `Layer.tsx`, `state.ts`, `storage.ts`, `data-provider/Letibot/cards.ts`, `hooks/Letibot/useLetibotCardEvents.ts` | Open cards pinned above the composer, one at a time with `1 of 3`, arrows, digits, a reply box, per-conversation hide; the island opens the chat a card waits in; the sidebar badge and tab title count a user's open cards. | `packages/chat/src/components/approval/Review.tsx` + `Content/ToolApproval.tsx` + `ApprovalContext.tsx`: a paused run's approval panel with approve / reject / edit / respond, and its own resume transport. | **Yes, and this is the biggest union item.** Two approval UXes for one product: native pauses a run and reviews it; remote raises a card and answers it out of band. |
| S2 | A card whose answer is a value: `POST /api/letibot/cards/secret`, the dock's masked field. | `sudo`, `secret` and `text` cards take a value, kept nowhere. | `ToolApproval`'s `respond`/`edit` free text, which is persisted into the run. | Yes: no native equivalent for "type a secret and it is stored nowhere"; native's path writes its answer into history. |
| S3 | `client/src/components/Letibot/NoticeBanner.tsx` + `GET /api/letibot/status` | The session's latest notice pinned above the composer: since when, Dismiss, Retry. | None. | Letibot-only feature. |
| S4 | `client/src/components/Letibot/SessionChips.tsx`, `StatusBar.tsx` (rc-31: model, mode, ctx measurement, stopped state, overflow on phone) and `client/src/components/Chat/Header.tsx:126` | What the session actually runs, read from head-api, switchable; LibreChat's own model picker is replaced for this endpoint. | The model selector and the parameter pills in the composer's side panel. | Yes by design (the session's model is not a LibreChat model) — but the *chip* is a component a native chat could use for its own live state. |
| S5 | `client/src/components/Letibot/Verbs.tsx` + `Chat/Input/Composer/Bar.tsx:424` | head-api's session commands, run from the bar or the header, never by typing. | Slash commands (`client/src/utils/slashCommands`) and the agent panel's actions. | Yes: two command surfaces. |
| S6 | `client/src/components/Chat/Input/ChatForm.tsx:239` + `hooks/Letibot/useLetibotStop.ts` + `POST /api/letibot/interrupt` | Stop asks head-api to interrupt first, spins until it answers, then leaves the stream a moment to end with `_Stopped._`. | The abort of the run's stream (`transport.abort`), which does stop a native run. | Yes in behaviour; the button looks the same. |
| S7 | `client/src/components/Letibot/Sessions.tsx` (and rc-31 `SessionDrawer.tsx`, `Subagents.tsx`, `Board.tsx`) | The session list, a chat's drawer with its subagents and its board. | `SidePanel/Agents/`, `SubagentProgress.tsx`, `parts/SubagentCall.tsx`. | Yes: the drawer duplicates what the agent panel says for a native chat. |
| S8 | `client/src/components/Input/SetKeyDialog/LetibotPair.tsx` + `/api/letibot/pair/*` | Device-code pairing so a person never pastes a head-api key. | The API-key dialog. | Letibot-only feature. |
| S9 | `client/src/components/Chat/Collab/CollabLive.tsx:87-90` | A remote chat is excluded from the shared-chat live stream. | Native shared chats follow each other's generations. | Silently: a shared remote chat does not follow. |
| S10 | `client/src/hooks/Letibot/useLetibotFollow.ts` + `packages/api/src/letibot/follow.ts` | An answer that unblocked a running session starts a turn with no prompt (`letibot: {follow: true}`) that streams the rest of the turn. | The resumable stream (`packages/api/src/stream/`, `packages/chat/src/core/resumable/`), which resumes a paused run in place. | Yes: two ways to continue a turn that was waiting. |

### 1.3 The api and the data provider

| # | Site | Role | Note |
|---|---|---|---|
| A1 | `api/server/routes/letibot.js` (982 lines) | `/notify`, `/cards`, `/cards/answer`, `/cards/secret`, `/cards/open`, `/models`, `/model`, `/mode`, `/status`, `/interrupt`, `/sessions`, `/sessions/:id/wake`, `/verbs`, `/verb`, `/events`, `/pair/{start,poll,cancel}`; it also creates the conversation a card arrives for and settles the message that holds the answered fence. | rc-31 adds `/tool` (`letibot.tool.test.js`) and the drawer routes (`letibot.drawers.test.js`). |
| A2 | `packages/api/src/letibot/` (`head.ts`, `cards.ts`, `models.ts`, `session.ts`, `sessions.ts`, `verbs.ts`, `follow.ts`, `events.ts`) | The one way the fork reaches head-api: resolve the base URL, sign with the requesting user's own stored key, translate a refusal. | rc-31 adds `tool.ts` and `drawers.ts`. |
| A3 | `packages/data-provider/src/parsers.ts:552` `isLetibotEndpoint` | The one definition of "this custom endpoint is a remote session" (`name === 'letibot'` or `letibotPairing: true`). | Nine client sites re-check `endpoint === LETIBOT_ENDPOINT` instead of calling it, and miss the `letibotPairing` half. |
| A4 | `packages/api/src/agents/sender.ts`, `packages/data-provider/src/parsers.ts:284`, `packages/chat/src/core/turns/sender.ts` | The session names the reply (`artifacts@box1`) instead of a model label. | Shared with native: native agents are named by their agent name. Not a gap. |
| A5 | `packages/api/src/conversations/save.ts:112` | `letibotSessionId` is a conversation field; the notify route stamps it. | Fine as is. |
| A6 | `api/server/routes/letibot.js:348` `cardFences(text)` and `:408` `metadata.letibotReqId` | The server reads the fence text of a stored message to find and settle the card a person answered. | A server-side reader of the same fence contract, beside the browser's. Two readers of one format, neither in the api's part model. |

### 1.4 What is genuinely letibot-only

These have no native equivalent and are not candidates for removal; they are candidates for being
expressed as parts or as additions on the shared path:

- the card dock and its island, badge and value-entry field (S1, S2) — though native's approval panel
  is the same job and should be the same component,
- the provider notice and its banner (T8, S3),
- the session's live chips: model, mode, context measurement, stopped state (S4),
- session commands (S5), the session list and drawer (S7), device pairing (S8),
- the "nothing to reply" line (T9),
- the whole-call payload read behind `Load full` (T11).

Everything else in 1.1 is the same job done twice.

## 2. Gaps

`n` means the feature is absent there; the union column says what one component and one behaviour
should be. Where native already does it right, the union takes native's shape.

### 2.1 The transcript

| Feature | Native | Remote today | Union |
|---|---|---|---|
| Tool row, collapsed | `ToolCall` row: icon, label from the tool-name registry and the MCP titles, one intent line, status dot, duration. | The same `ToolCall`, but the label is the fence's own wording (rc-31), the intent line is synthesised from `name`/`target`/`outcome`, `initialProgress` is pinned to 1 and there is no duration. | One row, one label chain: the head's `label` becomes another input to `getToolDisplayLabel`, and `outcome` plus any duration the head reports land in `runStepStatus` and `runStepDurationMs`. |
| Tool row, expanded | The panel shows the call's real `args` (pretty JSON) and its `output`; `read_file`, `create_file`/`edit_file`, `execute_code` and programmatic bash each have their own renderer with a code window, lazy highlighting and a header. | The panel shows `{"intent": ..., "target": ...}`; the output only when the call has no diff cards; rc-31 replaces the panel with `ToolPayload` (preview, `Load full`). No per-name renderer, no highlighting. | **The main fix.** A remote tool call becomes a `tool_call` part carrying `name`, real `args` and `output`, so the registry at `Part.tsx:216` routes it to `ReadFileCall`, `FileAuthoringCall`, `BashCall` or `ExecuteCode` exactly as a native call is routed. `ToolPayload` then extends that panel instead of replacing it. |
| Tool output formatting | `renderMarkdown` in the panel, lazy highlighting, copy. | Raw text in the row's output slot. | The native panel's renderer, one path. |
| Tool media and attachments | `TAttachment[]` on the tool_call part → `attachmentHost` → `AttachmentGroup` + `ToolArtifactCard`; images join the conversation gallery, files get previews and downloads. | rc-31's `letibot-media` fence → `Letibot/Media/*`, its own status and download rows, bytes read by id from the head. | Attachments: a media item becomes a `TAttachment` whose `file_id` is the head's media id, served by a fork route that streams from head-api. The gallery, the preview dialog and the download row come free with it. |
| File edits (diff) | `FileAuthoringCall` + `parts/DiffView` inside the row's panel; `parseUnifiedDiff` on real diff text, `buildEditPreviewDiff` from structured edits. | `Letibot/DiffCard.tsx` below the row: twelve lines then `Show all`, copy as `git diff`, `Not applied:` for a refused change, a jump target for the file summary. | One diff component. `DiffView` gains what only the card has today (fold at N lines, copy as `git diff`, the not-applied note), and the fence's structured `edits[]` goes into `buildEditPreviewDiff`, which already takes structured edits. |
| Turn's changed files | `Parts/WorkspaceChanges.tsx`. | `Letibot/FilesCard.tsx`. | One component; the list becomes part metadata of the turn instead of a fence. |
| Reasoning | `ContentTypes.THINK` → `Reasoning`, with a marker for opaque or unavailable reasoning. | **Already shared**: the head's `delta.reasoning_content` becomes reasoning deltas on the same path. | Keep, and add a test that it stays shared. |
| Markdown text | `Text` → `Markdown` / `MarkdownLite`, cursor on the last part, code blocks with copy and apply, artifact fences. | The text part is re-parsed into segments and each segment is markdown-rendered on its own, so the cursor belongs to the last segment and a contract block is cut out of the markdown stream mid-reply. | Text arrives as its own `text` part and `Text` renders it. The fence never reaches the browser, so segment splitting, the fallback-marker skipping and the half-fence cases disappear with it. |
| Citations and sources | `parts/sources.ts`, the source provider, the citation footer in the copy payload. | Lost: `LetibotMessage` is handed `text`, never the part's other fields. | A part again, so citations survive. |
| Artifacts | Detected from the message's markdown; the panel opens, streams and follows. | By accident only: detection reads the message text, so a ` ```html ` fence in a remote reply does open an artifact while the same text still carries the `letibot-*` fences. | Detection walks the union's text parts: the artifact works and the contract never appears. |
| Attachments on a user turn | Composer chips, `image_url`/`image_file` parts, gallery. | Same composer, and the head is given an `attachment:<file_id>` handle a tool can ask for. | Unchanged; the union must not lose it. |
| Ask a question | `ask_user_question` → `AskUserQuestionCall`, and the `card` part → `QuestionCard`: options in the transcript, answered there. | A card fence → one truncated line, answered in the dock above the composer, the stored text rewritten when it settles. | One actionable card with two placements: inline in the transcript, and pinned above the composer while it is unanswered. Same options, same keyboard, same settled state. |
| Approve, deny, allow-always | `ToolApproval` + `approval/Review.tsx`: approve, reject, edit the arguments, respond, on a run that is paused and resumed through the transport. | A permission card in the dock: numbered options, greyed ones, `because`, a note. No argument editing; "always" is whatever option the head chose to offer. | One approval component. Native's four decisions and the head's option list are one union: an action list on a paused call, where editing appears when the callee can take edited arguments and "always" when it can grant. |
| Answer with a value (secret) | `respond`/`edit` free text, persisted into the run. | `POST /api/letibot/cards/secret`: masked, kept nowhere. | A decision kind of the approval component: `value`, masked, never written into the part or into history. **Native gains it** — a native approval that needs a password has nowhere to type one today. |
| Verbosity levels | None: a tool's output is whatever the run returned. | Three levels — the one-line intent, the argument/output preview (`COLLAPSED_ARG_LINES = 8`), and the whole call behind `Load full` read from head-api by id. | Part metadata: `truncated`, `bytes`, and a `payloadRef` when the full call can be read back. `ToolCall` offers `Load full` for any part carrying a `payloadRef`, whichever chat produced it. **Native gains it.** |
| Notices | None; a failure is `ContentTypes.ERROR` → `ErrorMessage`. | `letibot-notice` → one line in its level's colour, with Retry. | One `notice` part with a level, drawn by one component, `error` being its highest level, and the same recovery action `ErrorMessage` offers. |
| Subagents | `parts/SubagentCall.tsx`, `SubagentProgress.tsx`, the activity dialog. | rc-31's drawer (`Subagents.tsx`) reads the head's child rows. | One subagent surface, fed by part metadata and by the head's child rows. |
| Memory | `set_memory`/`delete_memory` → `MemoryCall`, plus `MemoryInfo`, `MemoryArtifacts`. | n. | The head's memory calls are `tool_call` parts with those names and the native renderer draws them. |
| Web search, retrieval | `retrieval`/`file_search` → `RetrievalCall`, `WebSearch`, sources footer. | n. | Same: the name routes to the renderer. |
| Nothing to say | n: a blank bubble. | `LetibotNoReply`, one faint line. | Keep, as a native behaviour too — a finished turn with only tool calls has the same problem. |
| Turn status | Per part: progress, `BareStatus`. | `Running / Waiting on you / Done` chip above the whole turn. | The waiting state is real and belongs in the union (a paused run), but as one small row the approval surface drives — not a message-level chip only remote chats have. |

### 2.2 The message's other consumers, and the composer

| Feature | Native | Remote today | Union |
|---|---|---|---|
| Copy a message | `useCopyToClipboard` walks the parts' text, cleans citations, appends the citation footer, and puts HTML on the clipboard. | **Broken by the format**: a remote text part's text *is* the fence JSON plus the readable fallback, so copying a remote reply copies ` ```letibot-tool {...} ``` ` and `<!-- letibot:fallback:start -->`. Nothing in the hook knows about the endpoint. | With the contract in parts the text part holds only prose and copy needs no special case. Until then this is the most user-visible gap in the whole audit. |
| Read aloud | The speak path cuts sentences out of the message's own text. | The same source, so it reads fences aloud. | Same fix. In neither kind is a tool row or a card spoken. |
| Export a conversation | Markdown/JSON export from the stored text. | Exports the fences. | Same fix: export walks the parts. |
| Search hits | `SearchContent` renders the parts; its no-parts fallback renders `message.text`. | The parts, so a hit goes through `LetibotMessage`; the fallback path would print raw fences. | Same fix. |
| Edit and resend | `EditMessage` with its file chips. | Nothing gates it on the endpoint, so an edit of an assistant turn re-prompts the session with text the session never received. | Editing a user turn stays; editing an assistant turn is a new prompt and should read that way, not as a silent re-run. |
| Regenerate, continue, fork | Regenerate re-runs the model; fork branches the tree. | Regenerate re-prompts the head; a card answer that unblocked a session starts a follow turn with no prompt. | Keep both; label a remote regenerate as a fresh prompt. |
| Stop | Aborts the stream, which stops a native run. | Interrupts at the head first, spins, then lets the stream end with `_Stopped._`. | One button, two transports. The `_Stopped._` marker becomes a `notice` part instead of italic text. |
| Open cards across chats | n. | Island in the sidebar, badge, tab title, per-conversation hide. | Keep as an addition, reading union card parts rather than a fence. |
| Session state in the header | The model selector. | Chips for the session's real model, mode, context measurement, stopped state. | Keep as an addition, built as a shared chip row the native header can also use. |
| Commands | Slash commands. | head-api verbs, run from the bar or the header. | Keep as an addition on the slash-command surface. |
| Pairing | The API-key dialog. | The device-code flow inside that dialog. | Already an addition on the native surface. |
| Shared chats | Participants follow each other's generations. | Excluded from the live stream (S9), though the transcript renders. | Decide once (Q6). |

**Gap count: 33 rows.**

- **13** are the same job done twice inside the transcript: the two tool rows, the output panel,
  media, diffs, the file summary, markdown text, the question card, the approval card, subagents,
  memory, search/retrieval, and turn status.
- **7** are native behaviour a remote chat gets wrong or only by accident: citations, artifacts,
  copy, read-aloud, export, search hits and edit semantics. Four of them (copy, read-aloud, export,
  search) are one cause — the message text holds the contract.
- **6** are remote-only richness the union should hand to native: verbosity levels with `Load full`,
  the masked value answer, cross-chat card presence, the provider notice, the session chips, and the
  nothing-to-say line.
- **7** differ by design and stay additions: shared reasoning, user attachments, regenerate and
  fork, stop, commands, pairing, shared chats.

## 3. Proposal: one model, one mapping, one renderer

Move the contract out of the message text and into content parts, **on the server**, and let the
components that already draw a native agent chat draw a remote turn. Neither side keeps a variant of
a tool row, a diff or a card: the components are the union of what the two do today, and each of
them is used by both kinds of chat.

Three rules hold the whole plan together:

1. **A part, or nothing.** Everything a person sees in the transcript is a content part. A remote
   turn's tool calls, cards, notices and media become parts of the same types a native turn uses.
2. **`message.text` is prose.** The readable projection of a message — what copy, export,
   read-aloud, search and any future consumer reads — holds only what a person would read aloud. The
   contract never enters it.
3. **One reader of the head's format.** The fence format is read in exactly one file, in the api,
   both for a live stream and for an old stored message. The browser never parses it.

### 3.1 The union part model

The base is native's: `ContentTypes` in `packages/data-provider/src/types/runs.ts` and the
`tool_call` part with its `PartMetadata`. Two types are added to the enum, and the metadata grows
optional fields the remote side carries and native does not.

| Addition | Shape | Who needs it | Who gains it |
|---|---|---|---|
| `ContentTypes.CARD` | Promote the `card` part that already exists outside the union (`Content/QuestionCard.tsx:14`, routed at `Part.tsx:591`): `{ kind: 'question' \| 'permission' \| 'value', title, body, because, options[], optionsNote, freeText, masked, decision: { id, status, answer } }`. | The remote ask and permission cards, which today are a fence line plus a dock. | Native: `ask_user_question` and `ToolApproval` stop being two implementations of one thing, and a native approval gains the `value` decision (a masked answer stored nowhere). |
| `ContentTypes.NOTICE` | `{ level: 'info' \| 'warn' \| 'error', text, kind?, sinceMs?, model? }`. `error` is its top level, so `ErrorMessage` is its darkest skin and keeps its recovery actions. | The remote provider notice. | Native: a run that warns without failing has no shape to say it in today. |
| `PartMetadata.label`, `.target`, `.outcome` | The callee's own wording of a call, and how it ended. | The remote fence's `label`, `target`, `summary`, `outcome`. | Native: a label chain that already reads `getToolDisplayLabel` takes one more source instead of a parallel one. |
| `PartMetadata.edits[]` | The structured per-file diff: `path`, `created`, `added`, `removed`, `truncated`, `hunks[]`, `note`. | The remote fence's `edits`. | Native: `buildEditPreviewDiff` already takes structured edits, so the renderer half exists; the fold, the copy-as-`git diff` and the not-applied note move into `DiffView` and both sides have them. |
| `PartMetadata.truncated`, `.bytes`, `.payloadRef` | "The full call exists and is readable here." | The fence's `args_truncated`, `output_bytes`, `spill`, and rc-31's `Load full`. | Native: any tool whose output the run truncated gets the control, with no head involved. |
| Message metadata `changedFiles[]` | The turn's file list: `path`, `added`, `removed`, `created`. | The remote `letibot-files` fence. | Native: the turn summary stops depending on where a fence happened to land. |

Deliberately **not** new part types:

- **Media.** A media item is a `TAttachment` on the tool_call part, with a resolver for a head-hosted
  id (the bytes come from a fork route that streams from the head with the requesting user's key).
  Native's gallery, preview dialog, download row and artifact card all hang off attachments; a
  second media component would just be the next gap.
- **Files, subagents, status.** These are metadata on a part or on the message, rendered by the
  native components for them (`WorkspaceChanges`, `SubagentCall`, `BareStatus`).

A card's answer stays behind one call — `answerDecision(ref, decision)` — where a native card submits
through the resumable transport and a remote one through `POST /api/letibot/cards/answer`. The card
component does not know which it is on; that is what makes one component enough for both.

### 3.2 The wire mapping

head-api writes into `chat.completions` deltas. This is what each of its events becomes.

| head-api event | Today | Part it becomes | Notes |
|---|---|---|---|
| `delta.reasoning_content` | reasoning deltas already | `THINK` | Already shared. Unchanged, with a test that it stays shared. |
| `delta.content`, prose | one text part holding the fences too | `TEXT` | The only thing a remote `text` part holds. |
| ` ```letibot-tool ` v1/v2 | `LetibotToolRow` | `TOOL_CALL` | `id`→`toolCallId`, `name`→`name` (through the bridge below), `args`→ the call's **real** arguments, `output`→`output`, `outcome`→`runStepStatus`, `label`/`summary`→`label`, `target`→`target`. |
| the fence's `edits[]` | a diff card below the row | the same part's `edits` metadata | Rendered inside the row's panel by `FileAuthoringCall`, as a native `edit_file` is. |
| `args_truncated`, `output_bytes`, `spill` | rc-31's `Load full` via `/api/letibot/tool` | `truncated`, `bytes`, `payloadRef` | `ToolCall` offers `Load full` for any part that carries a `payloadRef`. |
| ` ```letibot-media ` | `MediaCard` under the row | `attachments[]` on the tool_call part, matched by the item's call id; items naming no call attach to the message | Bytes streamed by a fork route through the user's own key, as rc-31 does today. |
| ` ```letibot-files ` | `FilesCard` | message metadata `changedFiles[]` | One summary per turn, drawn by `WorkspaceChanges`, each row a jump to its call. |
| ` ```letibot-card ` (question, permission) | a truncated line plus the dock | `CARD` | The dock is a **placement** of the same part, not another component. `settled`/`note`/`answer` become `decision.status` and `decision.answer`. |
| a value card (`sudo`, `secret`, `text`) | the dock's masked field | `CARD` with `kind: 'value'`, `masked` | Answered through `/api/letibot/cards/secret`; the value is sent once and never lands in a part, in history or in a log. |
| a card still streaming | `streaming: true` on the parsed segment | `CARD` with `decision.status: 'streaming'` | The half-card rule moves server-side with the parser and keeps its test. |
| ` ```letibot-notice ` | a coloured line | `NOTICE` | |
| `POST /api/letibot/notify` (a card raised with no request attached) | creates the conversation, rewrites message text | a `CARD` part on a message of its own | The transcript and the dock then read one shape. The head stays the source of truth for whether it is open. |
| `_Stopped._` | italic text at the end of a turn | `NOTICE`, level `info` | So a stopped turn says so in the same voice as a notice. |
| `GET /api/letibot/status` | the banner above the composer | **not a part** | An addition on the composer (S3). It is not something the session said in this turn. |
| `GET /api/letibot/tool` (rc-31) | the whole call for the panel | what `payloadRef` resolves to | |
| `GET /api/letibot/cards/open` | dock, badge, island | unchanged as a query | It answers *which* cards are open; the parts say how to draw one. |

**The name bridge.** The head's tool names are `read`, `edit`, `write`, `apply_patch`, `bash`; the
registry in `Part.tsx:216` keys on `read_file`, `create_file`, `edit_file`,
`execute_code`/programmatic bash. The mapper carries a table:

```text
read        -> read_file
edit        -> edit_file
write       -> create_file
apply_patch -> edit_file      (create_file when the patch only adds)
bash        -> execute_code   (programmatic bash, so BashCall draws it)
set_memory / delete_memory -> same names
anything else -> unchanged    (the default row, which is already native ToolCall)
```

The bridge is **display routing only**. The head's raw name stays in the part so the label chain, the
tooltip and the icon still read it, and nothing mapped is ever sent back to the head.

### 3.3 Where the mapping lives

`packages/api/src/letibot/parts.ts` — one module, one pure transform: text deltas in, part events
out, and the same function reads a stored message's text. It is the repository's only reader of the
fence format.

It is wired into the run at the place the remote endpoint is already special-cased: where
`isLetibotFollowRequest` guards `withLetibotFollowKwargs` in `packages/api/src/agents/run.ts:2495`.
When the endpoint is a remote session, the delta handler goes through the transform.

Streaming shape: a text delta passes through untouched until a line equal to a fence opener appears.
From there the transform buffers instead of emitting, and on the closing fence emits the structured
part. A card fence that is still open at the end of the stream becomes a `CARD` with
`decision.status: 'streaming'`, which is today's rule with the parser in a different building. The
readable fallback between `letibot:fallback` markers is dropped for LibreChat and kept for plain
OpenAI clients, exactly as now — it is a projection of the contract, not content.

Persistence: the parts are what `saveMessage` writes, and `message.text` is the join of the `TEXT`
parts. That single decision is what fixes copy, export, read-aloud and search at once, and it is why
no consumer of `message.text` needs to learn about the endpoint.

**Two ways to get the parts, and which to take.**

- **A — map the fences in the fork** (recommended). head-api is unchanged. The whole risk sits in one
  pure module with unit tests, and the degradation rule below is enforced in the one place that
  reads the format.
- **B — ask head-api for a typed stream** (`event: tool_call` with the JSON, no fences in
  `delta.content`). Cleaner, and what the head should send eventually. It needs a cross-repo change
  and both sides versioned while old heads are still writing fences.

Take A. The mapping table in 3.2 is the same in both, so B is a transport swap under a mapper that
already exists, not a rewrite: the transform keeps its output shape and loses its parser.

### 3.4 What gets deleted

| Today | Lines | Replaced by |
|---|---|---|
| `client/src/components/Chat/Messages/Content/LetibotMessage.tsx` | 221 | Nothing. The part renderers are the message. |
| `.../LetibotCard.tsx` | 235 | The shared `CARD` renderer (inline) and the dock (pinned). |
| `.../LetibotNotice.tsx` | 55 | The shared `NOTICE` renderer. |
| `client/src/components/Letibot/DiffCard.tsx` | 395 | `parts/DiffView` + `Parts/FileAuthoringCall`, having absorbed the fold, the copy and the not-applied note. |
| `client/src/components/Letibot/FilesCard.tsx` | 73 | `Parts/WorkspaceChanges`. |
| `client/src/components/Letibot/Media/*` | ~600 (rc-31) | The attachment renderers, plus a small resolver that streams a head id. |
| `parseLetibotSegments`, `LetibotSegment`, the fence constants, `TOOL_FENCE_VERSIONS`, `streamingCard`, `partialText`, `settleLetibotCardText` in `packages/data-provider/src/letibot.ts` | ~450 of 668 | `packages/api/src/letibot/parts.ts`. The data-provider file keeps the head's *api* contract (cards, sessions, models, verbs) and stops carrying a render contract. |
| the `TEXT` special case at `Part.tsx:671` and the one at `MessageContent.tsx:116` | ~30 | Nothing. |
| `cardFences(text)` and the text rewrite that settles an answered card, `api/server/routes/letibot.js:348,408` | ~90 | A `$set` on the `CARD` part's `decision` by `req_id`. |

About **1,700 lines of client render code and one duplicate contract** go, and with them the class of
bug where a head change needs a client release.

What stays, and why native cannot do it today: the card dock, island and badge (a decision that is
waiting in another chat has no native presence at all), the value card's "kept nowhere", the provider
notice banner, the session chips, the verbs, the session list and drawer, device pairing, the
interrupt-before-abort stop, the follow turn, the payload read behind `Load full`, and the
nothing-to-say line (which this plan hands to native too).

### 3.5 Saved messages, old fences, and how a future head degrades

Nothing is rewritten in the database, and no conversation is migrated by a script.

1. **New messages** are saved as parts, with `text` the prose projection. A message written after
   P2 carries no fence anywhere.
2. **Old messages are normalised on read, in the api.** The same module that maps the live stream
   maps a stored message's text to parts at the API boundary — the conversation read, the search
   hits, the shared-chat read, the export. One substring test (```` ```letibot- ````) decides whether
   a message needs it, and the result is cacheable with the message. This is why the browser stops
   needing a parser: it is never handed a fence, old or new.
3. **A fence the reader does not know degrades to its readable fallback, not to JSON.** head-api
   already writes the readable block between the `letibot:fallback` markers beside every contract.
   When the mapper cannot read a contract — an unknown `version`, a shape it does not recognise — it
   emits a `TEXT` part with the fallback prose and drops the JSON. That inverts the failure that
   broke production: today an unknown fence version leaves the raw JSON in the transcript and the fix
   needs a client release; after this plan a newer head is readable on an older fork, because the
   fallback is what the head was already writing for plain OpenAI clients.
4. **Answered cards.** Today answering rewrites the stored fence text (`settleLetibotCardText`,
   `api/server/routes/letibot.js:408`). After P4 an answer patches the `CARD` part's `decision`
   fields (`status`, `answer`) by `req_id`. Old messages keep working through the normaliser, which
   reads the settled flag and the legacy note line exactly as the client does now.
5. **Backfill later, if at all.** Measure the read cost of the normaliser on the largest real
   conversation before writing a migration; the transform is a pure function, so a backfill is a
   loop over messages whenever it becomes worth running, and it can run after everything else.

### 3.6 The proof: one spec, two chats, the same DOM

The check that keeps the union a union, so that nobody re-adds a variant later and passes CI.

`e2e/specs/staging/32-shared-ui.spec.ts`:

- Two chats side by side in one staging stack. The **native** one runs an agent whose tool call the
  staging mock answers; the **remote** one gets the same call from the head-api fixtures, same `name`
  (after the bridge), same `args`, same `output`, same `edits`, same media.
- For each of a list of calls — `read`/`read_file`, an edit with a diff, `bash` with long output, a
  media call, a question card, a permission card, a value card, a notice, a silent turn — the spec
  collects the rendered structure under each message body: the ordered list of `data-testid` values
  with their tag path, plus the panel's field labels. It asserts the two lists are **equal**. Not
  pixels, not a screenshot: structure, so a colour or a spacing change never flakes it and a
  different component always trips it.
- Plus the negative assertions that name today's gaps: a remote message body contains no
  `intent`-shaped argument object, no `letibot-` substring anywhere in its rendered text, and copying
  it puts no fence on the clipboard.
- **The fast half of the same check is a unit spec**: `ContentParts` rendered twice from two part
  arrays — one built by the native agent path, one by `packages/api/src/letibot/parts.ts` from the
  head's fixtures — with the markup compared in jsdom. That one runs in the ordinary jest gate and
  catches drift without booting the stack; the Playwright spec is the end-to-end confirmation and
  feeds the reflow gate.
- **Reflow**: every surface the plan touches is a feature row in `90-reflow.spec.ts` (eight viewports,
  both themes, `REFLOW-BASELINE.md` regenerated per package with a note on any row that moved). The
  shared tool row, the shared card and the shared notice each get their own feature id, and the
  letibot-only ids that die with a package die in the same commit.

Existing staging specs move with their package, not before it: `09-letibot`, `14-card-dock`,
`19-stop-and-notices`, `20-secret-cards`, `30-diff-cards`, `31-refused-turn` / rc-31's
`31-tool-payloads`, `17-tool-labels`, `27-silent-errors`. Each keeps its assertions and stops naming
letibot test ids once the shared component owns them.

### 3.7 Work packages

Ten packages, each one session, each green on its own, each with its own reflow run. Ordered so the
user-visible breakage stops early and the biggest deletions come last, once nothing needs the old
path.

| # | Package | Changes | Tests | Risk |
|---|---|---|---|---|
| P1 | **The mapper, unused.** `packages/api/src/letibot/parts.ts`: the fence reader as a pure function (deltas in, part events out), the name bridge, the degradation rule. Nothing consumes it. | Unit tests over the head's golden fixtures (`completion-edit-diff.sse`, `completion-write-new-file.sse`) and the mock's fence shapes: every fence type, a half-open fence, an unknown version, a card mid-stream, the fallback-only degradation. | None to the product. Everything after P1 depends on it. |
| P2 | **Tool rows become native rows.** Wire the mapper into the run for a remote endpoint; `letibot-tool` becomes a `tool_call` part with real `args`, `output`, `outcome` and metadata; `text` stops carrying fences. Delete `LetibotToolRow`; the `TEXT` special case at `Part.tsx:671` narrows to cards and notices and goes entirely in P5. | The DOM spec's tool rows go green (read, edit, bash). `09-letibot` and `17-tool-labels` updated. A new assertion: a copied remote reply has no fence. Reflow: the shared row's id replaces the letibot one. | The streaming boundary: a fence that opens and never closes must not eat the reply. Mitigated by P1's tests plus a staging run against the mock's cut-stream case. |
| P3 | **Old messages read as parts.** The normaliser at the read boundary; delete `parseLetibotSegments` and its helpers from `packages/data-provider/src/letibot.ts`, and the client's fence tests with them. | Unit tests on stored messages: a fence message, a settled card, the legacy pre-fence headline form, a mid-stream cut. A staging run over a seeded old conversation. | Read path of every remote conversation. Keep the normaliser behind one call so it can be switched off if it mis-reads in the field. |
| P4 | **One actionable card.** Promote `card` into `ContentTypes`; one card component with two placements (inline, pinned above the composer); the answer behind `answerDecision`; the settle becomes a part patch. Delete `LetibotCard.tsx`; the dock reads parts. | The DOM spec's card rows; `14-card-dock`, `20-secret-cards`; the value card still keeps the value out of every store (its existing assertion). Reflow: the dock rows. | The dock is the most-used remote surface. Land with the dock's behaviour tests unchanged and expect a follow-up fix commit, not a big-bang. |
| P5 | **One notice.** `NOTICE` part; `ErrorMessage` becomes its error skin; `_Stopped._` becomes a notice. Delete `LetibotNotice.tsx`. | `19-stop-and-notices`, `27-silent-errors`; the DOM spec's notice row. | Low. |
| P6 | **Media becomes attachments.** A media item is a `TAttachment` with a head-hosted id resolved by a fork route; delete `Letibot/Media/*`, keep the resolver. The gallery, the preview dialog and the download row come with it. | `07-images` gains a remote case; the DOM spec's media row; the resolver's auth tests (a user may not read another's head bytes). Reflow: the media rows. | The resolver is the only new privileged path in the plan; it needs the same key discipline as every other head call. |
| P7 | **One diff, one file summary.** `DiffView` absorbs the fold at twelve lines, copy-as-`git diff` and the not-applied note; `FileAuthoringCall` renders `PartMetadata.edits`; `WorkspaceChanges` renders `changedFiles`. Delete `DiffCard.tsx` and `FilesCard.tsx`. | `30-diff-cards`, `31-refused-turn`; the DOM spec's diff rows; `DiffView`'s own unit tests extended to the fold and the copy. Reflow: the diff rows move to the shared id. | The diff card has the most careful a11y and phone work in it; that work moves with it, and the reflow baseline is the check that it did. |
| P8 | **Verbosity becomes part metadata.** `payloadRef`, `truncated`, `bytes` on the part; `ToolPayload` becomes the panel's own `Load full` inside `packages/chat`, so a native truncated output gets it too. | The DOM spec's payload row for both kinds; rc-31's `31-tool-payloads` assertions kept, retargeted at the shared component. | Low, but it touches `ToolCall`'s panel, which every tool row in the product uses. |
| P9 | **The approval union.** One component for native `ToolApproval` and a permission card: `approve`, `reject`, `edit`, `respond`, and the new masked `value` decision; "always" when the callee can grant. Native gains the value entry; the remote card gains argument editing where the head can take it. | `14-card-dock`, `20-secret-cards`, the native approval specs; the DOM spec's approval row for both kinds. | The deepest behavioural package: it changes what a person can answer, not only how it looks. Needs the operator's call on Q3 and Q4 first. |
| P10 | **The leftovers.** The waiting-state row shared by both kinds instead of a remote-only status chip; the nothing-to-say line as a native behaviour; the card presence (island, badge, tab title) reading parts; the nine `endpoint === 'letibot'` checks replaced by `isLetibotEndpoint`, which is the one that also honours a paired endpoint under another name. | `21-phone-header`, `25-model-mode-status`, the badge and island specs; a regression test that a paired endpoint under another name behaves the same. | Low, and it is the package that removes the class of bug where a paired remote chat silently loses a feature. |

P1 to P3 stop the user-visible damage (copy, export, read-aloud, raw JSON in a transcript) and are
worth landing as a set. P4 to P8 are mechanical and independent of each other once P2 is in. P9 is
the one that needs a decision first.

### 3.8 Interaction with the in-flight branches

| Branch | What it does | How it meets this plan |
|---|---|---|
| rc-31 = `chips-2` + `tool-payloads` + `drawers` (+ the media and rooms surfaces already merged in it) | Session chips that really switch and report a refusal in the head's words; tool rows that expand to the call's arguments and output with `Load full`; a session drawer with subagents and the board; media under tool rows; rooms as a panel in the chat. | **Land rc-31 first.** It is user-visible value and it is the last branch that grows the code this plan deletes. `tool-payloads` is then re-expressed by P8 (its `infoBody` prop on `ToolCall` is exactly the seam P8 widens), and `Media/*` by P6. `chips-2` and the drawer are additions the plan keeps, so they only conflict with P10's endpoint-check cleanup, which is mechanical. The `letibot.ts` data-provider file grows in every one of them, which is the merge pain P1 shrinks. |
| `tool-media` | Media under a tool row, read by id from the head. | Already merged into rc-31's tree; P6 replaces its components and keeps its route. Do not extend it further — new media kinds should be added as attachments after P6. |
| `r720-tool-names` | Every surface names a tool by its label, including the letibot fence row and the approval panel. | **Land before P2.** It is the label chain this plan unifies; once both sides read `getToolDisplayLabel`, the fence-row site it touched disappears rather than being re-done. |
| `rooms` | The box's rooms as a panel in the chat; the operator speaks into them as themselves. | No conflict: it is an addition. It edits `packages/chat/src/components/messages/ContentRender.tsx`, which is also where P10's waiting-state row lives; whichever lands second rebases a three-line hunk. |
| `r721-new-chat-floor` | Sidebar ranking for a new chat. | No overlap. |
| `r727-parity` | No commits yet off this tip. | The natural home for the **DOM-comparison spec written first, against today's code, `fixme`d where it fails** — it records the gap and becomes P2's acceptance test. If it is not re-titled, P1 opens with the same spec. |
| `r726-background-priority` | No commits yet off this tip. | Orthogonal to rendering. |
| `reflow-gate` | The reflow baseline machinery and its recorded rows. | Every package here re-runs it. Its rows change names in P2, P4, P7 and P8: each of those commits says in its message which rows moved and why, which is what the baseline file exists for. |

The order to land, in one line: **rc-31 and `r720-tool-names` first, then P1, P2, P3 as a set, then
P4 to P8 in any order, P9 after the operator's call, P10 last.**

## 4. Open questions

Each has the default this plan assumes if nobody answers. Blocking ones say which package they stop.

**Q1. Map the fences in the fork, or ask head-api for a typed stream?** *(blocks P1)*
A typed stream is the cleaner contract and eventually the right one, but it is a cross-repo change
with both sides versioned while old heads still write fences.
**Default: map in the fork** (3.3, option A). The mapping table is identical either way, so a later
head change is a transport swap under a mapper that already exists.

**Q2. Is `message.text` prose-only for a remote message?** *(blocks P2)*
This is what fixes copy, export, read-aloud and search at once, and it means anything reading a
remote message's text outside the transcript stops receiving the contract. Nothing in the fork is
known to want the contract there, but the head's own history is rebuilt from stored messages, so this
must be confirmed before it is true.
**Default: prose only**, with the parts as the contract. If something does need the old shape, it
gets a projection function rather than the raw text.

**Q3. Does native get the pinned card placement, or does the remote chat lose the dock?**
*(blocks P4 and P9, and it is the biggest single decision in the plan)*
The dock is the remote side's best-loved feature and native has nothing like it: a decision that is
waiting, in a chat you are not looking at, with a count on the sidebar. The alternative is that a
remote card moves into the transcript and native keeps its inline approval panel — one component, and
the remote side loses something.
**Default: native gains the pinned placement.** A decision that is unanswered and scrolled out of
view pins above the composer in either kind of chat; the dock stops being a remote-only surface and
becomes a placement of the shared card. The sidebar badge, the island and the tab title then count
native decisions too.
**Decided (operator, 2026-12-23): yes - native gains the pinned cards, and the tooling with them:
a native chat must be able to ask the person too.** So P4 also covers: a native agent's
`ask_user_question` call and a native tool approval each raise the same card, pinned while
unanswered, counted by the sidebar badge, the island and the tab title, and pushed as a
notification like a remote card; the ask tool is on for every agent by default; answering resumes
the run. The other questions go ahead on their defaults unless the operator says otherwise.

**Q4. The masked value answer, in a native approval: kept nowhere?** *(blocks P9)*
The remote value card sends a password or a `sudo` phrase once and writes it to no store at all.
Native's `respond` and `edit` decisions persist their text into the run, where it lands in history and
in any export.
**Default: keep the rule, and give native the masked decision with it** — a `value` decision is never
written into a part, into history, into the query cache or into a log. If native should persist
instead, then the remote rule weakens, and that is a decision to say out loud rather than drift into.

**Q5. One waiting row for both kinds of chat, or nothing above the turn?**
Today only a remote chat carries a `Running / Waiting on you / Done` line. A paused native run says
nothing at the message level.
**Default: one small shared row**, drawn by both kinds when a run is paused or a decision is open, and
nothing otherwise. It is the remote habit worth keeping, in native's shape.

**Q6. Shared remote chats: back into the live follow stream?**
A remote chat is excluded from it (S9). The exclusion was safe when a remote turn was opaque text with
fences; once both kinds are parts, following is the same problem in both.
**Default: stay out until P4 lands, then include.** The parts are what make following worth trusting.

**Q7. Editing an assistant turn on a remote chat.**
Nothing gates it today, so an edit re-prompts the session with text the session never received, and
the person has no way to know that.
**Default: keep editing a user turn; make an assistant edit a new prompt, labelled as one.** A remote
session cannot be rewound, and the UI should not imply it can.

**Q8. Do the shared components really change native agent chats in this cycle?**
`DiffView` gaining a fold, `ToolCall` gaining `Load full`, the approval panel gaining a value field and
a pinned placement — all of these are visible to every user of a native chat, not only to remote
chats. The alternative is to stage the native-facing half and ship only the remote half first.
**Default: land them as real native changes.** A union that never reaches native is a second UI with a
shared file name, which is the thing this plan exists to end. The reflow gate and the DOM spec are what
make the native half safe.

**Q9. How upstream-shaped does the union have to stay?**
Nothing letibot-named would live in `packages/chat`, `packages/data-provider`'s part types, or the
native tool registry; the word stays in `api/server/routes/letibot.js`, `packages/api/src/letibot/`,
and the addition components. That constraint also settles the name bridge: the mapper translates at
the boundary rather than the native registry learning the head's names.
**Default: keep it upstream-shaped**, with the one exception that the `NOTICE` level vocabulary and the
`payloadRef` shape have to be agreed as generic words, not as a head dialect.

**Q10. Does rc-31 land before this starts?**
It is the last branch that grows the code this plan deletes, and every one of its branches edits
`packages/data-provider/src/letibot.ts`, which P1 shrinks.
**Default: rc-31 and `r720-tool-names` land first; P1 is written in parallel** because nothing consumes
the mapper until P2.

## What this plan does not cover

- Anything the head itself should change, beyond the optional typed stream in Q1.
- The head-api routes' contract: they stay as they are, and the additions keep calling them.
- Sessions, personas, rooms, pairing, sharing and the sidebar: additions, not render paths.
- A migration script for old conversations, which Q3 defers until the read cost is measured.
