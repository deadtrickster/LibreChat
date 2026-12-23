# Reflow gate: rc-30 (`v0.8.9-30`)

From `90-reflow.spec.ts` with the checks of `reflow.ts`. A cell is the theme's result at
that viewport: `pass`, or `fail` with the checks that failed. `error` is a test that did
not reach its checks (a surface that did not appear, a timeout).

| feature | 320x640 | 375x667 | 390x844 | 768x1024 | 1024x768 | 1440x900 | 1920x1080 | 844x390 |
|---|---|---|---|---|---|---|---|---|
| dock-1-card light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-1-card dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-3-cards light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-3-cards dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-12-options light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-12-options dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-cyrillic light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-cyrillic dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-long-seat light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-long-seat dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-hidden-pill light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-hidden-pill dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-0-cards light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-0-cards dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| island-long-title light | pass | pass | pass | pass | pass | pass | pass | pass |
| island-long-title dark | pass | pass | pass | pass | pass | pass | pass | pass |
| island-cyrillic light | pass | pass | pass | pass | pass | pass | pass | pass |
| island-cyrillic dark | pass | pass | pass | pass | pass | pass | pass | pass |
| card-line light | pass | pass | pass | pass | pass | pass | pass | pass |
| card-line dark | pass | pass | pass | pass | pass | pass | pass | pass |
| tool-row-collapsed light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| tool-row-collapsed dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| tool-row-expanded light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| tool-row-expanded dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| stl-stage light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| stl-stage dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| mermaid light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| mermaid dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| mcp-app-card light | pass | pass | pass | pass | pass | pass | pass | pass |
| mcp-app-card dark | pass | pass | pass | pass | pass | pass | pass | pass |
| mcp-app-view light | pass | pass | pass | pass | pass | pass | pass | pass |
| mcp-app-view dark | pass | pass | pass | pass | pass | pass | pass | pass |
| game-app-card light | pass | pass | pass | pass | pass | pass | pass | pass |
| game-app-card dark | pass | pass | pass | pass | pass | pass | pass | pass |
| game-app-view light | pass | pass | pass | pass | pass | pass | pass | pass |
| game-app-view dark | pass | pass | pass | pass | pass | pass | pass | pass |

## The failures, by feature

`phones` is every viewport under 768 wide; the element is named as the check found it.

### dock-0-cards

- taps:
  - `button "Select Artifacts" is 24x24 (16x16 short)` (phones)
  - `button "Unpin" is 24x24 (16x16 short)` (phones)
  - `button [composer-palette-button] "Attach and tools" is 36x36 (4x4 short)` (phones)
  - `button [token-usage] "Context window: 224 of 30.4K tokens used (1%)" is 36x36 (4x4 short)` (phones)

### tool-row-collapsed

- taps:
  - `button "Read: build/artifacts/box1/release/manifest.json" is 260x20 (0x20 short)` (phones)

### tool-row-expanded

- taps:
  - `button "Copy" is 22x22 (18x18 short)` (phones)
  - `button "Parameters" is 82x16 (0x24 short)` (phones)
  - `button "Read: build/artifacts/box1/release/manifest.json" is 280x20 (0x20 short)` (320x640)
  - `button "Read: build/artifacts/box1/release/manifest.json" is 335x20 (0x20 short)` (375x667)
  - `button "Read: build/artifacts/box1/release/manifest.json" is 350x20 (0x20 short)` (390x844)

### stl-stage

- taps:
  - `button "Wireframe" is 28x28 (12x12 short)` (phones)
  - `button "Fullscreen" is 28x28 (12x12 short)` (phones)
  - `button [stl-reset-view] "Reset view" is 95x24 (0x16 short)` (phones)
  - `button "Download e2e-cube.stl" is 28x28 (12x12 short)` (375x667, 390x844)
  - `button "Download e2e-cube.stl" is 9x28 (31x12 short)` (320x640)

### mermaid

- taps:
  - `button "Open as artifact" is 28x28 (12x12 short)` (phones)
  - `button "Export diagram" is 28x28 (12x12 short)` (phones)
  - `button "Show Code" is 28x28 (12x12 short)` (phones)
  - `button "Copy" is 30x30 (10x10 short)` (phones)
  - `button is 28x28 (12x12 short)` (phones)

## mcp-app-card and mcp-app-view

Both rows pass as they stand. They were added against `v0.8.9-30` and each one caught something on
the first run, which is what they are here for:

- taps, on the unfixed card: `button "Open app: open_counter (1)" is 87x36 (0x4 short)` (phones).
  The View card's only control was a `size="sm"` button. Both it and the Close button beside a live
  View now carry `max-md:min-h-10`, the minimum the diff card's buttons use
  (`client/src/components/MCPUIResource/MCPAppViews.tsx:80` and `:190`), with a unit test beside
  the component. `v0.8.9-30-r724` is the image with that in it; the table above is read off it.
