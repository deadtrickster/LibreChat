# Reflow baseline: `v0.8.9-26`

From `90-reflow.spec.ts` with the checks of `reflow.ts`. A cell is the theme's result at
that viewport: `pass`, or `fail` with the checks that failed. `error` is a test that did
not reach its checks (a surface that did not appear, a timeout).

| feature | 320x640 | 375x667 | 390x844 | 768x1024 | 1024x768 | 1440x900 | 1920x1080 | 844x390 |
|---|---|---|---|---|---|---|---|---|
| dock-1-card light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-1-card dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-3-cards light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-3-cards dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-12-options light | fail: overlap, taps | fail: overlap, taps | fail: taps | pass | pass | pass | pass | fail: overlap |
| dock-12-options dark | fail: overlap, taps | fail: overlap, taps | fail: taps | pass | pass | pass | pass | fail: overlap |
| dock-cyrillic light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | fail: overlap |
| dock-cyrillic dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | fail: overlap |
| dock-long-seat light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-long-seat dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-hidden-pill light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-hidden-pill dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-0-cards light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-0-cards dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| island-long-title light | fail: overlap, taps | fail: overlap, taps | fail: overlap, taps | fail: overlap | fail: overlap | fail: overlap | fail: overlap | fail: overlap |
| island-long-title dark | fail: overlap, taps | fail: overlap, taps | fail: overlap, taps | fail: overlap | fail: overlap | fail: overlap | fail: overlap | fail: overlap |
| island-cyrillic light | fail: overlap, taps | fail: overlap, taps | fail: overlap, taps | fail: overlap | fail: overlap | fail: overlap | fail: overlap | fail: overlap |
| island-cyrillic dark | fail: overlap, taps | fail: overlap, taps | fail: overlap, taps | fail: overlap | fail: overlap | fail: overlap | fail: overlap | fail: overlap |
| card-line light | fail: viewport, taps | fail: viewport, taps | fail: viewport, taps | fail: viewport | fail: viewport, focus | fail: viewport, focus | fail: focus | fail: viewport, overlap, focus |
| card-line dark | fail: viewport, taps | fail: viewport, taps | fail: viewport, taps | fail: viewport | fail: viewport, focus | fail: viewport, focus | fail: focus | fail: viewport, overlap, focus |
| tool-row-collapsed light | fail: taps | fail: taps | fail: taps | pass | fail: focus | fail: focus | fail: focus | fail: focus |
| tool-row-collapsed dark | fail: taps | fail: taps | fail: taps | pass | fail: focus | fail: focus | fail: focus | fail: focus |
| tool-row-expanded light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| tool-row-expanded dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| stl-stage light | fail: taps | fail: taps | fail: taps | pass | fail: focus | fail: focus | fail: focus | error: TimeoutError: locator.scrollIntoViewIfNeeded: Ti |
| stl-stage dark | fail: taps | fail: taps | fail: taps | pass | fail: focus | fail: focus | fail: focus | error: TimeoutError: locator.scrollIntoViewIfNeeded: Ti |
| mermaid light | fail: taps | fail: taps | fail: taps | pass | fail: focus | fail: focus | fail: focus | fail: focus |
| mermaid dark | fail: taps | fail: taps | fail: taps | pass | fail: focus | fail: focus | fail: focus | fail: focus |

## The failures, by feature

`phones` is every viewport under 768 wide; the element is named as the check found it.

### dock-1-card

- taps:
  - `button [letibot-card-hide] "Hide cards" is 10x24 (30x16 short)` (phones)
  - `button [letibot-choice-1] is 89x30 (0x10 short)` (phones)
  - `button [letibot-choice-2] is 70x30 (0x10 short)` (phones)
  - `input [letibot-card-reply-input] "Reply to this card" is 198x33 (0x7 short)` (320x640)
  - `input [letibot-card-reply-input] "Reply to this card" is 253x33 (0x7 short)` (375x667)
  - `input [letibot-card-reply-input] "Reply to this card" is 268x33 (0x7 short)` (390x844)

### dock-3-cards

