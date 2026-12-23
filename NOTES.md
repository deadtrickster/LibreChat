# R723-LC — a session is interactive only while a person is looking at it

Worktree `~/librechat-fork-r723lc`, branch `r723-lc-visibility`, cut off rc-30 tip `6129a0eaf6`.
**Nothing is implemented yet**: the branch holds only this note. The first session spent its time on
orientation and stopped for the coordinator box's hardware swap before any edit landed.

*Drop this file before the branch lands.*

## The task (as briefed)

The letibot side (landing in the letibot repo now, protocol 95) adds to head-api:

- `POST /v1/sessions/<model>/visibility` with `{"visible": true|false}` → `200 {"visible":…}`;
  `{}` → `400 no_visible`. Owner-only, the same head identity as the chat's completions.
- `GET /v1/sessions/<model>/status` gains
  `"priority":{"set":"interactive"|"background"|"auto","effective":"interactive"|"batch"|null}`
  (`effective` is null under `auto`).
- `/priority interactive|background|auto` is a chat verb — the same verb route as the other slash
  verbs (`POST /sessions/<model>/verb` with `{"line":"/priority background"}`).

Daemon rule: interactive while a head reports visible, plus a 120 s grace after the last positive
sign (a `visible:true` report or a typed prompt); hidden or silent → batch; the per-session
`/priority` word beats everything.

Build in the fork:

1. **Client visibility report** — on a letibot chat, report page visibility through an api route
   that forwards to head-api's visibility route: on `visibilitychange` (hidden/visible), on window
   focus/blur, once when the chat opens, and every 60 s while visible so the grace never lapses.
   Never report for a chat that is not open in this tab.
2. **Priority control** in the session's header menu: Auto / Interactive / Background, showing the
   current `set` from the status route, sending the `/priority` verb; the status chip shows the word
   when it is not auto.
3. **The staging mock** learns the visibility route and the status `priority` key.

Tests: unit tests for the ping logic (hidden→false, visible→true, 60 s refresh, no ping when the
chat is not letibot) and the menu; a staging spec that toggles document visibility and checks the
mock received the reports, and sets priority from the menu; reflow rows for the menu at
320..1920 + 844x390, light/dark, sheets `~/parity-shots/r723lc`, looked at by a human.

Rules: never push, never touch `~/librechat-fork-31` (rc-31 integration) or `~/librechat`; the fork
is PUBLIC: a banned-string scan over every commit's diff must come back with **zero** hits, over the
two given names in both scripts, the two surnames, the vendor word, any RFC1918 address, and the two
host-name patterns the brief spells out (author lines excepted). So none of those strings may appear
in any file body, including this note — read the list from the brief, not from here. Commit with
`--author` set to the identity in the task brief, no trailers, message via a file
(`git commit --author="…" -F /tmp/msg.txt`).

Scan a commit before moving on:
`git show <sha> | grep -inE "<the brief's pattern>" | head` and count the lines that are not the
author line.

## Where each piece goes (read before writing)

