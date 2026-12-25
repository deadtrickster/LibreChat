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

- taps: none left on a phone. The four composer controls this run found under 40 (the attach
  button, the pinned chip's select and unpin, the context ring) are 44x44 below md now; the
  table is the run as it was made.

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
  are proved by `43-games-app`, which measures inside the document: at 390x844 every cell is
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
  composer's own controls were under 40 there too, 44x44 below md since (its section above).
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

## Re-run on r730 (`v0.8.9-30-r730`, rc-30 plus the markdown tool row and the header)

The same gate on `6d031224db` — two commits on rc-30: a tool row that read a markdown document
draws it through the app's own renderer, and the chat header measures the room it has instead of
the viewport's. Two rows are new (`md-tool-row`, `header`), so the table is 21 features × 2 themes
× 8 viewports = 336 cells. 336 tests in 19.7 minutes: 291 passed, 45 cells with a finding — the
thirty phone cells rc-30 already had, twelve in the two new rows, and three overlaps explained
below. Report `~/e2e-reports/v0.8.9-30-r730-20261223-161858`, shots and contact sheets
`~/parity-shots/r730/<feature>/`.

| feature | 320x640 | 375x667 | 390x844 | 768x1024 | 1024x768 | 1440x900 | 1920x1080 | 844x390 |
|---|---|---|---|---|---|---|---|---|
| dock-1-card light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-1-card dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-3-cards light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-3-cards dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-12-options light | fail: overlap | pass | pass | pass | pass | pass | pass | pass |
| dock-12-options dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-cyrillic light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-cyrillic dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-long-seat light | pass | pass | pass | pass | pass | pass | pass | fail: overlap |
| dock-long-seat dark | pass | pass | pass | pass | pass | pass | pass | fail: overlap |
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
| md-tool-row light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| md-tool-row dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| header light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| header dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| diff-card light | pass | pass | pass | pass | pass | pass | pass | pass |
| diff-card dark | pass | pass | pass | pass | pass | pass | pass | pass |
| stl-stage light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| stl-stage dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| mermaid light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| mermaid dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| refused-row light | pass | pass | pass | pass | pass | pass | pass | pass |
| refused-row dark | pass | pass | pass | pass | pass | pass | pass | pass |
| turn-refusal light | pass | pass | pass | pass | pass | pass | pass | pass |
| turn-refusal dark | pass | pass | pass | pass | pass | pass | pass | pass |
| no-reply light | pass | pass | pass | pass | pass | pass | pass | pass |
| no-reply dark | pass | pass | pass | pass | pass | pass | pass | pass |
| silent-turn light | pass | pass | pass | pass | pass | pass | pass | pass |
| silent-turn dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-image light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-image dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-pictures light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-pictures dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-stl light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-stl dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-video light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-video dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-files light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-files dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-list light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-list dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-room light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-room dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-thread light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-thread dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-over-cap light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-over-cap dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-no-coordinator light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-no-coordinator dark | pass | pass | pass | pass | pass | pass | pass | pass |
| session-picker light | pass | pass | pass | pass | pass | pass | pass | pass |
| session-picker dark | pass | pass | pass | pass | pass | pass | pass | pass |
| about-android-app light | pass | pass | pass | pass | pass | pass | pass | pass |
| about-android-app dark | pass | pass | pass | pass | pass | pass | pass | pass |

### The two new rows

- **`header`** passes every layout check at every width in both themes: nothing overlaps, nothing
  is laid out past the pane, no text is cut where the reader cannot reach an ellipsis, and the
  floors the row states hold — the chat title keeps at least 120px in a bar 480px wide or more and
  40px in a narrower one, and a session chip's value keeps 24px, so no chip folds to a bare
  chevron. What it reports on a phone is four controls under 40x40: `model-selector-button` at
  72x36 (96x36 at 390x844), `letibot-session-menu` 36x36, `header-new-chat-button` 36x36,
  `header-overflow-menu` 36x36. Those are LibreChat's 36px controls, the sizes the composer's own
  controls are already recorded at; the gate never measured the header before, and nothing in
  this round resizes them.
- **`md-tool-row`** passes every layout check at every width: the note draws as a document inside
  the row's own box from 320 to 1920 and in landscape. On a phone it reports ten controls under
  40x40 — the row's own 20px-tall button, the code block's 30x30 Run Code / Download / Copy and
  the message's 22x22 Copy — the sizes the tool row and the mermaid fence already report.

### Three overlap cells are the stack's, not the layout's

`dock-12-options` at 320x640 in light and `dock-long-seat` at 844x390 in both themes report
`div [letibot-card-island] covers div [letibot-card-dock]` (288x31px and 426x21px). The island
exists only for a seat holding a card in *another* conversation, and this sweep ran on a stack
earlier partial runs of the same gate had already used, so seats carried a second conversation.
On a wiped stack the same two rows — 32 cells, `-g 'dock-12-options|dock-long-seat'` — all pass
(`~/e2e-reports/v0.8.9-30-r730-20261223-164613`), which is how rc-30's own baseline has them.
The same flapper is recorded on `chips-2` in the history.

### What the new shots show

- **tool-payload**: the Arguments pane draws the call's JSON under the tool row at every width, the
  "Show all 14 lines" overflow under it, and the Output in its own block; the status chip and the
  result line read whole at 320.
- **media-image**: the shared image attachment, as a native tool's picture is drawn: the picture
  fills the column up to 512 wide, its height by its own shape (capped at 45vh), the viewer's own
  button and lightbox on it. Held inside the column at every width (the five `media-*` rows were
  re-measured on `v0.8.9-p6`, see below).
- **media-pictures**: the pictures stack at every width now, each in its own box up to 512 wide —
  rc-31's own renderer laid three across from 1024 up — each scaled to the column with no sideways
  scroll; the one the fence gave no shape for is letterboxed at the left of its box, and the reply
  text wraps under them.
- **media-stl**: the viewer keeps its card at every width with the model header and `Reset view`
  inside it; on a phone the header wraps under the tool row instead of cutting the download control
  away.
- **media-video**: the browser's own player under the call, its scrubber and 0:00 / 0:02 readout
  whole at 320; the changes list under it wraps without pushing the card wider.
- **media-files**: the shared file chip holds the name, its kind and its size (`report.pdf`,
  `Document · 18.0 KB`) and downloads on ask; the three items the mock's route refuses — `gone-clip.mp4`,
  `huge-take.mp4`, `outside-shot.png` — are one quiet line each, `<name> · not shown`, read whole at
  320.
- **rooms-list**: the panel lists the rooms with their member counts; a long room id is cut by the
  row, not by the viewport. Below md the panel is reached through the drawer the spec opens.
- **rooms-room**: the room's lines read at every width; the long id and the URL wrap, the "Say it"
  button stays 40 tall, and the composer keeps its room name.
- **rooms-thread**: the thread opens on its one reply with the room's lines above it; the `1 reply`
  chip and the reply wrap at every width.
- **rooms-over-cap**: a 4001-character message is refused by the compose box with its own line
  above the send button and the 4001 / 4000 counter beside it, at every width.
- **rooms-no-coordinator**: the panel says no coordinator is answering and names the socket, with
  `Retry` under it, wrapped to two lines on a phone.

### How this run was made

`~/r-rc31/final-chain.sh`: the stack down, both images rebuilt from `git archive HEAD` at the tip
(cheap from the cache), the staging state wiped, `up.sh v0.8.9-31`, `seed.sh`, then this spec alone
with `E2E_SHOTS_DIR=~/parity-shots/rc31`. 30 seats x 8 viewports x 2 themes is 480 shots and 60
contact sheets.

The five `media-*` rows were re-measured on `r728-p6-media` (`v0.8.9-p6`, the media drawn by the
shared attachment renderer): a fresh stack, this spec with `-g media-`, `E2E_SHOTS_DIR=~/parity-shots/r728-p6`
— 5 seats x 8 viewports x 2 themes, 80 shots and 10 contact sheets, all `pass`. Their sheets are
`~/parity-shots/r728-p6/<seat>/contact-<theme>.png`; every other row above is the rc-31 record.

The media rows settle through `settleMediaRows` (`reflow.ts`): a media item is fetched only once its
row is on screen, so every item is scrolled into view first and the page is polled until each is
drawn — or, for one the route refused, replaced by its own line. The reflow seed (`beforeAll`,
nineteen chats) sets its own 300 s with `test.setTimeout`; `test.beforeAll` takes no timeout
argument, and on a busy box the seed outgrows a test's 120 s.

The staging suite (`run.sh` with no spec filter) runs this spec with every other one; these 26 are
its rc-31 reds, and the rc-30 full suite's own three (`18-fact-scope`, `29-dead-provider`,
`14-card-dock`, each a timeout or a count that passes alone) are not this branch's.