- taps:
  - `button [letibot-card-prev] "Previous card" is 28x28 (12x12 short)` (phones)
  - `button [letibot-card-next] "Next card" is 28x28 (12x12 short)` (phones)
  - `button [letibot-card-hide] "Hide cards" is 10x24 (30x16 short)` (phones)
  - `button [letibot-choice-1] is 89x30 (0x10 short)` (phones)
  - `button [letibot-choice-2] is 70x30 (0x10 short)` (phones)
  - `input [letibot-card-reply-input] "Reply to this card" is 198x33 (0x7 short)` (320x640)
  - and 2 more elements

### dock-12-options

- overlap:
  - `div "artifacts@stagingcard line e2e" covers div [letibot-card-dock] "Waiting cards" by 288x52px` (320x640)
  - `div "artifacts@stagingcard line e2e" covers div [letibot-card-dock] "Waiting cards" by 343x52px` (375x667)
  - `div "artifacts@stagingcard line e2e" covers div [letibot-card-dock] "Waiting cards" by 426x52px` (844x390)
- taps:
  - `button [letibot-card-hide] "Hide cards" is 10x24 (30x16 short)` (phones)
  - `button [letibot-choice-1] is 188x30 (0x10 short)` (phones)
  - `button [letibot-choice-2] is 187x30 (0x10 short)` (phones)
  - `button [letibot-choice-3] is 205x30 (0x10 short)` (phones)
  - `button [letibot-choice-4] is 192x30 (0x10 short)` (phones)
  - `button [letibot-choice-5] is 204x30 (0x10 short)` (phones)
  - and 2 more elements

### dock-cyrillic

- overlap:
  - `div "artifacts@stagingcard line e2e" covers div [letibot-card-dock] "Waiting cards" by 426x15px` (844x390)
- taps:
  - `button [letibot-card-hide] "Hide cards" is 10x24 (30x16 short)` (phones)
  - `button [letibot-choice-1] is 89x30 (0x10 short)` (phones)
  - `button [letibot-choice-2] is 70x30 (0x10 short)` (phones)
  - `input [letibot-card-reply-input] "Reply to this card" is 198x33 (0x7 short)` (320x640)
  - `input [letibot-card-reply-input] "Reply to this card" is 253x33 (0x7 short)` (375x667)
  - `input [letibot-card-reply-input] "Reply to this card" is 268x33 (0x7 short)` (390x844)

### dock-long-seat

- taps:
  - `button [letibot-card-hide] "Hide cards" is 10x24 (30x16 short)` (phones)
  - `button [letibot-choice-1] is 89x30 (0x10 short)` (phones)
  - `button [letibot-choice-2] is 70x30 (0x10 short)` (phones)
  - `input [letibot-card-reply-input] "Reply to this card" is 198x33 (0x7 short)` (320x640)
  - `input [letibot-card-reply-input] "Reply to this card" is 253x33 (0x7 short)` (375x667)
  - `input [letibot-card-reply-input] "Reply to this card" is 268x33 (0x7 short)` (390x844)

### dock-hidden-pill

- taps:
  - `button [letibot-card-pill] "Show 3 cards" is 81x26 (0x14 short)` (phones)

### dock-0-cards

- taps:
  - `button "Select Artifacts" is 24x24 (16x16 short)` (phones)
  - `button "Unpin" is 24x24 (16x16 short)` (phones)
  - `button [composer-palette-button] "Attach and tools" is 36x36 (4x4 short)` (phones)
  - `button [token-usage] "Context window: 224 of 30.4K tokens used (1%)" is 36x36 (4x4 short)` (phones)

### island-long-title

- overlap:
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 320x36px` (320x640)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 375x36px` (375x667)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 390x36px` (390x844)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 768x36px` (768x1024)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 662x36px` (1024x768)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 1078x34px` (1440x900)
  - and 2 more elements
- taps:
  - `button [letibot-card-island-dismiss] "Dismiss" is 17x20 (23x20 short)` (phones)

### island-cyrillic