| piece | file | note |
| --- | --- | --- |
| browser-facing types | `packages/data-provider/src/letibot.ts` | `LetibotSessionStatus` ~584, `LetibotStatusResponse` ~624, `LETIBOT_MODES` + `letibotModeLabel` ~640 (the pattern for a word list + label), `LetibotVerbPayload` 552 |
| the head-api calls | `packages/api/src/letibot/models.ts` | `resolveSession`/`sessionUrl(target, route)` 79-97, `parseLetibotStatus` 144, `fetchLetibotStatus` 253, `setLetibotMode` 220 (202/consent pattern) |
| | `packages/api/src/letibot/session.ts` | the other session half: `sessionUrl(baseURL, model, route)` 75, `parseStatus` 63, `fetchLetibotSessionStatus` 132, `interruptLetibotSession` 82 (short 5 s timeout for a waited call) |
| | `packages/api/src/letibot/head.ts` | `resolveHeadTarget` (user's stored key, `no_user_key`), `headCall(deps, key, url, {method, body}, timeoutMs)`, `headError` |
| | `packages/api/src/letibot/verbs.ts` | `runLetibotVerb(deps, {endpoint, model, line})` → `{verb, ok, text}`; a refusal is `{status, code, message}` |
| browser routes | `api/server/routes/letibot.js` | `sessionRequest(req)` ~548, `sessionAnswer` ~559, `headFailure` 329, the `/models` `/model` `/mode` `/status` block 569-607, `/verbs` `/verb` 675-708. Registered at `/api/letibot` in `api/server/routes/index.js` |
| client data layer | `client/src/data-provider/Letibot/session.ts` | url builders + `useLetibotStatusQuery` (15 s poll, `refetchIntervalInBackground:false`), `letibotStatusKey(endpoint, model)` |
| | `client/src/data-provider/Letibot/verbs.ts` | `useRunLetibotVerbMutation()`, `verbCommandLine(verb, args)` |
| the header | `client/src/components/Chat/Header.tsx:129` | mounts `<LetibotSessionChips endpoint model conversationId isSubmitting isSmallScreen/>`; the Header is mounted only for the chat open in this tab — the natural place for the visibility reporter |
| the chips + session menu | `client/src/components/Letibot/SessionChips.tsx` | `MenuHeading`/`heading(id,text)` 39-53, `modelRow` 56, `modeMenuItems` 161 (radio rows: `ariaRole:'menuitemradio'`, `ariaChecked`, id `letibot-mode-<id>`), `useSessionControls` 177, `ChipButton` (forwardRef, `max-w-44 min-w-0`) 296, `SessionChips` 358 — desktop = two chips, `isSmallScreen` = ONE overflow `letibot-session-menu` whose items are `[...models, {separate:true}, ...modes]` |
| the overflow menu | `client/src/components/Chat/Menus/HeaderMenu.tsx` | `useLetibotVerbOverflow({endpoint, model})` 67, `pushGroup(...items)` 87, items are `t.MenuItemProps`. NOTE: HeaderMenu's own button is `className={isSmallScreen ? undefined : 'hidden'}` at `Header.tsx:184` — it is a phone surface, so a control put only there is unreachable on desktop |
| the status bar | `client/src/components/Letibot/StatusBar.tsx` | the strip above the composer, testids `letibot-status-llm/-context/-notice`, gates the context text on `window > 0 \|\| resident > 0` |
| the mock | `e2e/staging/mock/server.py` | `session_route(path)` 714 splits `/head/v1/sessions/<model>/<tail>`; GET tail `models`/`status` 1338-1345; POST tail `model`/`mode` 1494-1525; `head_status(model)` 819 (shaped keys vs read-from-session keys via `SESSION_SHAPED`); `session_run(model)` 700 = `{llm, mode, status}` under `SESSION_LOCK`; `head_verb_run(model, line)` 181 (`HEAD_ALLOWED_VERBS` from the fixture, `HEAD_DENIED_VERBS`, `HEAD_VERB_REPLIES`); `/_mock/head/reset` 1621; `/_mock/head/state` 1298; `LOG` deque 45 (`GET /_log` rows `{method, path, body, t}`); `head_model(encoded)` 1372 answers 404 for a seat not in `HEAD_MODELS` |
| mock verb fixture | `e2e/staging/mock/fixtures/head_api/verbs-list.json` | head-api's golden; it does NOT list `priority` yet. `e2e/staging/mock/test_verb_shape.py` compares the mock's answers with these bytes and asserts `words[:4] == [compact, rename, archive, close]` and `not (words & HEAD_DENIED_VERBS)` |
| staging specs | `e2e/specs/staging/` | helpers: `open(browser, who, {viewport})`, `openChat`, `send`, `waitForAnswer`, `conversationId(page)`, `close`. `25-model-mode-status.spec.ts` is the closest model: it stores the letibot key with `api.put('/api/keys', {name:'letibot', value: JSON.stringify({apiKey:'e2e-token'})})`, opens `/c/new?endpoint=letibot&model=<seat>`, reads `/_log` for `POST /head/v1/sessions/<seat>/…`, and shoots to `E2E_SHOTS_DIR`. New spec number: 33 (`32-background-priority.spec.ts` is r726's) |
| reflow | `e2e/specs/staging/90-reflow.spec.ts` + `reflow.ts` | `VIEWPORTS` 150 already lists 320x640, 375x667, 390x844, 768x1024, 1024x768, 1440x900, 1920x1080, 844x390; `THEMES` light/dark; `FEATURES` = `{id, chat, live, cards, arrange, surface, layers, allowEllipsis, focus}`; chats are built once in `beforeAll` into a `Seats` map (`SEATS_FILE` under `E2E_REPORT_DIR`); `chatLayers(page) = [header, island, dock, composer]`. A menu row needs `arrange` to open it and `surface` to be the open popup |

## The words (from the letibot side's own R723 round — do not invent)

- `background` is the **setting** word, `batch` is the **wire** word. `set` ∈
  `auto|interactive|background`; `effective` ∈ `interactive|batch`, and is `null` under `auto`
  (the bridge cannot read the daemon's live reading, so `effective` is only named when the setting
  is explicit).
- A bad argument word (`/priority frontmost`) comes back as `200 {"ok":false,"text":…}`, not a 4xx.
- `/priority` works through `POST …/verb` because the bridge's chat head counts as an operator;
  `/login` is refused.

## Plan the next session should follow (commit each step)

1. **types + packages/api**: `LetibotPrioritySet/Effective`, `LetibotPriority`,
   `LETIBOT_PRIORITY_WORDS`, `LETIBOT_PRIORITY_AUTO`, `LetibotVisibilityPayload/Response` in
   `packages/data-provider/src/letibot.ts`; `priority` on both `LetibotSessionStatus` (optional, so
   an older head-api reads as "not reported") and `LetibotStatusResponse`. In `models.ts`:
   `parseLetibotPriority(value)` (default `{set:'auto', effective:null}`, `effective` kept only when
   it is `interactive`|`batch`) wired into `parseLetibotStatus`, and
   `setLetibotVisibility(deps, {…request, visible})` POSTing `sessions/{model}/visibility` with
   `{visible}` and a short (5 s) timeout. Extend `session.ts`'s `sessionUrl` route union too if the
   call is put there instead — pick ONE home; `models.ts` is where `/status` and `/mode` live and is
   what the route imports.
2. **route**: `router.post('/visibility', requireJwtAuth, configMiddleware, …)` in
   `api/server/routes/letibot.js` — `typeof body.visible !== 'boolean'` →
   `400 {error:{code:'no_visible',message:'visible is required'}}`, else forward with
   `sessionRequest(req)` and answer `{visible}`. Test beside the others:
   `api/server/routes/letibot.visibility.test.js` (copy `letibot.session.test.js`: supertest +
   in-memory Mongo + `fetchMock`, `sessionUrl('visibility')`).
3. **client data layer**: `letibotVisibilityUrl()`, `setLetibotVisibility(payload)` (a plain
   `request.post`, no react-query — a ping owns no cache and its test needs no provider),
   `LETIBOT_VISIBILITY_PING_MS = 60_000`.
4. **the ping**: `client/src/components/Letibot/visibility.ts` —
   `useLetibotVisibilityPing(endpoint, model, active)`, enabled only when
   `endpoint === LETIBOT_ENDPOINT && model`; on mount report `document.visibilityState === 'visible'`,
   on `visibilitychange` the same, on `focus` true / `blur` false, and on a 60 s interval send
   `true` only while the page is visible; dedupe a value that was just sent (the 60 s refresh sends
   regardless); a failed send resets the dedupe ref so the next event retries; clean all listeners on
   unmount. Mounted from `Header.tsx` beside `LetibotSessionChips` (the Header only exists for the
   chat open in this tab). Unit spec
   `client/src/components/Letibot/__tests__/visibility.spec.tsx` with
   `jest.useFakeTimers()`, `Object.defineProperty(document, 'visibilityState', {configurable:true})`
   + `document.dispatchEvent(new Event('visibilitychange'))`, `window.dispatchEvent(new Event('blur'))`,
   advancing 60_000; assert the POST bodies and that a `Mock` endpoint sends nothing.
5. **the menu + chip**: a `useLetibotPriority({endpoint, model})` next to the chips that reads
   `useLetibotStatusQuery(endpoint, model)` (the same query key the status bar uses, so no extra
   poll), and `priorityMenuItems({current, busy, localize, onPick})` — three `menuitemradio` rows
   `letibot-priority-auto|interactive|background`, `ariaChecked` on `set`, each running
   `verbCommandLine('priority', word)` through `useRunLetibotVerbMutation`, then
   `invalidateQueries(letibotStatusKey(endpoint, model))` so the chip re-reads `set`. On desktop add
   a third `ChipButton` `letibot-priority-chip` whose value is the word when `set` is not `auto` and
   the plain `Priority` label when it is (a chip that always claims a word would claim `Auto` the
   daemon never set); on `isSmallScreen` push the same three items into `letibot-session-menu` after
   `modes` — the phone keeps ONE overflow. New en keys in `client/src/locales/en/translation.json`
   (alphabetical among `com_ui_letibot_*`): `com_ui_letibot_priority`, `_priority_auto`,
   `_priority_interactive`, `_priority_background`, `_priority_set` ("Priority set to {{priority}}"),
   `_priority_failed`. Only `en` carries the fork's letibot keys today.
6. **the mock**: a `visibility` tail in `do_POST`'s session block — `visible` must be a boolean else
   `400 {"error":{"code":"no_visible",…}}`, else record `{model, visible, t}` in a `HEAD_VISIBILITY`
   list, answer `{"visible": …}`, expose it in `/_mock/head/state` and clear it in
   `/_mock/head/reset`. `head_status` gains `priority` from a `priority` word on `session_run`
   (default `auto`, `effective` `null` under auto, `interactive`/`batch` when explicit) and a
   `/_mock/head/priority` control route so a spec can seed a `set` value; `/_mock/head/status` may
   shape it the way it shapes `state`. Accept `/priority <word>` in `head_verb_run` (a small
   `HEAD_PRIORITY_WORDS` set with a comment that the golden verbs list predates protocol 95 —
   do NOT hand-edit `verbs-list.json`, `test_verb_shape.py` compares it byte for byte) and answer
   `{"verb":"priority","ok":true,"text":"priority: <word>"}`, `ok:false` for an unknown word.
   Extend `e2e/staging/mock/test_verb_shape.py` (or a new `test_visibility.py`) for the route shapes.
7. **staging spec** `e2e/specs/staging/33-page-visibility.spec.ts`: own session seat
   (`visibility@staging`), reset the mock, store the key, open the chat, then
   `page.evaluate` to redefine `document.visibilityState`/`hidden` + dispatch
   `visibilitychange`, and `window.dispatchEvent(new Event('blur'))`; assert the mock's `/_log` (or
   `/_mock/head/state`) received `{visible:true}` on open, `false` on hide, `true` again on show, and
   that a non-letibot chat sends nothing; then open the session menu, pick Background, and assert
   `POST /head/v1/sessions/<seat>/verb` carried `line: "/priority background"` and the chip reads it
   back. Note the mock's `/_log` is one log for the whole run: count from a mark
   (`mark = Math.max(...rows.map(r => r.t))` read after setup, then filter `r.t > mark`).
8. **reflow**: add a `priority-menu` row to `90-reflow.spec.ts`'s `FEATURES` (a letibot chat,
   `arrange` opens the chip on desktop and `letibot-session-menu` under 768 — the HeaderMenu button
   itself is `hidden` on desktop, so measure the surface that is actually reachable at each width),
   `surface` the open popup, `layers: chatLayers`. Run only that row
   (`… reflow.sh <tag> r723lc --grep priority-menu`-style filter; `e2e/staging/run.sh <tag> [playwright args]`
   passes them through) and LOOK at the sheets.

