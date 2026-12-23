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