- overlap:
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 320x36px` (320x640)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 375x36px` (375x667)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 390x36px` (390x844)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 768x34px` (768x1024)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 662x34px` (1024x768)
  - `div "Mock AssistantE2E chat title" covers div [letibot-card-island] by 1078x34px` (1440x900)
  - and 2 more elements
- taps:
  - `button [letibot-card-island-dismiss] "Dismiss" is 17x20 (23x20 short)` (phones)

### card-line

- viewport:
  - `button [letibot-card] "Show the card: Which database should the e2e migration target for the artifact store, and which region holds the replicas Which database should the e2e migration target for the artifact store, and which region" spans 0..1295 of 320 (+975px beyond)` (320x640)
  - `span [letibot-card-text] spans 24..1234 of 320 (+914px beyond)` (320x640)
  - `span [letibot-card-state] spans 1242..1287 of 320 (+967px beyond)` (320x640)
  - `button [letibot-card] "Show the card: Which database should the e2e migration target for the artifact store, and which region holds the replicas Which database should the e2e migration target for the artifact store, and which region" spans 0..1295 of 375 (+920px beyond)` (375x667)
  - `span [letibot-card-text] spans 24..1234 of 375 (+859px beyond)` (375x667)
  - `span [letibot-card-state] spans 1242..1287 of 375 (+912px beyond)` (375x667)
  - and 15 more elements
- overlap:
  - `div "artifacts@stagingcard line e2e" covers div [letibot-card-dock] "Waiting cards" by 426x17px` (844x390)
- taps:
  - `button [letibot-card] "Show the card: Which database should the e2e migration target for the artifact store, and which region holds the replicas Which database should the e2e migration target for the artifact store, and which region" is 1295x24 (0x16 short)` (phones)
- focus:
  - `focus ring: no element of the surface took focus in 40 Tabs` (1024x768, 1440x900, 1920x1080, 844x390)

### tool-row-collapsed

- taps:
  - `button "read: build/artifacts/box1/release/manifest.json" is 260x20 (0x20 short)` (phones)
- focus:
  - `focus ring: no element of the surface took focus in 40 Tabs` (1024x768, 1440x900, 1920x1080, 844x390)

### tool-row-expanded

- taps:
  - `button "Copy" is 22x22 (18x18 short)` (phones)
  - `button "Parameters" is 82x16 (0x24 short)` (phones)
  - `button "read: build/artifacts/box1/release/manifest.json" is 280x20 (0x20 short)` (320x640)
  - `button "read: build/artifacts/box1/release/manifest.json" is 335x20 (0x20 short)` (375x667)
  - `button "read: build/artifacts/box1/release/manifest.json" is 350x20 (0x20 short)` (390x844)

### stl-stage

- taps:
  - `button "Wireframe" is 28x28 (12x12 short)` (phones)
  - `button "Fullscreen" is 28x28 (12x12 short)` (phones)
  - `button [stl-reset-view] "Reset view" is 95x24 (0x16 short)` (phones)
  - `button "Download e2e-cube.stl" is 28x28 (12x12 short)` (375x667, 390x844)
  - `button "Download e2e-cube.stl" is 9x28 (31x12 short)` (320x640)
- focus:
  - `focus ring: no element of the surface took focus in 40 Tabs` (1024x768, 1440x900, 1920x1080)
- error: `- waiting for getByTestId('stl-card').first().getByTestId('stl-viewer')`
- error: `Call log:`
- error: `TimeoutError: locator.scrollIntoViewIfNeeded: Timeout 15000ms exceeded.`

### mermaid

- taps:
  - `button "Open as artifact" is 28x28 (12x12 short)` (phones)
  - `button "Export diagram" is 28x28 (12x12 short)` (phones)
  - `button "Show Code" is 28x28 (12x12 short)` (phones)
  - `button "Copy" is 30x30 (10x10 short)` (phones)
  - `button is 28x28 (12x12 short)` (phones)
- focus:
  - `focus ring: no element of the surface took focus in 40 Tabs` (1024x768, 1440x900, 1920x1080, 844x390)

## What the shots show

Read off the contact sheets, `~/parity-shots/reflow/<feature>/contact-<theme>.png` (one tile per
viewport, scaled to one height, so type is comparable within a tile only). The checks above say
where a box is; this says what a person sees. Dark lays out as light on every surface, with
proper contrast; the island's dot is orange in light and yellow in dark.

- **dock-1-card**: the card holds at every width: the title ellipsizes on phones, the options and
  the reply field fit above the composer. At 320 the header's controls crowd (toggle, seat chip,
  title, rename, new chat, more) with no gap before the last.
- **dock-3-cards**: as one card. At 375x667 the dock's top edge covers the message's action-icon
  row: the transcript's bottom clearance does not grow with the dock.
- **dock-12-options**: twelve options stack one per line on phones. At 320 the dock is the whole
  screen (no transcript, the header under it); at 375 and 390 it takes 80-95% of the height with
  the header under its top. In landscape 844x390 the title row is hidden under the page header
  (its ‹ › × sit over the header's buttons) and the bottom runs off-screen: no reply field, no
  composer.
- **dock-cyrillic**: renders correctly at every width; the title ellipsizes on phones, the long
  third option wraps at 320 and 375. In landscape the dock's top row touches the header (15px).
- **dock-long-seat**: the 200-char seat truncates in the header's chip ("seat-artifact-p..." on
  phones) but squeezes the chat title to "l…" at 320 and to a bare ellipsis in landscape, where
  the chip takes most of the header.
- **dock-hidden-pill**: a small "3 cards" chip (81x26) above the composer at every width.
- **dock-0-cards**: the composer alone is clean at every width; its palette and token buttons are
  36px and the Artifacts chip's buttons 24px.
- **island-long-title**: the 200-char title makes six lines at 320, five at 375 and 390, three at
  768 and one wide line on desktops, and it sits over the header everywhere (`fixed top-4`, z-50
  over the header's z-20): on phones it covers the sidebar toggle and every header control.
- **island-cyrillic**: two lines on phones, one elsewhere, the same cover over the header; the
  dismiss × is 17x20.
- **card-line**: the line never truncates. The 200-char question is one unbroken line about
  1210px wide that runs past the column's right edge at every width, clipped by the page with no
  ellipsis; on phones the "open" state chip is off-screen entirely. The dock's copy of the same
  text wraps. The `truncate` span sits in a `flex w-full` button whose ancestor has no `min-w-0`,
  so the nowrap text widens the column instead of shrinking the span.
- **tool-row-collapsed**: the label truncates ("read:build/artifacts/box1/r…") at every width.
- **tool-row-expanded**: the 300-char line wraps inside the output pane (`break-words`, scrolls
  past 300px tall); at 320 the pane's bottom touches the composer. Nothing is cut.
- **stl-stage**: the viewer and its preview fit at every width (the preview's bottom sits under the
  composer until scrolled). At 844x390 the test stopped before its checks: the viewer mounts only
  within 200px of the viewport (`useInView`) and the spec waited for it before scrolling the card.
  Fixed in the spec after this run; re-measure that pair. In landscape the chat column takes the
  desktop type sizes (the 768 breakpoint) on a 390px-tall screen.
- **mermaid**: the diagram scales to its block at every width; in landscape it is desktop-sized
  and its toolbar sits under the header at that scroll position. Nothing is cut.

## How this run was made

- `local/librechat-artifactd:v0.8.9-26` (rc-26 `3c3a938c3f`), a fresh stack and database:
  `e2e/staging/run.sh v0.8.9-26 e2e/specs/staging/90-reflow.spec.ts`. 224 tests in 16.8 minutes:
  82 passed, 142 failed, none flaky.
- Every context logs in through the form with `navVisible` true from 768 (the sidebar inline)
  and false below (there it is an open drawer), `hasTouch` below 768, no `isMobile`, and the theme
  set through `localStorage.color-theme` before the first load.
- Seeding goes through the mock's control routes: `/_mock/head/models` lists the seats
  (`review@staging`, `tooling@staging`, a 200-char seat), `/_mock/head/cards` sets one seat's cards
  per test, `/_mock/head/tool` and `/_mock/head/card` set the long tool output and card question
  before their chats are made, and `/_mock/head/reset` restores every default. One conversation
  per seat: head-api lists a seat's cards against every conversation on that seat, so a second
  conversation on a seat raises the island on the dock's own chat (seen in an earlier run of this
  baseline, discarded for that reason).
- Focus is read by tabbing from the top of the document, 40 presses at most. With the sidebar
  open from 768, a transcript surface (card line, tool row, STL, mermaid) sits past 40 stops, so
  those cells say no element took focus: a limit of the method, not a finding about their rings.
  On phones they are reached and their rings show.
- Containment counts only what the surface itself clips: an `overflow: hidden` above the surface
  does not excuse a surface laid out wider than the viewport.
- Two earlier full runs of this spec preceded this one (one with two chats on a seat, one before
  the containment rule); the shot review above was made on their contact sheets, which show the
  same surfaces.