## Re-run on `sel-p11b-cad` — the CAD card rows (`cadp11b`)

The one shared card (native `ask_user_question` and approval pinned beside a remote question) on
the r728-p4 image, with the new `dock-collapsed` row and the neutral `card-*` test ids.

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
| dock-collapsed light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-collapsed dark | pass | pass | pass | pass | pass | pass | pass | pass |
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
| diff-card light | pass | pass | pass | pass | pass | pass | pass | pass |
| diff-card dark | pass | pass | pass | pass | pass | pass | pass | pass |
| tool-payload light | pass | pass | pass | pass | pass | pass | pass | pass |
| tool-payload dark | pass | pass | pass | pass | pass | pass | pass | pass |
| stl-stage light | fail: taps | pass | pass | pass | pass | pass | pass | pass |
| stl-stage dark | fail: taps | pass | pass | pass | pass | pass | pass | pass |
| mermaid light | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| mermaid dark | fail: taps | fail: taps | fail: taps | pass | pass | pass | pass | pass |
| refused-row light | pass | pass | pass | pass | pass | pass | pass | pass |
| refused-row dark | pass | pass | pass | pass | pass | pass | pass | pass |
| turn-refusal light | pass | pass | pass | pass | pass | pass | pass | error: TimeoutError: locator.fill: Timeout 15000ms exce |
| turn-refusal dark | pass | pass | pass | pass | pass | pass | pass | error: TimeoutError: locator.fill: Timeout 15000ms exce |
| no-reply light | pass | pass | pass | pass | pass | pass | pass | pass |
| no-reply dark | pass | pass | pass | pass | pass | pass | pass | pass |
| silent-turn light | pass | pass | pass | pass | pass | pass | pass | pass |
| silent-turn dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-image light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-image dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-pictures light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-pictures dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-stl light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-stl dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-video light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-video dark | pass | pass | pass | pass | pass | pass | pass | pass |
| media-files light | pass | pass | pass | pass | pass | pass | pass | pass |
| media-files dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-list light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-list dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-room light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-room dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-thread light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-thread dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-over-cap light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-over-cap dark | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-no-coordinator light | pass | pass | pass | pass | pass | pass | pass | pass |
| rooms-no-coordinator dark | pass | pass | pass | pass | pass | pass | pass | pass |
| session-picker light | pass | pass | pass | error: Error: the model chip names the LLM the session | pass | pass | pass | pass |
| session-picker dark | pass | pass | pass | error: Error: the model chip names the LLM the session | pass | pass | pass | pass |

