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
| subagent ticker badge | `packages/chat/src/components/parts/SubagentCall.tsx` (`ToolIdentifier` → `ToolNameBadge`) | FIXED — badge shows the label, id in `title` |
| trace ledger title | `client/src/components/Chat/Trace/present.ts` (`presentTool`) | FIXED — `title` is the label, `technicalName` keeps the recorded name |
| pending tool approval title | `packages/chat/src/components/approval/Review.tsx` (`previewTitle`) | FIXED — heading is the label, `h3 title` the id |
| Responses review heading | `client/src/components/Responses/Review.tsx:209` (`<h2>{request.name}</h2>`) | FIXED — heading is the label, `title` the id |
| context-usage breakdown rows | `packages/chat/src/components/composer/usage/Breakdown.tsx:534` (`label={tool.name}`) | left raw — a diagnostics disclosure, and labelling it breaks 8 name assertions in `Breakdown.spec.tsx` |
| MCP app view header | `client/src/components/MCPUIResource/MCPAppViews.tsx:183` | FIXED — label shown, id in `title` |
| letibot fence row | `client/src/components/Chat/Messages/Content/LetibotMessage.tsx:37` | FIXED — the fence's own `label` (new field in `packages/data-provider/src/letibot.ts`) wins, else the label from the id |
| expanded tool detail | `client/.../ToolCallInfo.tsx:117` `<code>{name}</code>` | ALLOWED (technical detail slot) |

## Deliberately left raw (identity is the object of the decision)

- `packages/chat/src/components/composer/usage/Breakdown.tsx:246,534` — the context-usage "By tool"
  rows and the largest-tool insight are a diagnostics disclosure under the composer: the raw id is
  what a person pastes into a bug report. `Breakdown.spec.tsx` also asserts the row names
  (`alpha`, `beta`, …) in 8 places, so labelling them is its own decision, not this branch's.
- `client/src/hooks/MCP/approval.tsx:119` — the MCP-app confirm dialog shows `server / tool` next to the
  exact arguments about to run. Naming the call precisely is the point of that prompt.
- `client/src/components/Responses/OAuth.tsx:103` — "Authorize {tool}" for an OAuth prompt; the id names
  which server's authorization is being granted.
- `client/src/components/SidePanel/Agents/Tools/ToolCard.tsx:138` — the picker toggles the tool itself.

## Running the JS suite on this box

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

## Typechecking in this worktree

`tsdown` does not emit declarations for `librechat-data-provider`; its `package.json` points
`types` at `dist/types/index.d.ts`, which only `packages/data-provider`'s own build produces
(`clean && tsdown && tsc -p tsconfig.build.json`). A copied `dist` without `types/` makes
`client` and `packages/chat` typecheck report 10252 and 815 errors, all of them the missing
declarations. `npm run build:data-provider` (and `build:model-viewer`, whose `@letibot/model-viewer`
types the STL viewer imports) fixes it. With those built:

- `client` — 5 errors, byte-identical to the untouched `~/librechat-fork-drawers` worktree
  (`packages/data-provider/src/types/agents.ts`, `packages/data-provider/src/utils.ts`).
- `packages/chat` — 4 errors, also identical to drawers (`src/core/__tests__/sender.spec.ts`,
  `EModelEndpoint` has no `letibot`/`head`/`together`).

So the baseline for a client/chat typecheck on this box is 5 + 4, not zero.

## Staging

`e2e/specs/staging/37-tool-name-labels.spec.ts`: the mock's `/_mock/head/tool` fence carries
`brave_web_search`, message `1` answers with the fence and no card, and the spec asserts the row
says `Web Search`, that no `body` text says `brave_web_search`, and — since the tool-payloads merge
gave the letibot row a payload panel as its expanded body — that the panel carries the call's
output and still no raw id on screen. A second row seeds `label:` and asserts the fence's own
wording wins.

Run on its own stack (3430/3431, project `librechat-staging-r720`, state
`~/.local/state/librechat-staging-r720`, shots in `~/parity-shots/r720/raw`):

```
STAGING_PROJECT=librechat-staging-r720 STAGING_PORT=3430 STAGING_MOCK_PORT=3431 \
STAGING_STATE=$HOME/.local/state/librechat-staging-r720 \
E2E_SHOTS_DIR=$HOME/parity-shots/r720/raw \
e2e/staging/run.sh v0.8.9-30-r720 37-tool-name-labels
```

Ports 3410/3411 and 3420/3421 were taken by the `r717` and `rooms` stacks on this box.
The image is `local/librechat-artifactd:v0.8.9-30-r720`, built with
`docker build -f Dockerfile --build-arg BUILD_COMMIT/BUILD_BRANCH/BUILD_DATE` (no wrapper script on
this box; `~/bin/artifactd` is the unrelated artifact host). The frontend build takes 4 min of the
6 min total, and the lazy-chunk-guard passes.

### What the run said

On image `c07461be4d3f` (`BUILD_COMMIT` = the branch tip): **2 passed**. The collapsed row reads
`Web Search: letibot harness · ok`, no text on the page — transcript, composer, dock — contains
`brave_web_search`, and the expanded detail's `code` still shows the id. (On rc-31 the expanded
body of a letibot row is `ToolPayload`, not the host's detail header, so the raw id is on screen
nowhere at all — R720 allows the id in a technical slot, it does not require one.)

The reflow rows were re-run with the same stack (`… run.sh v0.8.9-30-r720 90-reflow -g tool-row`,
32 cells): **unchanged from `REFLOW-BASELINE.md`**, cell for cell and reason for reason —
`fail: taps` at 320x640, 375x667 and 390x844 for both `tool-row-collapsed` and
`tool-row-expanded`, pass from 768 up, with the same five distinct short-tap lines. The baseline
needs no edit, because the letibot row already rendered the label (`Read: <target>`) before this
branch: only the fence's own `label` is new text on that surface, and the reflow fence has none.

## Where the suites stand at the tip

- `packages/chat`: 242 suites / 3835 tests, all pass.
- `client` over `src/components/Chat src/components/Responses src/components/MCPUIResource
  src/components/Share`: 196 suites, 3011 tests, 3 failed — all three are
  `src/components/Chat/Messages/Content/__tests__/SearchContent.spec.tsx` ("No QueryClient set",
  from `FallbackSwitchActions` calling `useGetStartupConfig`). Pre-existing: both files are
  md5-identical to the untouched drawers worktree and the same three fail there.
- `client` typecheck 5 errors, `packages/chat` typecheck 4 — the baseline above, unchanged by
  this branch.
- `prettier --check` clean on every changed file; `eslint` exit 0 on them.




