# R720 — the raw tool id on screen (branch `r720-tool-names`)

Goal: a tool's raw id (`brave_web_search`, or the MCP id `brave_web_search_mcp_brave-search`)
must never be the visible label. Raw id is allowed only in a tooltip (`title`) or in an
expanded technical slot.

## How the label is meant to resolve

`packages/chat/src/core/parts/toolLabels.ts` → `getToolDisplayLabel(raw, localize, knownServers, titles)`:
server-advertised title → server title → native friendlyKey → `KNOWN_TOOL_LABELS[toolName]`
(`brave_web_search` → `Web Search`) → humanized tool half. Anything that renders a tool name
WITHOUT this helper is a candidate bug. `parseToolName().toolName` is the raw half — rendering it
directly bypasses `KNOWN_TOOL_LABELS`.

## Surfaces measured (one rendered assertion each)

| surface | file:line | verdict |
|---|---|---|
| chat tool row, MCP id and bare id | `packages/chat/src/components/parts/ToolCall.tsx:158` | GREEN (already labels) |
| 'via server' subtitle | `ToolCall.tsx:~360` via `getServerDisplayName` | GREEN |
| group summary | `client/.../ToolCallGroup.tsx:230` | GREEN |
| tool-limit notice | `packages/chat/src/components/parts/ToolCallLimitNotice.tsx` | no tool name rendered |
| copy text | no copy path renders a tool name (`ToolCall.tsx`, `ToolCallInfo.tsx` have no copy of the name) | n/a |
| subagent ticker badge | `packages/chat/src/components/parts/SubagentCall.tsx:601-614` (`ToolIdentifier` → `ToolNameBadge name={parsed.toolName}`) | **RED — raw id is the badge text** |
| trace ledger title | `client/src/components/Chat/Trace/present.ts:58` (`title: parsed.toolName`) | **RED — raw id is the row title** |
| pending tool approval title | `packages/chat/src/components/approval/Review.tsx:57` (`return preview.toolName`) | **RED** |
| context-usage breakdown rows | `packages/chat/src/components/composer/usage/Breakdown.tsx:534` (`label={tool.name}`) | **RED** |
| MCP app view header | `client/src/components/MCPUIResource/MCPAppViews.tsx:180` (`{app.toolName}`) | **RED** |
| letibot fence row | `client/src/components/Chat/Messages/Content/LetibotMessage.tsx:35` | labels from the id; the fence's own `label` is not parsed at all (`packages/data-provider/src/letibot.ts:238-254`) — prefer it when present |
| expanded tool detail | `client/.../ToolCallInfo.tsx:117` `<code>{name}</code>` | ALLOWED (technical detail slot) |

## Deliberately left raw (identity is the object of the decision)

- `client/src/hooks/MCP/approval.tsx:119` — the MCP-app confirm dialog shows `server / tool` next to the
  exact arguments about to run. Naming the call precisely is the point of that prompt.
- `client/src/components/Responses/OAuth.tsx:103` — "Authorize {tool}" for an OAuth prompt; the id names
  which server's authorization is being granted.
- `client/src/components/SidePanel/Agents/Tools/ToolCard.tsx:138` — the picker toggles the tool itself.

## Running the JS suite on a build box

`node` is not on PATH and this worktree has no `node_modules`. Copy the built workspace `dist/`
dirs once (`packages/{chat,client,data-provider}/dist`, gitignored) from `~/librechat-fork-drawers`
(identical `package-lock.json`), then run jest against that worktree's `node_modules` read-only:

```
M="-v $HOME/librechat-fork-r720:/work"
for p in "" client packages/api packages/chat packages/client packages/data-provider \
         packages/data-schemas packages/model-viewer packages/channel-gateway; do
  M="$M -v $HOME/librechat-fork-drawers/$p/node_modules:/work/$p/node_modules:ro"
done
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp $M -w /work/packages/chat \
  node:24-bookworm /work/node_modules/.bin/jest <spec> --ci --maxWorkers=2
```

`packages/client/dist` is the built `@librechat/client` the chat package resolves; a source change
in `packages/client` or `packages/data-provider` needs that package rebuilt in the container before
a test sees it.
