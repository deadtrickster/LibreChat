# One render path for native chats and remote-controlled chats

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
| Shared chats | Participants follow each other's generations. | Excluded from the live stream (S9), though the transcript renders. | Decide once (Q5). |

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