## How to run anything on this box

No node on the host. Copy `~/r726-run.sh` → `~/r723lc-run.sh`, set `work=$HOME/librechat-fork-r723lc`
and keep `nm=$HOME/librechat-fork-30` (that tree has `node_modules` and built `dist`). The mount list
MUST include `api/node_modules` as well as `node_modules`, `client/node_modules` and each
`packages/*/node_modules`; without `api/node_modules` all 349 `api` suites fail to load
(`winston-daily-rotate-file`). Mounts are `:ro`; `dist/` is not mounted, so
`npm run build:packages` writes into this worktree.

- Client jest needs `npm run build:packages` once in the worktree first, and must run with
  `cd /app/client` (`babel-plugin-root-import` resolves `~/` against the cwd):
  `~/r723lc-run.sh "npm run build:packages && cd client && npx jest src/components/Letibot --ci --maxWorkers=1"`.
- `api/` suites read `packages/api/dist`, so rebuild after a `packages/api/src` change.
- Typecheck baseline on this box is NOT zero: rc-30 measures 46 errors across the workspace
  (`turnRefusalFamily` key), 5 in `client` (`packages/data-provider/src/types/agents.ts`,
  `packages/data-provider/src/utils.ts`) and 4 in `packages/chat`
  (`core/__tests__/sender.spec.ts`). A branch is clean when its list equals those, plus nothing.
  A copied `dist` without `types/` fakes 10252 errors — run `build:data-provider` +
  `build:model-viewer` first.