- the dark `mcp-app-view` sheets showed the View as a white box in a dark chat. The host names its
  theme in `ui/initialize`'s `hostContext` and again on `ui/notifications/host-context-changed`
  (`client/src/hooks/MCP/useAppBridge.ts:137`); the staging View read only the style tokens, so it
  never set `color-scheme` and painted `Canvas` light. That is the fixture's gap, not the host's -
  an App document decides how much of the host's look it takes.
- `mcp-app-view` carries `focus: false`: a frame is not a Tab stop of its own, and the app's
  controls live in a document the check cannot walk. The keyboard reaches the View through the
  Close button beside it.

## game-app-card and game-app-view

Both rows pass as they stand, read off `v0.8.9-games`: 32 cells in 3.4 minutes, the card the
`game_play` result leaves behind and the sea-battle frame it opens, at every width in both
themes. Three things worth writing down, because the sheet cannot say them:

- The check cannot walk into the frame, so **the 40px tap targets are not proved here.** They
  are proved by `41-games-app`, which measures inside the document: at 390x844 every cell is
  exactly 40x40, each `.grid` is 320px of client width around 409px of content with
  `overflow-x: auto`, and the chat's own `scrollWidth` stays 390. A ten-wide board therefore
  scrolls inside its own frame instead of shrinking its cells or widening the page, which is
  what the sheets show as a board cut at the frame edge on every phone width.
- The frame takes the host's theme: the dark sheets are dark boards, not the white box the
  counter fixture showed. The games shell reads `hostContext.theme` and sets `color-scheme`
  from it, which is the part the counter fixture was missing.
- `game-app-view` carries `focus: false` for the same reason `mcp-app-view` does: a frame is
  not a Tab stop of its own, and the keyboard reaches the board through the Close button
  beside it.

## What the shots show

Read off the contact sheets, `~/parity-shots/rc30-fix3/<feature>/contact-<theme>.png` (one tile
per viewport, scaled to one height, so type is comparable within a tile only; a full-size shot is
beside each sheet). Dark lays out as light on every surface, with proper contrast; the dots are
orange in light and yellow in dark.

- **dock-1-card**: the card holds at every width. On a phone every control is 40px: a title row
  with the count and the close box, the two options and the reply field above the composer. With
  one card the arrows are gone below md, so the title reads whole. In landscape the title row
  starts under the header.
- **dock-3-cards**: as one card, with the arrows back: at 320 the three 40px controls leave the
  title "The se…", at 375 and 390 "The session as…".
- **dock-12-options**: capped. The title row stays put and the body and the options scroll under
  it: five options show at 320 and 375, nine at 390; in landscape the title, the body and one row
  of options. From md all twelve sit in rows. Where the gate runs (headless Chromium on Linux)
  the scroll area wears a classic scrollbar; a phone draws an overlay one.
- **dock-cyrillic**: renders correctly at every width; the title ellipsizes on phones, the long
  third option wraps to two lines at 320 and 375. In landscape the title row and the first row
  of options show, the rest scrolls.
- **dock-long-seat**: the 200-char seat truncates in the header's chip. That seat's name is the
  composer's placeholder: in landscape it wraps to four lines and the composer is 177px tall, so
  the dock keeps its title row and the question, under the header.
- **dock-hidden-pill**: a 40px "3 cards" pill above the composer on phones, the compact pill from
  md.
- **dock-0-cards**: the composer alone. The session commands button is 40px on a phone now; the
  composer's own controls are still under 40 there (the lines above).
- **island-long-title, island-cyrillic**: one line under the chat header at every width: a 40px
  pill on phones with the title cut to an ellipsis; from md a pill as wide as its text, the
  200-char title in one line across the column, over the top of the transcript where it sits.
  The header and the menus it opens below itself stay above it.
- **card-line**: one line at every width, cut to an ellipsis with the "open" chip on screen; 40px
  tall on a phone.
- **tool-row-collapsed, tool-row-expanded, stl-stage, mermaid**: unchanged upstream surfaces.
  Their layout holds at every width (the label truncates, the output pane scrolls, the viewer
  and the diagram scale); on phones their controls are under 40 (the lines above).

## How this run was made

- An image of rc-30's tree as the reflow fixes left it (`v0.8.9-30-fix3`, built from the commit
  before the one that rewrites this section; `v0.8.9-30` is built from the commit that adds it),
  a fresh stack and database: `E2E_SHOTS_DIR=~/parity-shots/rc30-fix3 e2e/staging/run.sh
  v0.8.9-30-fix3 e2e/specs/staging/90-reflow.spec.ts`. 224 tests in 13.2 minutes: 194 passed,
  30 failed, none flaky. The staging suite (`run.sh` with no spec filter) runs this spec with
  every other.