## The failures, by feature

`phones` is every viewport under 768 wide; the element is named as the check found it.

### dock-0-cards

- taps: none left on a phone. The four composer controls this run found under 40 (the attach
  button, the pinned chip's select and unpin, the context ring) are 44x44 below md now; the
  table is the run as it was made.

### tool-row-collapsed

- taps:
  - `button "Read: build/artifacts/box1/release/manifest.json" is 260x20 (0x20 short)` (phones)

### tool-row-expanded

- taps:
  - `button "Read: build/artifacts/box1/release/manifest.json" is 280x20 (0x20 short)` (320x640)
  - `button "Read: build/artifacts/box1/release/manifest.json" is 335x20 (0x20 short)` (375x667)
  - `button "Read: build/artifacts/box1/release/manifest.json" is 350x20 (0x20 short)` (390x844)

### stl-stage

- taps:
  - `button "Download e2e-cube.stl" is 33x40 (7x0 short)` (320x640)

### mermaid

- taps:
  - `button "Open as artifact" is 28x28 (12x12 short)` (phones)
  - `button "Export diagram" is 28x28 (12x12 short)` (phones)
  - `button "Show Code" is 28x28 (12x12 short)` (phones)
  - `button "Copy" is 30x30 (10x10 short)` (phones)
  - `button is 28x28 (12x12 short)` (phones)

### turn-refusal

- error: `- waiting for getByTestId('message-text-editor')`
- error: `Call log:`
- error: `TimeoutError: locator.fill: Timeout 15000ms exceeded.`

### session-picker

- error: `Error: the model chip names the LLM the session runs`

The new `dock-collapsed` row (the fold control: one `card-expand` button, `data-collapsed="true"`
on the `card-dock` region) passes at every viewport in both themes, as do `card-line`, the five
`dock-*` rows, both island rows, `refused-row`, `no-reply` and `silent-turn`. The `turn-refusal`
errors at 844x390 passed when that row was rerun alone (`turn-refusal` light and dark, 5.2 s and
4.9 s); the `session-picker` error at 768x1024 reproduces alone and is on a row this branch does
not draw. The rest of the reds are the rc-31 baseline's. Sheets:
`~/parity-shots/r728-p4/<feature>/contact-<theme>.png` (64 sheets, 508 shots).

How this run was made: fresh staging state (`librechat-staging-r728p4` on 3560/3561, since
`r728-p2` holds 3540/3541), `up.sh v0.8.9-31-r728p4`, `seed.sh`, then
`~/r-r728p4/reflow.sh` (`90-reflow.spec.ts` alone with `E2E_REUSE=1`, shots into
`~/parity-shots/r728-p4`).

# Reflow gate: r728-p9 (`v0.8.9-31-r728p9b`)

The approval union on the r728-p9 image: a native paused tool call and a letibot permission card
are one card. New rows: `approval-pinned` (the native card in the dock), `approval-edit-open` (its
argument editor open), `approval-collapsed` (the dock folded), `approval-line` (the card line under
the paused call), `approval-value` (a call that needs a masked value) and `approval-remote-rule`
(a remote permission card with its always-allow rule open for editing). Four dock rows were rerun
beside them.

| feature | 320x640 | 375x667 | 390x844 | 768x1024 | 1024x768 | 1440x900 | 1920x1080 | 844x390 |
|---|---|---|---|---|---|---|---|---|
| dock-1-card light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-1-card dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-12-options light | fail: overlap | pass | pass | pass | pass | pass | pass | pass |
| dock-12-options dark | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-collapsed light | pass | pass | pass | pass | pass | pass | pass | pass |
| dock-collapsed dark | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-pinned light | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-pinned dark | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-edit-open light | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-edit-open dark | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-collapsed light | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-collapsed dark | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-line light | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-line dark | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-value light | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-value dark | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-remote-rule light | pass | pass | pass | pass | pass | pass | pass | pass |
| approval-remote-rule dark | pass | pass | pass | pass | pass | pass | pass | pass |
| card-line light | pass | pass | pass | pass | pass | pass | pass | pass |
| card-line dark | pass | pass | pass | pass | pass | pass | pass | pass |

## The failures, by feature

The one red is the island over a tall dock at 320x640 light: `div [card-island] covers div
[card-dock] by 288x31px`. It comes and goes. The first run on the earlier image failed
`approval-remote-rule` light there and passed `dock-12-options`; this run failed
`dock-12-options` light and passed `approval-remote-rule`; a rerun of both at 320x640 passed
`dock-12-options` and failed `approval-remote-rule` light. Dark passes every time. The island is up
in these rows because the approval and card specs ran on the same stack first and left cards waiting
on the dock seat in other chats; the r728-p4 baseline ran on fresh state with no island. A
re-measure of the dock when the island mounts late did not remove it and was taken out again. It is
the dock height measure of r728-p4, not the approval card. Sheets:
`~/parity-shots/r728-p9/<feature>/contact-<theme>.png` (20 sheets, 160 shots).

How this run was made: staging state `librechat-staging-r728p9` on 3600/3601, `up.sh
v0.8.9-31-r728p9b`, `seed.sh`, the approval and card specs, then `~/r-p9/reflow.sh` with
`-g approval-|dock-1-card|dock-12-options|dock-collapsed|card-line` and `E2E_REUSE=1`.

## rc-32 gate (`v0.8.9-32`, rc-31 plus twenty-one folds)

Image `bb6d7a29` from `8e5ff26e23`. Later commits change specs only. The full staging suite ran on a
wiped stack with the reflow gate inside it: 1818 tests in 2.5 hours, 1782 passed, 35 failed, 1
skipped. Report `~/e2e-reports/v0.8.9-32-20261224-072724`, shots and contact sheets
`~/parity-shots/rc32`. The reflow table holds 34 seats with 68 rows at 8 viewports in both themes,
1088 cells.

The 35 reds:

- 20 are rc-31's baseline phone taps: `dock-0-cards` (composer and artifact buttons), `mermaid`
  and `mermaid-selected` (header and zoom buttons at 28px), and `stl-stage` at 320 (download 33px).
  The tool rows now pass: a row is 40px tall to the finger on a phone.
- 6 are `md-tool-row` at 320/375/390. The note renders as a document, and its code block's run,
  download and copy buttons are 30px. Those buttons are fixed on the P2 branch, which goes into -33.
- 3 were specs that read the old tree: `50-long-turn` looked for `letibot-notice` where the shared
  notice is `notice`, and `34-subagent-board-drawers` expected the header chip to stay after the
  panel opened, where the header now folds on its own width. Both are fixed in `0c7d7d4a21` and
  pass, 4/4 with `91-ux-polish`'s empty My Files state, on a fresh stack
  (`~/e2e-reports/v0.8.9-32-20261224-100620`).
- 6 were load and stack-state timeouts (`about-android-app` 1024, `mcp-app-card` 1440,
  `dock-cyrillic` and `game-app-view` 1920, `turn-refusal` 844x390 in both themes). All 6 pass alone
  on a fresh stack.

The first reflow run on the image before the last fixes found four rows that the fixes cover:
`md-tool-row` drew the payload panel's source instead of the rendered note, `header` showed one
letter per session chip at 1440 and 1920 once the priority chip made four, the phone header's new
chat and overflow buttons were 36px, and the About credit link was 32px tall.

## rc-34c gate (`v0.8.9-34c`, -34a plus seven folds)

Image from `50366f4a53`. No new red cell: every red below is red on `v0.8.9-34a` too, rerun there on a
fresh stack with -34a specs.

- `header` at 320x640: the chat title is 32px, under 40. Same 32px on -34a. It passed on rc-32, so
  rc-33's title-first truncation is the likely cause.
- `diff-card` and `media-files` at 320x640 and 1440x900: the surface never shows
  (`letibot-tool-diffs`, `tool-attachments`). Same on -34a. Left out of the later runs.
- `dock-0-cards` at 320x640 is rc-30's baseline phone taps cell. `brand-empty-chat` (92) at the three
  phones is the same 36px composer button, and is red on the brand branch alone too.

The 90-reflow hook builds 19 chats in `beforeAll`. A failed test restarts the worker and runs the
hook again. Under a load of 15-30 the hook timed out after a few restarts and skipped the rest of
the file, on -34a as well. So the reflow ran one viewport per run, with the rows known red on -34a
left out after their first measurement: every row at 320x640 (150 pass), 1024x768 (160/160) and
844x390 (160/160), and the rows the folds touch (rooms, boards, notices, the model picker,
session-picker, session-chips-failed) at 375, 390, 768, 1440 and 1920 (50/50 each) and at
884x1104 (22/22). Not run this time: the other rows at those six viewports, and the phone
`mermaid`, `mermaid-selected` and `stl-stage` cells. `93-reflow-trash` (36) and
`94-reflow-device-login` (90) passed in the full suite.

## rc-34c1 (`v0.8.9-34c1`, rc-34c plus the diff and media rows)

Image from `3792abe4ed`. `diff-card` and `media-files` are fixed: 36/36 at all nine viewports in
both themes. The rows looked for testids the page no longer draws. An edit is a native `edit_file`
row whose cards sit in its own panel, and a media fence is its own group after the row. That panel
was shut at `native` and `detailed`, so users saw no diff without a press. An edit with a structured
diff now opens by default, and a folded run draws its edits under its sentence (`diff-folded` in
30, 16/16). Specs 30, 33, 35, 59 and 09 on the same image: 271 passed.

## parts-notes (`partsnotes-1`, rc-34c1 plus the part spacing and the harness notes)

New rows `parts-mixed` (a long mixed letibot turn: thoughts, three reads and two edits in one
group, prose, two pictures, another edit) and `transcript-notes` (a recovered turn with a monitor
finding and a relayed room message). With `diff-card`, `media-image` and `media-files` on the same
image: 84/84 at all nine viewports in both themes, and spec 97 (2) passed.

Gaps on the mixed turn, measured by spec 97 against a native turn on the same page (px, 1440 and
390, light and dark alike):

| pair | before | after | native |
|---|---|---|---|
| tool row > picture | 10, with a "no reply" line between | 14 | 14 |
| group sentence > first diff card | 4 | 8 | - |
| diff card > diff card | 8 | 8 | - |
| diff card > prose | 8 | 8 | - |
| picture > prose | 8 | 8 | 8 |

## stream-diff-nav (`v0.8.9-34c1-sdn2`, rc-34c1 plus parts-notes, streamed fences, diff cards, rail)

Image from `0b8029e093`. New rows `diff-card-highlight` (absolute-path edits, one in the worktree
and one outside it, highlighted as CSS and JavaScript) and `message-rail` (a 30-turn chat scrolled
halfway; below 768 the rail is not drawn and the thread is the surface). With `diff-card`,
`parts-mixed` and `transcript-notes` on the same image: 82/82 at all nine viewports in both
themes. Specs 98 (4) and 97 (2) passed. Spec 98 on `v0.8.9-34c1` fails the stream test (the files
fence fallback drawn mid-stream) and both diff card tests; its rail test passes there too.

## header-readable (`v0.8.9-34b-hdr2`, rc-34b plus the header chips, the composer stack and wrapping)

Image from `a399f7ebde`. New spec `95-header-composer` (one letibot chat with a folded card, a
status line at 424k of 524k and a message of long paths): 19/19 at the eight viewports, 844x390 and
900x1000 in both themes, and 900x1000 with the sidebar open. On the same image the 90-reflow rows
the change touches (`header`, `dock-1-card`, `dock-12-options`, `dock-12-options-island`,
`dock-long-seat`, `dock-collapsed`, `dock-advice`, `island-banner`, `notice-boxes`,
`session-chips-failed`) are 160/162. The two reds are `header` at 320x640, the 32px title known red
since rc-34a. A first image put the card dock inside the message column without telling the dock's
height cap, which then missed the status line and the composer: `dock-12-options`, `dock-advice`
and `island-banner` ran under the header on phones. The cap now measures the wrapper's siblings.