- Known reds at rc-30 tip, not a branch's: `client/src/locales/Translation.spec.ts`
  (`com_endpoint_unavailable_pick` has no `_one`) and `NoticeLine.test.tsx` (error/info icon ×2),
  and `packages/api`'s `skills/__tests__/deployment.test.ts` (1 of 27266).
- Image: `docker build -f Dockerfile -t local/librechat-artifactd:v0.8.9-30-r723lc --build-arg
  BUILD_COMMIT=$(git rev-parse HEAD) --build-arg BUILD_BRANCH=r723-lc-visibility --build-arg
  BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ) .` (~6 min from a warm cache).
- Staging: `e2e/staging/run.sh <tag> [playwright args]` needs its OWN `STAGING_PROJECT`,
  `STAGING_PORT`, `STAGING_MOCK_PORT` and `STAGING_STATE` — 3410/3411 and 3420/3421 are taken by
  `librechat-staging-r717` and `librechat-staging-rooms`; check `docker ps` first.
  `lib.sh` sources `~/.config/librechat-staging/env` before its defaults, so an exported var wins.
  `down.sh` does NOT reset a custom `STAGING_STATE` — a real reset is `rm -rf "$STAGING_STATE"`.
  Reflow helper: `~/r-rc30/reflow.sh <tag> <run>` (it points at `~/librechat-fork-30`; copy it and
  point `work=` at this worktree, shots to `~/parity-shots/r723lc`).