- Every context logs in through the form with `navVisible` true from 768 (the sidebar inline)
  and false below (there it is an open drawer), `hasTouch` below 768, no `isMobile`, and the theme
  set through `localStorage.color-theme` before the first load.
- Seeding goes through the mock's control routes: `/_mock/head/models` lists the seats
  (`review@staging`, `tooling@staging`, a 200-char seat), `/_mock/head/cards` sets one seat's cards
  per test, `/_mock/head/tool` and `/_mock/head/card` set the long tool output and card question
  before their chats are made, and `/_mock/head/reset` restores every default. One conversation
  per seat: head-api lists a seat's cards against every conversation on that seat, so a second
  conversation on a seat raises the island on the dock's own chat.
- Focus is read by tabbing from the top of the document, 40 presses at most. With the sidebar
  open from 768, a transcript surface (card line, tool row, STL, mermaid) sits past 40 stops, so
  those cells say no element took focus: a limit of the method, not a finding about their rings.
  On phones they are reached and their rings show.
- Containment counts only what the surface itself clips: an `overflow: hidden` above the surface
  does not excuse a surface laid out wider than the viewport.

## Before the fixes

The same gate on the nine branches as merged, before any reflow fix (`v0.8.9-30-pre`, rc-30 at
`4e4c979b3b`, a fresh stack): 106 passed, 118 failed in 16.1 minutes.

| feature | 320x640 | 375x667 | 390x844 | 768x1024 | 1024x768 | 1440x900 | 1920x1080 | 844x390 |
|---|---|---|---|---|---|---|---|---|
| dock-1-card light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-1-card dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-3-cards light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-3-cards dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-12-options light | fail: overlap, taps | fail: overlap, taps | fail: overlap, taps | pass | pass | pass | pass | fail: overlap |
| dock-12-options dark | fail: overlap, taps | fail: overlap, taps | fail: overlap, taps | pass | pass | pass | pass | fail: overlap |
| dock-cyrillic light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | fail: overlap |
| dock-cyrillic dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | fail: overlap |
| dock-long-seat light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | fail: overlap |
| dock-long-seat dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | fail: overlap |
| dock-hidden-pill light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-hidden-pill dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-0-cards light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| dock-0-cards dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| island-long-title light | fail: taps | fail: taps | fail: taps | fail: overlap | fail: overlap | fail: overlap | fail: overlap | fail: overlap |
| island-long-title dark | fail: taps | fail: taps | fail: taps | fail: overlap | fail: overlap | fail: overlap | fail: overlap | fail: overlap |
| island-cyrillic light | fail: taps | fail: taps | fail: taps | fail: overlap | fail: overlap | fail: overlap | fail: overlap | fail: overlap |
| island-cyrillic dark | fail: taps | fail: taps | fail: taps | fail: overlap | fail: overlap | fail: overlap | fail: overlap | fail: overlap |
| card-line light | fail: viewport, taps | fail: viewport, taps | fail: viewport, taps | fail: viewport | fail: viewport | fail: viewport | pass | fail: viewport, overlap |
| card-line dark | fail: viewport, taps | fail: viewport, taps | fail: viewport, taps | fail: viewport | fail: viewport | fail: viewport | pass | fail: viewport, overlap |
| tool-row-collapsed light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| tool-row-collapsed dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| tool-row-expanded light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| tool-row-expanded dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| stl-stage light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| stl-stage dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| mermaid light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| mermaid dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |

One commit each:

- The island sat over the header from md (`md:top-4`): it starts at 3.5rem at every width now,
  under the header in the stack (z-[15]), so the header and its menus stay above it.
- A card line never truncated: the message is a shrink-to-fit flex item, and its min-content was
  the line's unbroken text (1295px in an 880px column). `max-w-full` on the message bounds it.
- Every letibot control below md is 40x40 (hide 10x24, arrows 28x28, a choice 30 tall, the reply
  field 33, the pill 81x26, the island's open button 20 tall and its dismiss 17x20, a card line
  24, the session commands button 32x32); from md the compact sizes stay. With one card the
  arrows step aside on a phone, where their boxes were the title's.
- A long card is capped and scrolls under its title row. The cap is measured: the viewport less
  the header, the form's bottom margin and every sibling in the composer column, since the
  composer's height is not a constant (a 200-char placeholder makes it 177px where a short one
  makes it 115). The twelve-option card was the whole screen at 320; in landscape the cyrillic
  and long-seat docks ran 52px under the header.

The rc-26 baseline that opened this file (82 passed, 142 failed on `v0.8.9-26`) is in the history
at `1b00261852`.