- `npx prettier --write` is for the source files you touched only — it damages `LETIBOT.md`
  (markdown reflow, yaml alignment) hundreds of lines away. `npm run static-checks` fails Import
  sorting on any file whose import block you touched; fix with `npm run sort-imports -- <files>`,
  and it checks the STAGED diff, so in the container mount the gitdir at its own absolute path
  (`-v /home/dead/librechat-fork/.git:/home/dead/librechat-fork/.git:ro`).
- eslint on this fork: `i18next/no-literal-string` (visible JSX text must go through `localize()`),
  `shadcn/no-restyle` (no `gap-*` on `<Button>`; use `ms-1.5` on the trailing icon),
  `design/disabled-recipe`, `no-nested-ternary`.
- `Ariakit.MenuButton render={<X/>}` passes a ref: a chip must be `React.forwardRef`.
- react-query here is v4: a mutation's pending flag is `isLoading`, not `isPending`.
- `request.get`/`request.post` take NO type argument (`TS2558`); annotate the awaited value.

## The code drafted before the cut (it never landed: the worktree came back clean)

Worth pasting in rather than re-deriving. Types go in `packages/data-provider/src/letibot.ts`,
replacing the `LetibotSessionState` line and the `LetibotSessionStatus` block, and the
`LetibotStatusResponse` block:

```ts
export type LetibotSessionState = 'running' | 'asking' | 'idle';

/**
 * What a session's place in the queue is set to. `auto` is the daemon's own rule — the session is
 * interactive only while a head reports a person looking at it — and the other two words are a
 * person overriding that rule for this session.
 */
export type LetibotPrioritySet = 'auto' | 'interactive' | 'background';

/**
 * What the session's model calls are scheduled as. `batch` is the wire word for a session nobody
 * is looking at, where `background` is the word the setting takes.
 */
export type LetibotPriorityEffective = 'interactive' | 'batch';

/** The words `/priority` takes, in the order a menu lists them. */
export const LETIBOT_PRIORITY_WORDS: readonly LetibotPrioritySet[] = [
  'auto',
  'interactive',
  'background',
];

/**
 * head-api's `priority` row: the word the session was set to, and what its calls are scheduled as
 * right now. `effective` is null under `auto`, where the answer is a reading of who is looking.
 */
export type LetibotPriority = {
  set: LetibotPrioritySet;
  effective: LetibotPriorityEffective | null;
};

/** What a session no person has touched runs as. */
export const LETIBOT_PRIORITY_AUTO: LetibotPriority = { set: 'auto', effective: null };

/** What a chat reports about its own page: whether a person has it open and in sight. */
export type LetibotVisibilityPayload = { endpoint: string; model: string; visible: boolean };

/** head-api's answer, the same word back. */
export type LetibotVisibilityResponse = { visible: boolean };

/** The session as head-api reports it: its state and the latest notice still unresolved. */
export type LetibotSessionStatus = {
  model: string;
  llm: string;
  state: LetibotSessionState;
  notice: LetibotNotice | null;
  context_tokens: number;
  context_window: number;
  /** Absent from a head-api older than the priority route: nothing shown, nothing assumed. */
  priority?: LetibotPriority | null;
};
```

and, in the same file, `LetibotStatusResponse` gains one field after `context_window`:

```ts
  /** What the session is set to and scheduled as, or null when its head-api does not report it. */
  priority: LetibotPriority | null;
```

In `packages/api/src/letibot/models.ts`: import `LetibotPriority`,
add `LetibotVisibilityRequest` / `LetibotVisibilityResult`, a short timeout constant, the parser,
and wire it into `parseLetibotStatus` (`priority: parseLetibotPriority(row.priority)`):

```ts
/** A visibility report is a background ping: a hung head must not hold it open. */
export const LETIBOT_VISIBILITY_TIMEOUT_MS = 5_000;

/** The `priority` row, with its gaps filled: an unset session is `auto` with nothing to claim. */
export function parseLetibotPriority(value: unknown): LetibotPriority {
  const row = rowOf(value);
  const set = row.set === 'interactive' || row.set === 'background' ? row.set : 'auto';
  const effective = row.effective === 'interactive' || row.effective === 'batch'
    ? row.effective
    : null;
  // `auto` is the rule, not a claim: whatever came beside it reads as nothing.
  return { set, effective: set === 'auto' ? null : effective };
}

export interface LetibotVisibilityRequest extends LetibotCardsRequest {
  visible: boolean;
}

export type LetibotVisibilityResult = { ok: true; visible: boolean } | Failure;

/**
 * Tell the session whether a person has this chat in sight. head-api keeps a session interactive
 * while a head reports it visible, plus a grace after the last positive sign; a report of `false`
 * is the person leaving, and it is what drops the session to the back of the queue.
 */
export async function setLetibotVisibility(
  deps: LetibotHeadDeps,
  request: LetibotVisibilityRequest,
): Promise<LetibotVisibilityResult> {
  const target = await resolveSession(deps, request);
  if (!target.ok) {
    return target;
  }
  const answer = await headCall(
    deps,
    target.apiKey,
    sessionUrl(target, 'visibility'),
    { method: 'POST', body: { visible: request.visible } },
    LETIBOT_VISIBILITY_TIMEOUT_MS,
  );
  if (answer === null) {
    return UNREACHABLE;
  }
  if (answer.status !== 200) {
    return refused(answer, 'letibot head-api could not record whether the chat is in sight');
  }
  const row = rowOf(answer.data);
  return { ok: true, visible: row.visible === undefined ? request.visible : row.visible === true };
}
```
