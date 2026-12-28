import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, request as pwRequest, test } from '@playwright/test';
import type { APIRequestContext, APIResponse, Browser, Locator, Page } from '@playwright/test';
import {
  agentId,
  apiAs,
  close,
  conversationId,
  inlineNotices,
  lengthenChat,
  openChat,
  openToolGroups,
  PASSWORD,
  pinnedNotice,
  send,
  sharedChat,
  startChat,
  USERS,
  waitForAnswer,
  strandPrompt,
  testPng,
  unfoldDock,
  viewports,
} from './helpers';
import type { Session, Who } from './helpers';
import {
  checkAlignment,
  checkCardFeet,
  checkReflow,
  chipFramesClipped,
  expectReachable,
  settleMediaRows,
  shoot,
} from './reflow';

/**
 * The reflow gate: every letibot UI surface at every viewport and in both themes, each pairing
 * its own test so one failure hides none. The chats are made once; each test seeds the mock and
 * opens one. A surface that is not on rc-26 has no row yet; later branches add theirs here.
 *
 * Later branches add a row for: the switcher, the new-session dialog, the model/mode chips, the
 * status bar, the secret entry.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const DOCK = 'artifacts@staging';
const ISLAND = 'notes@staging';
const REVIEW = 'review@staging';
const TOOL = 'tooling@staging';
const MD_NOTES = 'mdnotes@staging';
const DEFAULT_SEATS = ['e2e-session@staging', DOCK, ISLAND];
/** A seat name of 200 characters, as the header's selector shows it. */
const LONG_SEAT = `${'seat-artifact-pipeline-review-quarterly-release-checklist-with-signoff-from-box1-'.repeat(10).slice(0, 200 - '@staging'.length)}@staging`;
/** Its own long seat, so the header row measures a long seat under a long title without a second
 *  conversation on a seat another row already seeds cards against. */
const HEADER_SEAT = `${'seat-header-pipeline-review-quarterly-release-checklist-with-signoff-from-box2-'.repeat(10).slice(0, 200 - '@staging'.length)}@staging`;
const ALL_SEATS = [...DEFAULT_SEATS, REVIEW, TOOL, MD_NOTES, LONG_SEAT, HEADER_SEAT];
const CYR_TITLE = 'Вопрос о сборке артефактов для проверки';
/** The line the server's banner carries when it is restarting (the `Banner` above the app). */
const RESTARTING_BANNER = 'The chat server is restarting. Back soon.';

/** Whole words from `seed` up to `length` characters, so the text reads as a sentence. */
function prose(seed: string, length = 200): string {
  const words = seed.split(/\s+/);
  const out: string[] = [];
  for (let i = 0, size = 0; size < length; i = (i + 1) % words.length) {
    if (size + words[i].length + 1 > length) {
      break;
    }
    out.push(words[i]);
    size += words[i].length + 1;
  }
  return out.join(' ');
}
const TITLE_200 = prose(
  'Review the artifact build for the quarterly release checklist and confirm every checksum before the signoff',
);
const BODY_200 = prose(
  'Which database should the e2e migration target for the artifact store, and which region holds the replicas',
);
/** One unbroken 300-character code line: no space to wrap at. */
const CODE_LINE_300 =
  `$ sha256sum ${'build/artifacts/box1/release/'.repeat(9)}manifest-${'0f3a9c1e'.repeat(10)}.json`.slice(
    0,
    300,
  );
const TWELVE = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu'
  .split(' ')
  .map((name, i) => `Option ${i + 1} of twelve: ${name}`);

type Card = {
  req_id: string;
  title: string;
  body: string;
  choices: (string | { index: number; label: string; kind?: string; rule?: string })[];
  kind?: string;
  free_reply?: boolean;
  advice?: Record<string, unknown>;
};
const card = (req_id: string, title: string, body: string, choices: string[]): Card => ({
  req_id,
  title,
  body,
  choices,
});
const SHORT_CARD = card(
  'req-1',
  'The session asks a question',
  'Which database should the e2e migration target?',
  ['postgres', 'sqlite'],
);
/** A permission card whose always-allow rung writes a rule too long for any phone line. */
const PERMISSION_CARD: Card = {
  req_id: 'req-perm',
  kind: 'permission',
  title: 'bash wants to run a command in the release workspace',
  body: CODE_LINE_300,
  choices: [
    { index: 1, label: 'Yes' },
    {
      index: 2,
      label: 'Yes, and always allow commands like this one',
      kind: 'allow_always',
      rule: `bash:${CODE_LINE_300.slice(0, 120)}*`,
    },
    { index: 3, label: 'No' },
  ],
  free_reply: true,
};
const THREE_CARDS: Card[] = [
  SHORT_CARD,
  card('req-2', 'Second question from the session', 'Which port?', ['5432', '6432', '7432']),
  card('req-3', 'Third question from the session', 'Which host?', ['localhost']),
];
const LONG_TOOL = {
  version: 1,
  id: 'call_read_long',
  name: 'read',
  target: 'build/artifacts/box1/release/manifest.json',
  outcome: 'ok',
  summary: '1 file, 1 line',
  output: `${CODE_LINE_300}\n`,
};
/** A note read: a heading, bullets, inline code and a fence, which the row draws as a document
 *  with its source one switch away, where the same shape of shell output stays monospace. */
const MD_TOOL = {
  version: 1,
  id: 'call_notes_md',
  name: 'notes',
  target: 'read shared-model-viewer-package',
  outcome: 'ok',
  summary: 'the package note',
  output: [
    '# shared-model-viewer',
    '',
    'The loader both viewers share.',
    '',
    '- glTF and STL load through `loadAsync`',
    '- the pinned release is 0.169.0',
    '',
    '```ts',
    'const load = (path) => loader.loadAsync(path);',
    '```',
    '',
  ].join('\n'),
};
/** Twenty lines of one file's change: a line too long for any screen, more lines than its card
 *  shows at once, so the diff both scrolls in its own box and folds behind its control. */
const DIFF_LINES = Array.from({ length: 20 }, (_, i) => {
  if (i === 3) {
    return { op: 'del', old: 4, new: null, text: CODE_LINE_300 };
  }
  if (i === 4 || i === 5) {
    return {
      op: 'add',
      old: null,
      new: i,
      text: '    sha256sum build/artifacts/box1/release/manifest.json',
    };
  }
  return { op: 'context', old: i + 1, new: i + 2, text: `    entry ${i + 1}` };
});
const DIFF_TOOL = {
  version: 1,
  id: 'call_edit_long',
  name: 'edit',
  target: 'build/artifacts/box1/release/manifest.json',
  outcome: 'ok',
  summary: '1 file',
  output: '',
  edits: [
    {
      path: 'build/artifacts/box1/release/manifest.json',
      created: false,
      added: 2,
      removed: 1,
      truncated: false,
      hunks: [{ old_start: 1, old_lines: 20, new_start: 1, new_lines: 21, lines: DIFF_LINES }],
    },
  ],
};
/** The tool row's payload panel: arguments past the fold, and an output too long to show whole. */
const PAYLOAD_ARGS = Object.fromEntries([
  ['path', 'build/artifacts/box1/release/manifest.json'],
  ['from', 1],
  ['to', 4000],
  ...Array.from({ length: 9 }, (_, i) => [
    `note_${i + 1}`,
    `line ${i + 1} of the call's arguments`,
  ]),
]);
const PAYLOAD_TOOL = {
  version: 2,
  id: 'call_read_payload',
  name: 'read',
  target: 'build/artifacts/box1/release/manifest.json',
  outcome: 'ok',
  summary: '1 file, 1 line',
  output: `${CODE_LINE_300}\n`,
  args: PAYLOAD_ARGS,
  args_bytes: 512,
  args_truncated: false,
  output_bytes: 10900,
  output_truncated: true,
  spill: '0123456789abcdef',
};
/** The whole call the payload route answers for that fence: what `Load full` puts on screen. */
const PAYLOAD_WHOLE = {
  version: 1,
  id: PAYLOAD_TOOL.id,
  name: PAYLOAD_TOOL.name,
  target: PAYLOAD_TOOL.target,
  outcome: 'ok',
  args: PAYLOAD_ARGS,
  args_bytes: PAYLOAD_TOOL.args_bytes,
  args_truncated: false,
  output: Array.from({ length: 30 }, (_, i) => `   ${i + 1}| a whole line of the call`).join('\n'),
  output_bytes: PAYLOAD_TOOL.output_bytes,
  full: true,
};
const LONG_CARD = {
  version: 1,
  kind: 'question',
  title: TITLE_200,
  body: BODY_200,
  because: 'the schema depends on it',
  target: '',
  options: [
    { number: 1, label: 'postgres', option_id: null, kind: 'choice', disabled: false },
    { number: 2, label: 'sqlite', option_id: null, kind: 'choice', disabled: false },
  ],
  options_note: '',
  reply: true,
  free_text: true,
  settled: false,
  note: '',
};

/** E2E_VIEWPORTS runs a round at other sizes than the gate's. */
const VIEWPORTS: [number, number][] = viewports(process.env.E2E_VIEWPORTS) ?? [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
/** The foldable phone open: run only for the rows marked `fold`. */
const FOLD_VIEWPORTS: [number, number][] = [[884, 1104]];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

type Seats = {
  tool: string;
  payload: string;
  named: string;
  mdTool: string;
  header: string;
  diff: string;
  line: string;
  longSeat: string;
  islandLong: string;
  islandCyr: string;
  elsewhere: string;
  stl: string;
  cad: string;
  mermaid: string;
  drawio: string;
  readme: string;
  mcpApp: string;
  games: string;
  street: string;
  svg: string;
  mermaidEdited: string;
  mermaidTextOnly: string;
  proposal: string;
  refused: string;
  refusalComposer: string;
  noReply: string;
  silentTurn: string;
  oldDeadline: string;
  unanswered: string;
  mediaImage: string;
  mediaFiles: string;
  mediaPictures: string;
  mediaErrors: string;
  nativeApproval: string;
  nativeValue: string;
  noticeError: string;
  noticeInfo: string;
  nativeLong: string;
  webRun: string;
  diffAbs: string;
  navLong: string;
  mixedTurn: string;
  everyRow: string;
  notes: string;
  oldParts: string;
};

/** The old-format chat `seed-old-letibot.sh` writes: every fence raw in the text, read as parts. */
const OLD_PARTS_CHAT = '6f1d3e1a-5c3b-4a51-9a3e-0000000000a4';

const header = (page: Page) => page.locator('[data-chat-pane-portal="0"] > div').first();
const composer = (page: Page) => page.getByTestId('composer-surface').first();
const dock = (page: Page) => page.getByTestId('card-dock');
const island = (page: Page) => page.getByTestId('card-island');
const chatLayers = (page: Page) => [header(page), island(page), dock(page), composer(page)];

/**
 * Two nodes of the mermaid chat's diagram selected in select mode, from a clean selection
 * (the chat is shared by every viewport's test); `attach` adds them to the prompt as well.
 */
async function selectTwoNodes(page: Page, attach: boolean) {
  /* A diagram that holds a selection is drawn inline, not as a picture. */
  await expect(
    page
      .getByRole('img', { name: 'Mermaid diagram' })
      .or(page.getByTestId('mermaid-inline-svg'))
      .first(),
  ).toBeVisible({ timeout: 30_000 });
  const clear = page.getByTestId('selection-chip-clear');
  while ((await clear.count()) > 0) {
    await clear.first().click();
    await page.waitForTimeout(200);
  }
  await page.getByTestId('mermaid-select-toggle').first().click();
  const node = (id: string) => page.locator(`[data-sel-path="node/${id}"]`).first();
  await node('Start').click();
  await node('Check').click({ modifiers: ['Shift'] });
  await expect(page.getByTestId('selection-chip')).toContainText('2 nodes');
  if (attach) {
    await node('Check').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Add selection to prompt' }).click();
    await expect(page.getByTestId('selection-attached')).toBeVisible();
  }
  await page.mouse.move(0, 0);
}

/** Clears whatever an earlier viewport's test left selected in the shared chat. */
async function clearSelection(page: Page) {
  const clear = page.getByTestId('selection-chip-clear');
  while ((await clear.count()) > 0) {
    await clear.first().click();
    await page.waitForTimeout(200);
  }
}

/** Postgres and Redis selected in the draw.io chat's diagram, in select mode. */
async function selectTwoShapes(page: Page) {
  const frame = page.frameLocator('[data-testid="drawio-frame"]').first();
  const shape = (id: string) => frame.locator(`[data-cell-id="${id}"]`).first();
  await expect(shape('pg')).toBeVisible({ timeout: 45_000 });
  await clearSelection(page);
  await page.getByTestId('drawio-select-toggle').first().click();
  await shape('pg').click({ force: true });
  await shape('redis').click({ force: true, modifiers: ['Shift'] });
  await expect(page.getByTestId('selection-chip')).toContainText('2 shapes');
  await expect(frame.locator('[data-sel-outline]')).toHaveCount(2);
  await page.mouse.move(0, 0);
}

/** Words of the reply selected the way a person's selection leaves them, "Add to prompt" up. */
async function selectReplyWords(page: Page) {
  await clearSelection(page);
  const surface = page
    .getByTestId('text-select-surface')
    .filter({ hasText: 'The draft keeps the install steps short' })
    .last();
  await surface.evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf('install steps short') ?? -1;
      if (at >= 0) {
        (node.parentElement as Element).scrollIntoView({ block: 'center' });
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 'install steps short'.length);
        document.getSelection()?.removeAllRanges();
        document.getSelection()?.addRange(range);
        return;
      }
    }
  });
  await expect(page.getByTestId('text-selection-add')).toBeVisible();
}

/** The README artifact open in the panel with its second paragraph added to the prompt. */
async function selectArtifactParagraph(page: Page) {
  await clearSelection(page);
  await page
    .getByRole('button', { name: /README/ })
    .first()
    .click();
  const preview = page.getByTestId('artifact-text-preview');
  await expect(preview).toContainText('Atlas is a chat app', { timeout: 30_000 });
  await preview.evaluate((root) => {
    const p = Array.from(root.querySelectorAll('p')).find((el) =>
      el.textContent?.startsWith('Atlas is a chat app'),
    );
    if (p) {
      const range = document.createRange();
      range.selectNodeContents(p);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
    }
  });
  await page.getByTestId('text-selection-add').click();
  await expect(page.getByTestId('selection-chip')).toContainText('lines 3-4 - README');
}

/**
 * The street chat's picture with its editor open, from a clean selection. `region` drags a
 * rectangle around the car first; `wand` leaves the wand tool and its slider showing.
 */
async function openImageEditor(page: Page, { region, wand }: { region: boolean; wand: boolean }) {
  const picture = page.getByRole('button', { name: /^View .* in dialog$/ }).last();
  await picture.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      picture
        .locator('img')
        .first()
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  const clear = page.getByTestId('selection-chip-clear');
  while ((await clear.count()) > 0) {
    await clear.first().click();
    await page.waitForTimeout(200);
  }
  await page.getByTestId('image-select-open').last().click();
  const box = page.getByTestId('image-select-box');
  await expect(box).toBeVisible();
  if (region) {
    await page.getByTestId('image-tool-rect').click();
    const b = (await box.boundingBox())!;
    /* The car: 200,180 120x60 on the 480x300 street. */
    const at = (x: number, y: number): [number, number] => [
      b.x + (x / 480) * b.width,
      b.y + (y / 300) * b.height,
    ];
    await page.mouse.move(...at(190, 170));
    await page.mouse.down();
    await page.mouse.move(...at(330, 250), { steps: 6 });
    await page.mouse.up();
    await expect(page.getByTestId('image-select-label')).toContainText('region');
  }
  if (wand) {
    await page.getByTestId('image-tool-wand').click();
    await expect(page.getByTestId('image-tolerance')).toBeVisible();
  }
}

/**
 * A diagram the model edited past the selection: the version strip at v2 with the
 * `also changed` note and Undo.
 */
async function editedDiagramChat(s: Session): Promise<string> {
  const id = await startChat(s, 'draw the flow e2e-mermaid');
  const { page } = s;
  await expect(page.getByRole('img', { name: 'Mermaid diagram' }).first()).toBeVisible({
    timeout: 45_000,
  });
  await page.getByTestId('mermaid-select-toggle').first().click();
  await page.locator('[data-sel-path="node/Check"]').first().click();
  await expect(page.getByTestId('selection-chip')).toContainText('1 node');
  await send(page, 'make this red sel-e2e-also');
  await waitForAnswer(s, id, 'also changed: e2e done', 60_000);
  return id;
}

/**
 * The street picture's edit dialog with one tool chosen. Recolour also taps the sky, so its
 * options row carries the hint, swatches, slider, lightness and Apply: the widest it gets.
 */
async function openImageEdit(page: Page, tool: 'recolour' | 'pen') {
  const picture = page.getByRole('button', { name: /^View .* in dialog$/ }).last();
  await picture.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      picture
        .locator('img')
        .first()
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  await page.getByTestId('image-edit-open').last().click();
  const box = page.getByTestId('image-edit-box');
  await expect(box).toBeVisible();
  await page.getByTestId(`image-edit-tool-${tool}`).click();
  if (tool === 'recolour') {
    /* The options row may wrap to a second line and shrink the stage; tap where the box settled. */
    await page.waitForTimeout(300);
    const b = (await box.boundingBox())!;
    await page.mouse.click(b.x + b.width * 0.1, b.y + b.height * 0.05);
    await expect(page.getByTestId('image-edit-recolour-apply')).toBeEnabled();
  }
  /* The rows move once a tool is picked; a pointer left there reads as a hover. */
  await page.mouse.move(0, 0);
}

/**
 * The street picture with a model edit waiting as a proposal: the car selected and a replace
 * asked as a proposal, once; later rows find the card already there.
 */
async function openImageProposal(page: Page) {
  const card = page.getByTestId('image-proposal');
  if ((await card.count()) === 0) {
    if ((await page.getByTestId('selection-chip').count()) === 0) {
      await openImageEditor(page, { region: true, wand: false });
      await page.getByTestId('image-select-done').click();
    }
    await send(page, 'replace the car with a bicycle sel-e2e-propose');
    await expect(card).toBeVisible({ timeout: 60_000 });
  }
  await card.scrollIntoViewIfNeeded();
  await page.mouse.move(0, 0);
}

/** The run's group: its header and, opened, its rail of rows and thoughts. */
const toolGroup = (page: Page) => page.locator('[data-fold-root]').first();

/** Open every group and edit row: an edit is a native `edit_file` row, and its diff cards sit
 *  in the row's own panel. A lone call's panel is already open. */
async function openDiffRows(page: Page) {
  await openToolGroups(page);
  const buttons = page.getByTestId('tool-call').getByRole('button');
  for (const button of await buttons.all()) {
    if ((await button.getAttribute('aria-expanded')) === 'false') {
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
    }
  }
  await expect(page.getByTestId('file-diff').first()).toBeVisible();
}

/** The seat's session row with its worktree, so diff card paths read relative to it. */
async function seedWorkspace(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/sessions', {
    data: {
      sessions: [
        {
          id: 'e2e-session-id',
          model_id: DEFAULT_SEATS[0],
          workspace: '/home/alex/projects/app',
          state: 'idle',
          live: true,
          remote_control: true,
        },
      ],
    },
  });
  expect(seeded.ok(), `seed sessions: ${seeded.status()}`).toBeTruthy();
}

/** The thread wheeled halfway up, so the rail's mark sits mid-column with rows on both sides. */
async function scrollRailMidway(page: Page) {
  const scroller = page
    .locator('.scrollbar-gutter-stable')
    .filter({ has: page.locator('#messages-end') });
  await scroller.evaluate((el) => {
    el.scrollTop = el.scrollHeight / 2;
  });
  await page.waitForTimeout(300);
}

/** The cards of the first opened edit row, in the panel that holds them. */
const diffCards = (page: Page) => page.getByTestId('file-diff').first().locator('..');

/** The chat's verbosity, stored as its own control stores it (the TUI's name for the set), then
 *  the page re-read. */
async function setVerbosity(page: Page, name: string) {
  const id = conversationId(page);
  await page.evaluate(
    ([chat, chosen]) => localStorage.setItem('verbosityByChat', JSON.stringify({ [chat]: chosen })),
    [id, name],
  );
  await page.reload();
  await expect(page.getByTestId('text-input')).toBeVisible();
  const level = name.startsWith('custom') ? 'custom' : name;
  const button = page.getByTestId('verbosity-button');
  if (await button.isVisible().catch(() => false)) {
    await expect(button).toHaveAttribute('data-level', level);
  }
}

/** A run the reader folded by hand: runs open one row per call at the default verbosity. */
async function foldToolGroup(page: Page) {
  const button = toolGroup(page).locator('button').first();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
}

/** The verbosity menu: the header's own on a wide screen, the overflow menu's section on a phone. */
async function openVerbosity(page: Page) {
  const button = page.getByTestId('verbosity-button');
  if (await button.isVisible().catch(() => false)) {
    await button.click();
  } else {
    /* The phone overflow opens the ladder in place, from one Verbosity row. */
    await page.getByTestId('header-overflow-menu').click();
    await page.getByTestId('header-section-detail').click();
  }
  await expect(page.getByRole('menuitemradio', { name: /^Normal -/ })).toBeVisible();
}

/** One verbosity reflow row per set, over the chat that holds every row kind. `focus` is false
 *  for a set that leaves only prose and notices, which hold nothing the Tab key stops at. */
const verbosityRow = (name: string, id: string, focus = true): Feature => ({
  id,
  chat: 'everyRow',
  live: true,
  cards: {},
  arrange: async (page) => {
    await setVerbosity(page, name);
    await expect(lastBody(page)).toContainText('All rows drawn.');
  },
  surface: lastBody,
  layers: chatLayers,
  allowEllipsis: (page) => [page.getByTestId('file-diff-dir'), page.getByTestId('thought-preview')],
  focus,
});

/**
 * The session's controls as a person reaches them: the phone's one overflow menu, opened at its top
 * list or at one of its sections, or on a wide header the mode chip's own menu.
 */
async function openOverflow(page: Page, section: 'mode' | 'commands' | null) {
  const overflow = page.getByTestId('header-overflow-menu');
  if (await overflow.isVisible().catch(() => false)) {
    await overflow.click();
    if (section != null) {
      await page.getByTestId(`header-section-${section}`).click();
      await expect(page.getByTestId('header-section-back')).toBeFocused();
    }
  } else {
    await page.getByTestId('letibot-mode-chip').click();
  }
  await expect(shownMenu(page)).toBeVisible();
}

/** The menu on screen: closed menus stay mounted, hidden, after it in the page. */
const shownMenu = (page: Page) => page.locator('[role="menu"]:visible').last();

/** Open (or close) the one tool row's panel; the shared row's button toggles it. */
async function setToolExpanded(page: Page, expanded: boolean) {
  const row = page.getByTestId('tool-call').first();
  const button = row.getByRole('button').first();
  const isExpanded = (await button.getAttribute('aria-expanded')) === 'true';
  if (isExpanded !== expanded) {
    await button.click();
  }
  const payload = page.getByTestId('tool-payload').first();
  if (expanded) {
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(payload).toBeVisible();
  } else {
    await expect(button).toHaveAttribute('aria-expanded', 'false');
  }
  await chevronSettled(button);
}

/** A row's chevron turns over 200 ms: a shot taken before it settles catches it half way. */
async function chevronSettled(button: Locator) {
  await expect
    .poll(() =>
      button.evaluate((el) =>
        Array.from(el.querySelectorAll('svg')).every((svg) => svg.getAnimations().length === 0),
      ),
    )
    .toBe(true);
}

/** Show the one tool row's markdown pane: a document draws through the renderer, with no `<pre>`
 *  for the folded-row check to look for. */
async function showMarkdownOutput(page: Page) {
  const pane = page.getByTestId('tool-output-markdown').first();
  if (!(await pane.isVisible().catch(() => false))) {
    await page.getByTestId('tool-call').first().getByRole('button').first().click();
  }
  await expect(pane).toBeVisible();
  await chevronSettled(page.getByTestId('tool-call').first().getByRole('button').first());
}

/** A native agent's row, opened to the shared payload panel its cut output drew. */
async function openNativePanel(page: Page) {
  const row = page.getByTestId('tool-call').filter({ hasText: 'Read workspace notes' }).first();
  await expect(row, 'the native row is there').toBeVisible();
  const toggle = row.getByRole('button').first();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  await expect(
    page.getByTestId('tool-payload').first(),
    'the row opens the shared panel',
  ).toBeVisible();
}

/** Press the panel's Load full until the whole call replaces the preview. */
async function loadPayload(page: Page) {
  const whole = page
    .getByTestId('tool-payload-output-text')
    .filter({ hasText: '30| a whole line of the call' });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.getByTestId('tool-payload-load-full').click();
    const landed = await whole
      .first()
      .waitFor({ state: 'visible', timeout: 4000 })
      .then(() => true)
      .catch(() => false);
    if (landed) {
      return;
    }
  }
  await expect(whole.first()).toBeVisible();
}

/** The line a refused turn leaves in the history, as every member of the chat reads it. */
const refusalRow = (page: Page) =>
  page.locator('[data-system-turn="true"]').filter({ hasText: 'message was not sent' });

/** The chat's opener and nothing else, so a row refused on every run shoots one refusal. */
async function keepOnlyOpener(who: Who, id: string): Promise<void> {
  const { api } = await apiAs(who);
  const res = await api.get(`/api/messages/${id}`);
  const list: { messageId: string; isCreatedByUser?: boolean }[] = res.ok() ? await res.json() : [];
  const keep = list.find((m) => m.isCreatedByUser)?.messageId;
  for (const m of list) {
    if (m.messageId !== keep) {
      const del = await api.delete(`/api/messages/${id}/${m.messageId}`);
      expect(del.ok(), `clear ${m.messageId}: ${del.status()}`).toBeTruthy();
    }
  }
}

/** Edit the first turn of the chat and ask for it to run again. Forced: at a short landscape
 *  viewport the message-navigation rail sits over the row's own Edit button. */
async function editFirstTurnAndRerun(page: Page, next: string): Promise<void> {
  const turn = page.locator('.user-turn').first();
  await turn.hover();
  await turn.getByRole('button', { name: 'Edit' }).click({ force: true });
  await page.getByTestId('message-text-editor').fill(next);
  await page.getByRole('button', { name: 'Update & rerun' }).click();
}

/** A media row on screen with its items loaded: nothing is fetched until the row is in view, so
 *  every bucket is scrolled to first and every picture and clip is waited for. */
async function settleMedia(page: Page) {
  await settleMediaRows(page);
}

/** A model in the viewer: the card reads the item's bytes from the fork's route and loads its
 *  chunk once the row is on screen; the row is scrolled to first, then the card is waited for
 *  drawn, as the stl-stage row does. */
async function settleMediaStl(page: Page) {
  const card = page.getByTestId('stl-card').first();
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByTestId('stl-viewer').locator('canvas')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
}

/**
 * The rows a recovered turn reads back: prose, a monitor finding, a room message with a quote, a
 * held digest of two from a long room and a long seat. The mock answers them in head-api stack
 * 11's shape (`of`, `messages`), so each message is its own labelled line.
 */
const NOTES_SPILL =
  '/home/alex/.cache/letibot/gc/box1.home.example/s-1797541287947235456/tmp/spill';
const NOTES_HISTORY = () => {
  const now = Date.now();
  const turn = 't-notes-reflow#0';
  const row = (seq: number, role: string, text: string) => ({
    seq,
    role,
    text,
    ts: now - (10 - seq) * 1_000,
    turn_id: turn,
  });
  return [
    row(0, 'user', 'e2e-old-deadline read the notes'),
    row(
      2,
      'notice',
      [
        `[monitor] beyond the ask: wrote ${NOTES_SPILL}/touch-image-test.js outside the worktree;`,
        `added a skip to ${NOTES_SPILL}/${'scroll-shots-'.repeat(8)}.js;`,
        'wrote /home/alex/projects/app/web/wheel-test.js, and 3 more',
      ].join(' '),
    ),
    row(
      3,
      'notice',
      '#7471 [host] from letibot@staging (external) to all, evidence 535414944, announce\n> stack 10 (535414944) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. TUI user-story fixes, head-api `held` + board answer route.',
    ),
    row(
      4,
      'notice',
      [
        '[meanwhile] 2 room messages while you were idle:',
        `#7449 [${ROOM_LONG_ID}] from ${LONG_SEAT} (external) to all, passing by\n> the gate is green`,
        '#7450 [host] from letibot@staging (external) to all, announce\n> stack 11 deployed',
      ].join('\n\n'),
    ),
    row(5, 'assistant', 'Nothing pending.'),
  ];
};

/** The last reply of a chat, the message body a reader scrolls through. */
const lastBody = (page: Page) => page.getByTestId('message-body').last();

/**
 * The box's rooms, as the panel's owner reads them: a long id, a long line, a URL, a reply. These
 * sit above `FEATURES` because the feature table names them while the module is still evaluating.
 */
const ROOM_LONG_ID = `project/${'artifact-pipeline-review'.repeat(6).slice(0, 96)}`;
const ROOM_LINE_LONG = prose(BODY_200, 320);
const ROOM_LINE_URL = `the build log is at https://example.test/build/${'artifact/'.repeat(6)}manifest.json and the image is pushed`;
const ROOM_LINES = [
  { text: 'the gate is green', unread: false },
  { text: ROOM_LINE_LONG, unread: false },
  { text: ROOM_LINE_URL, unread: false },
  {
    text: 'Какую базу данных использовать для миграции артефактов?',
    author: LONG_SEAT,
    unread: false,
  },
  {
    text: 'say it again, with an answer long enough to wrap at any width',
    thread: 2,
    unread: false,
  },
];
const ROOMS_SEED = [
  { room: 'host', members: 3, lines: ROOM_LINES },
  { room: ROOM_LONG_ID, members: 5, lines: [{ text: 'the rooms are in the chat now' }] },
];

/** The rooms the panel shows, seeded after the reset that `seed` just did. */
async function seedRoomsState(
  mock: APIRequestContext,
  rooms: Record<string, unknown>[],
  over: Record<string, unknown> = {},
) {
  const seeded = await mock.post('/_mock/head/rooms', { data: { rooms, ...over } });
  expect(seeded.ok(), `seed rooms: ${seeded.status()}`).toBeTruthy();
}

const seedRooms = (mock: APIRequestContext) => seedRoomsState(mock, ROOMS_SEED);

/** A line with three pictures of three shapes and a long name, under the usual lines. */
const ROOM_PICTURES_SEED = [
  {
    room: 'host',
    members: 3,
    lines: [
      ...ROOM_LINES,
      {
        text: 'the dashboard before and after, and the phone view',
        unread: false,
        pictures: [
          { w: 640, h: 360, name: `${'dashboard-screenshot-'.repeat(4)}before.png` },
          { w: 300, h: 600, name: 'phone.png' },
          { w: 400, h: 400, name: 'after.png' },
        ],
      },
    ],
  },
];

/** A room taller than any screen, pictures near its end. */
const ROOM_LONG_SEED = [
  {
    room: 'host',
    members: 3,
    lines: [
      ...Array.from({ length: 24 }, (_, i) => ({
        text: `line ${i + 1} of a long room`,
        unread: false,
      })),
      {
        text: 'the two screens',
        unread: false,
        pictures: [
          { w: 640, h: 360, name: 'wide.png' },
          { w: 300, h: 600, name: 'tall.png' },
        ],
      },
      ...ROOM_LINES,
    ],
  },
];

/** The long room, opened: it stands on its newest line. */
async function openLongRoom(page: Page) {
  await openRoomsPanel(page);
  await page.getByTestId('letibot-room-row').first().click();
  await expect(page.getByTestId('letibot-room-message').last()).toBeInViewport();
}

/** The long room scrolled up, and a line said meanwhile: the pill, the reader where they were. */
async function newLinesPill(page: Page) {
  await openLongRoom(page);
  await page
    .getByTestId('letibot-room-messages')
    .locator('..')
    .evaluate((el) => {
      el.scrollTop = 0;
    });
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  await mock.post('/_mock/head/rooms/say', {
    data: { room: 'host', text: 'said while reading up' },
  });
  await mock.dispose();
  await expect(page.getByTestId('letibot-room-new-lines')).toBeVisible();
}

/** Open the host room and wait for its newest line's pictures to be drawn. */
async function openRoomPictures(page: Page) {
  await openRoomsPanel(page);
  await page.getByTestId('letibot-room-row').first().click();
  const thumbs = page.getByTestId('letibot-room-picture');
  await expect(thumbs).toHaveCount(3);
  /* A thumbnail asks for its bytes once it is in sight inside the room's own scroller. */
  for (let i = 0; i < 3; i++) {
    await thumbs.nth(i).scrollIntoViewIfNeeded();
  }
  await expect
    .poll(() =>
      thumbs.evaluateAll((all) =>
        all.every(
          (b) => ((b.querySelector('img') as HTMLImageElement | null)?.naturalWidth ?? 0) > 0,
        ),
      ),
    )
    .toBe(true);
}

/** The composer with two pictures picked and uploaded, one with a long name. */
async function pendingPictures(page: Page) {
  await openRoomsPanel(page);
  await page.getByTestId('letibot-room-row').first().click();
  await expect(page.getByTestId('letibot-room-messages')).toBeVisible();
  await page.getByTestId('letibot-room-file').setInputFiles([
    {
      name: `${'camera-roll-'.repeat(6)}0001.png`,
      mimeType: 'image/png',
      buffer: testPng(640, 360, [40, 120, 220]),
    },
    { name: 'phone.png', mimeType: 'image/png', buffer: testPng(300, 600, [200, 80, 40]) },
  ]);
  await expect(
    page.locator('[data-testid="letibot-room-pending-picture"][data-state="ready"]'),
  ).toHaveCount(2);
  await page.getByTestId('letibot-room-input').fill('the two screens');
}

/** The list a person reaches people from: named rooms, a quiet one, seats on two boxes, two dms. */
const PEOPLE_SEED = {
  seats: [
    { name: 'letibot@staging', id: 'staging/cc-1', kind: 'external', doing: TITLE_200 },
    { name: LONG_SEAT, id: 'staging/s-long', kind: 'session', label: CYR_TITLE },
    { name: 'dead@staging', id: 'staging/cc-2', kind: 'external' },
    { name: 'cc@box2', id: 'box2/cc-3', kind: 'external' },
    { name: 'operator', id: 'operator', kind: 'operator', box: 'staging' },
    // A person, two plumbing seats behind the infrastructure fold, and a seat with no box.
    { name: 'sam', id: 'sam', kind: 'operator', box: 'staging' },
    { name: '…5e1f0c2a@staging', id: 'staging/s-room-staging-5e1f0c2a', kind: 'session' },
    {
      name: '4242-project-0d1e2f3a4b5c-digest@staging',
      id: 'staging/s-4242',
      kind: 'session',
      label: '4242-project-0d1e2f3a4b5c-digest',
    },
    { name: 'orphan', id: 'orphan', seat_id: 'orphan', kind: 'external', box: '' },
  ],
};
const PEOPLE_ROOMS = [
  { room: 'host', members: 108, lines: ROOM_LINES },
  { room: ROOM_LONG_ID, label: 'artifact-pipeline-review', members: 75, lines: ROOM_LINES },
  {
    room: 'project/238970961014',
    label: 'wt-rag',
    members: 2,
    lines: [{ text: 'last month', ts: 1_700_000_000, unread: false }],
  },
];

async function seedPeople(mock: APIRequestContext) {
  await seedRoomsState(mock, PEOPLE_ROOMS, PEOPLE_SEED);
  for (const [author, text] of [
    ['letibot@staging', ROOM_LINE_LONG],
    [LONG_SEAT, ROOM_LINE_URL],
  ]) {
    const said = await mock.post('/_mock/head/rooms/say', {
      data: { room: 'dm', text, author, kind: 'external', to: 'operator' },
    });
    expect(said.ok(), `say dm: ${said.status()}`).toBeTruthy();
  }
}

const roomsPanel = (page: Page) => page.getByTestId('letibot-rooms-panel');

/** Everything a "waiting on me" list holds at once: each kind, long words, Cyrillic, a day's wait. */
const ATTENTION_SEED = {
  items: [
    {
      kind: 'external',
      id: 'external:staging/cc-1:1',
      since_ms: Date.now() - 50 * 3_600_000,
      title: TITLE_200,
      body: ROOM_LINE_URL,
      answer: 'none',
      seat: LONG_SEAT,
    },
    {
      kind: 'blocker',
      id: 'blocker:host:1',
      seq: 1,
      since_ms: Date.now() - 3 * 3_600_000,
      title: `${LONG_SEAT} is blocked`,
      body: BODY_200,
      answer: 'room',
      room: 'host',
      author: LONG_SEAT,
    },
    {
      kind: 'board',
      id: 'board:staging/cc-2:1',
      since_ms: 0,
      title: CYR_TITLE,
      body: 'Какую базу данных использовать для миграции артефактов?',
      answer: 'none',
      seat: 'dead@staging',
      options: ['postgres', 'sqlite'],
    },
    {
      kind: 'notice',
      id: 'notice:s-1:provider_rate_limit',
      since_ms: Date.now() - 20 * 60_000,
      title: TOOL,
      body: 'rate limited by the provider; retrying in 4m00s',
      answer: 'none',
      model: TOOL,
      code: 'provider_rate_limit',
    },
  ],
};

async function seedAttention(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/attention', { data: ATTENTION_SEED });
  expect(seeded.ok(), `seed attention: ${seeded.status()}`).toBeTruthy();
  await seedRoomsState(mock, [
    {
      room: 'host',
      members: 3,
      lines: [{ text: 'ship the rooms fix and the read marks', say: 'decision', unread: false }],
    },
  ]);
}

/** A digest pinned on the list, built by the app from what the mock holds. */
async function pinDigest(api: APIRequestContext) {
  const sent = await api.post('/api/letibot/digest/now', { data: { endpoint: 'letibot' } });
  expect(sent.ok(), `digest: ${sent.status()}`).toBeTruthy();
}

const attentionPanel = (page: Page) => page.getByTestId('letibot-attention-panel');

async function openAttentionPanel(page: Page) {
  const panel = attentionPanel(page);
  const rail = page.getByTestId('nav-panel-letibot-attention');
  const mounted = await rail
    .waitFor({ state: 'attached', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (mounted && (await rail.isVisible().catch(() => false))) {
    if (!(await panel.isVisible().catch(() => false))) {
      await rail.click();
    }
  } else {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Waiting on you' });
    await expect(item).toBeVisible();
    // Picked even when its panel is already the active one: the pick is what closes the menu.
    await item.click();
  }
  // The switcher fades out after a pick; the shot waits until it has left.
  await expect(page.locator('[role="menu"][data-leave]')).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('letibot-attention-item').first()).toBeVisible();
}

const signalSchedules = (page: Page) => page.getByTestId('letibot-signal-schedules');

async function openSignalSchedules(page: Page) {
  const user = page.getByTestId('nav-user');
  // Below the drawer breakpoint the account button lives in the closed drawer.
  if (!(await user.isVisible().catch(() => false))) {
    await page.getByTestId('header-open-sidebar-button').click();
  }
  await user.click();
  await page.getByTestId('nav-settings').click();
  const schedules = signalSchedules(page);
  // A phone's settings open on the list of tabs; the section is under General.
  const shown = await schedules
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (!shown) {
    await page.getByRole('tab', { name: 'General' }).click();
  }
  await expect(schedules).toBeVisible({ timeout: 15_000 });
  await schedules.scrollIntoViewIfNeeded();
}

/**
 * Open the rooms panel. Which affordance is on screen decides the path, not a width: from `md` the
 * rail's own button is drawn, below it the sidebar is a drawer reached through the header button and
 * the panel switcher, and at some widths in between the rail is mounted but hidden. The sidebar also
 * remembers the last open panel and both affordances are toggles, so an area already showing is left
 * showing rather than clicked shut.
 */
async function openRoomsPanel(page: Page) {
  const panel = roomsPanel(page);
  const rail = page.getByTestId('nav-panel-letibot-rooms');
  // The button only exists once the head has answered who this key is, so wait for it before deciding.
  const mounted = await rail
    .waitFor({ state: 'attached', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (mounted && (await rail.isVisible().catch(() => false))) {
    if (!(await panel.isVisible().catch(() => false))) {
      await rail.click();
    }
  } else {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Rooms' });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await item.click();
    }
  }
  await expect(panel).toBeVisible();
}

/** The drawer breakpoint is `max-width: 768px`, so 768 itself is a drawer. */
const isDrawerWidth = (page: Page) => (page.viewportSize()?.width ?? 1280) <= 768;

const railLabelsSurface = (page: Page) =>
  isDrawerWidth(page)
    ? page.locator('[role="menu"]').filter({ has: page.locator('[id="nav-panel-conversations"]') })
    : page.getByTestId('nav-rail');

/** Labels on, as a touch screen starts; on a phone, the switcher's menu open in the drawer. */
async function arrangeRailLabels(page: Page) {
  await page.evaluate(() => localStorage.setItem('railLabels', 'true'));
  await page.reload();
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  if (isDrawerWidth(page)) {
    await page.getByTestId('header-open-sidebar-button').click();
    await expect(
      page.locator('#mobile-drawer').getByTestId('nav-panel-letibot-rooms'),
    ).toBeAttached({ timeout: 15_000 });
    await page.getByTestId('panel-switcher-button').click();
    await expect(page.locator('[role="menu"] [id="nav-panel-letibot-rooms"]')).toBeVisible();
    // The popover settles before it is measured.
    await page.waitForTimeout(400);
    return;
  }
  const rail = page.getByTestId('nav-rail');
  await expect(rail).toHaveAttribute('data-labelled', '');
  await expect(rail.getByTestId('nav-panel-letibot-rooms')).toBeVisible({ timeout: 15_000 });
  await page.mouse.move(page.viewportSize()!.width - 1, page.viewportSize()!.height - 1);
}

/** Head projects for the chats list's Projects section: one live, one with a long name. */
const HEAD_PROJECTS = ['stroppy', 'letibot-artifacts-and-the-long-project-name', 'rano'].map(
  (name, at) => ({
    name,
    folders: { box3: `~/Projects/${name}` },
    keys: [`aa11bb22cc3${at}`],
    default_box: 'box3',
    model: '',
    mode: '',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 0,
    last_activity_ms: Date.now() - (at + 1) * 3_600_000,
    registered: true,
    sessions:
      at === 0
        ? [
            {
              id: 's-stroppy-sweep',
              title: 'tpcc-sweep',
              model_id: 'tpcc-sweep@box3',
              llm: 'darwin',
              workspace: '/home/alex/Projects/stroppy',
              host: 'box3',
              state: 'running',
              live: true,
              remote_control: true,
              last_activity_ms: Date.now() - 60_000,
              open_cards: 0,
              project: name,
            },
          ]
        : [],
    seats: [],
    rooms: [],
    board: [],
  }),
);

async function seedHeadProjects(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/projects', { data: { projects: HEAD_PROJECTS } });
  expect(seeded.ok(), `seed projects: ${seeded.status()}`).toBeTruthy();
}

const chatsProjectsSurface = (page: Page) =>
  page.getByTestId('sidebar-projects-section').filter({ visible: true });

/** The Chats panel with its Projects section: the drawer on a phone, the rail's Chats elsewhere. */
async function arrangeChatsProjects(page: Page) {
  await page.evaluate(() => sessionStorage.removeItem('letibot:open-project'));
  if (isDrawerWidth(page)) {
    await page.getByTestId('header-open-sidebar-button').click();
  } else {
    /* A short landscape screen starts with the panel folded to a sliver while Chats stays
       the pressed panel, so a head project row's width decides, not aria-pressed. */
    const chats = page.getByTestId('nav-rail').getByTestId('nav-panel-conversations');
    const firstRow = page.getByTestId('sidebar-letibot-project').first();
    await expect(firstRow).toBeAttached({ timeout: 15_000 });
    await expect(async () => {
      const box = await firstRow.boundingBox();
      if (!box || box.width < 100) {
        await chats.click();
      }
      await expect(
        page.getByTestId('sidebar-letibot-project').filter({ visible: true }),
      ).toHaveCount(HEAD_PROJECTS.length, { timeout: 3_000 });
    }).toPass({ timeout: 20_000 });
  }
  const rows = page.getByTestId('sidebar-letibot-project').filter({ visible: true });
  await expect(rows).toHaveCount(HEAD_PROJECTS.length, { timeout: 15_000 });
  await page.mouse.move(page.viewportSize()!.width - 1, page.viewportSize()!.height - 1);
}

/** The coordinator's seats as the Boards panel shows them: two seats, a long row and a long DM. */
const BOARD_SEAT = 'box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab';
const BOARD_SESSION = 'box2/s-head-seats';
const BOARD_FAR = 'box9/s-far';
const BOARDS_SEED = {
  seats: [
    {
      id: BOARD_SEAT,
      name: 'cc@box2',
      kind: 'cc-seat',
      box: 'box2',
      live: true,
      who: `cc@box2 · ${prose(BODY_200, 120)}`,
    },
    {
      id: BOARD_SESSION,
      name: 'sess@box2',
      kind: 'session',
      box: 'box2',
      live: false,
      who: 'sess@box2 · shipping the seats',
    },
    // A seat with no rows here, one on another box, and two plumbing seats behind the fold.
    { id: 'box2/cc-quiet', name: 'quiet@box2', kind: 'cc-seat', box: 'box2', live: true },
    {
      id: BOARD_FAR,
      name: 'the-idea-of-this-branch-is-long@box9',
      kind: 'session',
      box: 'box9',
      live: true,
      who: 'the-idea-of-this-branch-is-long@box9 · unknown: its daemon reports no facts',
      state: 'unknown',
      says: 'unknown: its daemon reports no facts',
    },
    {
      id: 'box2/s-gatekeeper-0a1b2c3d4e5f',
      name: 's-gatekeeper-0a1b2c3d4e5f@box2',
      kind: 'session',
      box: 'box2',
      live: true,
    },
    {
      id: 'box9/s-room-box9-5e1f0c2a',
      name: 's-room-box9-5e1f0c2a@box9',
      kind: 'session',
      box: 'box9',
      live: true,
    },
  ],
  boards: {
    [BOARD_SEAT]: [
      {
        content: prose(BODY_200, 160),
        status: 'in_progress',
        by: 'model',
        when: null,
        needs: [{ kind: 'row', content: 'write the golden' }],
      },
      { content: 'review the routes', status: 'pending', by: 'operator', when: null, needs: [] },
    ],
    [BOARD_SESSION]: [
      { content: 'ship the seats list', status: 'pending', by: 'model', when: null, needs: [] },
      {
        content: 'which schema for the seats',
        status: 'pending',
        by: 'model',
        when: null,
        needs: [{ kind: 'operator', content: '' }],
      },
    ],
    'box2/cc-quiet': [],
    'box2/s-gatekeeper-0a1b2c3d4e5f': [],
  },
  messages: {
    [BOARD_SEAT]: [
      { author: 'operator', kind: 'operator', to: 'cc@box2', text: ROOM_LINE_URL },
      {
        author: 'cc@box2',
        kind: 'external',
        to: 'operator',
        text: 'Какую базу данных использовать для миграции артефактов?',
      },
    ],
  },
};

/** The seats the panel shows, seeded after the reset that `seed` just did. */
async function seedBoards(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/seats', { data: BOARDS_SEED });
  expect(seeded.ok(), `seed seats: ${seeded.status()}`).toBeTruthy();
}

const boardsPanel = (page: Page) => page.getByTestId('letibot-boards-panel');

/** Open the boards panel: the rail's button where it is drawn, the drawer's switcher below it. */
async function openBoardsPanel(page: Page) {
  const panel = boardsPanel(page);
  const rail = page.getByTestId('nav-panel-letibot-boards');
  const mounted = await rail
    .waitFor({ state: 'attached', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (mounted && (await rail.isVisible().catch(() => false))) {
    if (!(await panel.isVisible().catch(() => false))) {
      await rail.click();
    }
  } else {
    await page.getByTestId('header-open-sidebar-button').click();
    await page.getByTestId('panel-switcher-button').click();
    const item = page.locator('[role^="menuitem"]', { hasText: 'Boards' });
    await expect(item).toBeVisible();
    await item.click();
    /* The popover fades out rather than leaving at once, and Playwright ignores opacity: wait
     * for it to leave the DOM, or the shot carries the menu painted over the panel. */
    await expect(page.locator('[role="menu"]').filter({ hasText: 'Boards' })).toBeHidden();
  }
  await expect(panel).toBeVisible();
}

/** A permission card with the guard's verdict: a long basis, two long cites and a non-answer. */
const ADVICE_CARD: Card = {
  ...PERMISSION_CARD,
  req_id: 'req-advice',
  advice: {
    consulted: true,
    would: 'ask',
    by: `guard-${'model-'.repeat(12)}v2`,
    basis: `${prose(BODY_200, 140)}. ${prose(TITLE_200, 160)}`,
    cites: [prose(BODY_200, 180), CODE_LINE_300.slice(0, 160)],
    unsure: 'between_thresholds',
    latency_ms: 12840,
  },
};

/** A room whose lines carry what this branch draws: a pin, refs, reactions and a filed row. */
const MARKS_SEAT = 'box2/cc-2e4a9c1b-8f3d-4a11-9b2c-0123456789ab';
const MARKS_ROOMS = [
  {
    room: 'host',
    members: 12,
    lines: [
      { text: ROOM_LINE_LONG, pinned: { by: 'operator', ms: 1_766_000_000_000 } },
      {
        text: 'the gate is red on box2: the link step ran out of disk',
        author: 'cc@box2',
        kind: 'external',
        refs: [
          { kind: 'evidence', id: CODE_LINE_300.slice(0, 64) },
          { kind: 'queue', id: 'm-1766412345-0f3a9c1e' },
        ],
        reactions: {
          '\u{1F44D}': ['operator', 'sess@box2', 'cc@box2'],
          '\u{1F440}': ['sess@box2'],
          '\u2753': ['writer@box2'],
        },
      },
      {
        text: `filed on cc@box2's board: ${prose(TITLE_200, 120)}`,
        author: 'operator',
        kind: 'operator',
        thread: 2,
        refs: [{ kind: 'todo', id: `${MARKS_SEAT}#${prose(TITLE_200, 120)} (from host#2)` }],
      },
      {
        text: 'Какую базу данных использовать для миграции артефактов?',
        pinned: { by: 'operator', ms: 1_766_000_100_000 },
      },
    ],
  },
];

async function seedMarks(mock: APIRequestContext) {
  await seedRoomsState(mock, MARKS_ROOMS);
  const seeded = await mock.post('/_mock/head/seats', { data: BOARDS_SEED });
  expect(seeded.ok(), `seed seats: ${seeded.status()}`).toBeTruthy();
}

/** Open the host room of the marks seed. */
async function openMarksRoom(page: Page) {
  await openRoomsPanel(page);
  await roomsPanel(page).locator('[data-testid="letibot-room-row"][data-room="host"]').click();
  await expect(page.getByTestId('letibot-room-pins')).toBeVisible();
}

/* Gap rows 5 and 6: the banners at the top of the app, over the header and the chat. */
const topBanners = (page: Page) => page.getByTestId('letibot-top-banners');
const bannerLayers = (page: Page) => [topBanners(page), header(page), island(page), composer(page)];

/* The banners hold the page's first Tab stops: start the walk from the top of the page, not from
 * wherever the arrange left the browser's focus starting point. */
const fromTop = (page: Page) => page.mouse.click(2, 2);

/** Three pinned announcements: a long one, a Cyrillic one and a short one, newest pin first. */
async function seedAnnouncements(mock: APIRequestContext) {
  const pin = (ago: number) => ({ by: 'operator', ms: Date.now() - ago });
  await seedRoomsState(mock, [
    {
      room: 'host',
      members: 4,
      lines: [
        { text: prose(BODY_200, 300), author: LONG_SEAT, say: 'announce', pinned: pin(1_000) },
        { text: `${CYR_TITLE}: перезапуск в 21:00`, say: 'announce', pinned: pin(2_000) },
        { text: 'back by 21:10', author: 'ops@box2', say: 'announce', pinned: pin(3_000) },
      ],
    },
  ]);
}

const marksLine = (page: Page, seq: number) =>
  roomsPanel(page).locator(`[data-testid="letibot-room-message"][data-seq="${seq}"]`);

/** Seats in every capability state, with the coordinator's long sentences. */
const CAPABILITY_SEATS = [
  {
    name: 'cc@box2',
    id: 'box2/cc-3',
    kind: 'external',
    box: 'staging',
    state: null,
    can_act: null,
  },
  {
    name: LONG_SEAT,
    id: 'staging/s-long',
    kind: 'session',
    state: 'rate_limited',
    can_act: false,
    until_ms_in: 47 * 60_000,
    says: `rate-limited, ${prose(BODY_200, 120)}`,
  },
  {
    name: 'wall@staging',
    id: 'staging/s-wall',
    kind: 'session',
    state: 'in_turn',
    can_act: true,
    says: 'in turn 14m',
    at_wall: true,
    ctx: { resident: 197000, window: 200000 },
  },
  {
    name: 'waits@staging',
    id: 'staging/s-waits',
    kind: 'session',
    state: 'waiting',
    can_act: true,
    waiting_on: ['2 approvals', 'an ask of cc@box2', prose(TITLE_200, 80)],
    says: 'waiting on 2 approvals',
  },
  {
    name: 'out@staging',
    id: 'staging/s-out',
    kind: 'session',
    state: 'provider_error',
    can_act: false,
    error: prose(BODY_200, 160),
    says: `provider error 3m ago: ${prose(BODY_200, 160)}`,
  },
  { name: 'busy@staging', id: 'staging/s-busy', kind: 'session', state: 'in_turn', can_act: true },
  {
    name: 'gone@staging',
    id: 'staging/s-gone',
    kind: 'session',
    state: 'stopped',
    can_act: false,
    says: 'stopped 2h ago',
  },
  { name: 'operator', id: 'operator', kind: 'operator', box: 'staging' },
];

const CAPABILITY_BOARDS = {
  ...BOARDS_SEED,
  seats: [
    {
      ...BOARDS_SEED.seats[0],
      state: 'rate_limited',
      can_act: false,
      until_ms_in: 9 * 60_000,
      says: `rate-limited, ${prose(BODY_200, 100)}`,
    },
    {
      ...BOARDS_SEED.seats[1],
      state: 'provider_error',
      can_act: false,
      error: '529 overloaded',
      says: `provider error 3m ago: ${prose(BODY_200, 160)}`,
    },
  ],
};

/**
 * The session's own controls, read the way a person reads them: the native selector is the SESSION
 * picker (it says "Session" and names the seat), and the two chips show the LLM the session runs
 * and the mode it stands in, never the bare words. A header with room for the chips shows them; a
 * phone has them gone, and the same rows live in the header's one overflow menu. The name is said
 * once: this renamed chat keeps its title, while a chat named after its seat leaves the slot empty.
 */
/** The session's model and mode reads answered 502, as a head that cannot reach the daemon does. */
async function readFailedChips(page: Page) {
  const failed = (error: string) => ({ status: 502, json: { error } });
  await page.route('**/api/letibot/models?*', (route) =>
    route.fulfill(failed('the daemon answered no `model` row')),
  );
  await page.route('**/api/letibot/modes?*', (route) =>
    route.fulfill(failed('the daemon answered no `model` row')),
  );
  await page.reload();
  await expect(page.getByTestId('text-input')).toBeVisible();
  const modelChip = page.getByTestId('letibot-model-chip');
  const modeChip = page.getByTestId('letibot-mode-chip');
  const folded = await modelChip
    .first()
    .waitFor({ state: 'attached', timeout: 5_000 })
    .then(() => false)
    .catch(() => true);
  if (folded) {
    await page.getByTestId('header-overflow-menu').click();
    await expect(
      page.getByRole('menuitem', { name: 'Model: The model list could not be read' }),
    ).toBeVisible();
    await page.getByTestId('header-section-mode').click();
    await expect(page.getByRole('menuitem', { name: 'The mode could not be read' })).toBeVisible();
    /* The surface checked is the top list, where the model failure is said. */
    await page.getByTestId('header-section-back').click();
    return;
  }
  for (const [chip, word, sentence] of [
    [modelChip, 'Model', 'The model list could not be read'],
    [modeChip, 'Mode', 'The mode could not be read'],
  ] as const) {
    await expect(chip).toHaveAttribute('data-state', 'error', { timeout: 15_000 });
    await expect(chip, 'the chip says its own word, not the failure').toHaveText(word);
    await expect(chip).toHaveAttribute('title', sentence);
    await expect(chip).toHaveAttribute('aria-label', `${word}: ${sentence}`);
  }
}

async function readSessionControls(page: Page, named: string) {
  const selector = page.getByTestId('model-selector-button');
  const title = page.getByTestId('header-conversation-title');
  await expect(selector, 'the native selector is the session picker').toHaveAttribute(
    'aria-label',
    'Session',
  );
  /* A phone header names the session by its title; the box stays in the tooltip. */
  const phone = (page.viewportSize()?.width ?? 1024) < 768;
  await expect(selector, 'it shows the session handle').toContainText(
    phone ? TOOL.split('@')[0] : TOOL,
  );
  await expect(title, 'a renamed chat keeps its own title').toHaveText('tool payload e2e');

  const modelChip = page.getByTestId('letibot-model-chip');
  const modeChip = page.getByTestId('letibot-mode-chip');
  /** Which way the header holds the chips is read off the header, not the viewport: a phone folds
   *  them, and a header that has to fold on its own width folds them the same way. */
  const folded = await modelChip
    .first()
    .waitFor({ state: 'attached', timeout: 2_000 })
    .then(() => false)
    .catch(() => true);
  if (folded) {
    await expect(modelChip, 'a folded header has no model chip of its own').toHaveCount(0);
    await expect(modeChip, 'nor a mode chip').toHaveCount(0);
    await page.getByTestId('header-overflow-menu').click();
    await expect(page.getByTestId('header-section-mode')).toContainText('Default');
    await page.getByTestId('header-section-mode').click();
    await expect(page.getByTestId('letibot-mode-default')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('header-section-back').click();
    /* One row names the model and opens the picker; the list is not poured into the overflow. */
    const modelRow = page.getByTestId('letibot-model-open');
    await expect(modelRow).toContainText('DeepSeek V4.1 Flash');
    await modelRow.click();
    await expect(page.getByTestId('letibot-llm-deepseek-v4.1-flash')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('letibot-model-sheet')).toBeHidden();
    await expect(page.locator('[role="menu"]').filter({ hasText: 'Subagents' })).toBeHidden();
  } else {
    await expect(modelChip, 'the model chip names the LLM the session runs').toHaveAttribute(
      'aria-label',
      'Model: DeepSeek V4.1 Flash',
    );
    await expect(modelChip, 'never the bare word').toHaveText('DeepSeek V4.1 Flash');
    await expect(modeChip, 'the mode chip names the point the session stands at').toHaveAttribute(
      'aria-label',
      'Mode: Default',
    );
    await expect(modeChip, 'never the bare word').toHaveText('Default');
  }

  // The chat named after its seat: the picker beside the title slot carries that name already.
  await page.goto(`/c/${named}`);
  await expect(page.getByTestId('text-input'), 'the chat is open').toBeVisible();
  await expect(selector, 'the picker still names the session').toContainText(
    phone ? TOOL.split('@')[0] : TOOL,
  );
  await expect(title, 'the seat name is not said a second time').toHaveCount(0);
}

/** Settings at its About tab, where the Android app link is. Below 768 the tab list is the first
 *  screen and the tab opens its detail. */
async function openAboutTab(page: Page) {
  const account = page.getByTestId('nav-user');
  const drawer = page.getByTestId('header-open-sidebar-button');
  // Below the drawer breakpoint the account button lives in the closed sidebar.
  await expect(account.or(drawer).filter({ visible: true }).first()).toBeVisible();
  if (!(await account.isVisible())) {
    await drawer.click();
  }
  await account.click();
  await page.getByTestId('nav-settings').click();
  await page.getByRole('tab', { name: 'About' }).click();
  await expect(page.getByTestId('about-android-app')).toBeVisible();
}

/** The chats earlier stream-wait rows left, titled by their prompt, moved to the trash. */
async function dropWaitChats(api: APIRequestContext) {
  const res = await api.get('/api/convos?limit=100');
  const listed = res.ok()
    ? ((await res.json()).conversations as { conversationId: string; title?: string | null }[])
    : [];
  for (const convo of listed.filter((c) => (c.title ?? '').startsWith('e2e-wait-first'))) {
    await api.delete('/api/convos', { data: { arg: { conversationId: convo.conversationId } } });
  }
}

type Feature = {
  /** The shot directory and the test's first word. */
  id: string;
  /** The conversation the test opens. */
  chat: keyof Seats;
  /** Whether that conversation is a letibot session (its event stream is awaited). */
  live?: boolean;
  /** The mock's state before the page opens: open cards per seat, every other seat empty. */
  cards?: Record<string, Card[]>;
  /**
   * The chat whose waiting cards the island shows. Rows without one run with the island down: a
   * card left waiting in another chat by an earlier spec is dismissed before the checks.
   */
  island?: keyof Seats;
  /** Anything the mock needs after that reset and before the page opens — the box's rooms, say. */
  before?: (mock: APIRequestContext) => Promise<void>;
  /** What the account needs through the app's own API once logged in — a pinned digest, say. */
  prepare?: (api: APIRequestContext) => Promise<void>;
  /** What the page does once the chat is open. */
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  layers?: (page: Page) => Locator[];
  allowScroll?: (page: Page) => Locator[];
  allowEllipsis?: (page: Page) => Locator[];
  /** Elements that must keep the stated width at this surface width, so a squeezed control's
   *  empty box cannot pass unseen. */
  minWidth?: (page: Page, surfaceWidth: number) => { locator: Locator; px: number; what: string }[];
  /** Also run at the foldable's open size. */
  fold?: boolean;
  /** Open a dock a short screen starts folded before `arrange`; by default when it is the surface. */
  unfold?: boolean;
  /** False when the surface is a line of plain text: nothing in it is a Tab stop. */
  focus?: boolean;
  /** Assertions of this row's own, after the shot and the reflow checks. */
  check?: (page: Page) => Promise<void>;
};

const FEATURES: Feature[] = [
  {
    id: 'dock-1-card',
    chat: 'line',
    live: true,
    cards: { [DOCK]: [SHORT_CARD] },
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'dock-3-cards',
    chat: 'line',
    live: true,
    cards: { [DOCK]: THREE_CARDS },
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'dock-12-options',
    chat: 'line',
    live: true,
    cards: {
      [DOCK]: [
        card(
          'req-long',
          TITLE_200,
          'Pick the build target for the quarterly release checklist, then confirm the checksum before signoff.',
          TWELVE,
        ),
      ],
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    // Twelve options and a reply: the reply row scrolls with the options, never over them.
    id: 'dock-12-options-reply',
    chat: 'line',
    live: true,
    cards: {
      [DOCK]: [
        {
          ...card(
            'req-long-reply',
            TITLE_200,
            'Pick the build target for the quarterly release checklist, then confirm the checksum before signoff.',
            TWELVE,
          ),
          free_reply: true,
        },
      ],
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    // The tall dock under the island: cards wait in another chat on purpose, so the island takes
    // its height out of the dock's on every run, whatever earlier specs left on the stack.
    id: 'dock-12-options-island',
    chat: 'line',
    live: true,
    cards: {
      [DOCK]: [
        card(
          'req-long',
          TITLE_200,
          'Pick the build target for the quarterly release checklist, then confirm the checksum before signoff.',
          TWELVE,
        ),
      ],
      [ISLAND]: THREE_CARDS,
    },
    island: 'islandLong',
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'dock-cyrillic',
    chat: 'line',
    live: true,
    cards: {
      [DOCK]: [
        card(
          'req-cyr',
          CYR_TITLE,
          'Какую базу данных использовать для миграции артефактов и где хранить реплики?',
          ['postgres', 'sqlite', 'третий вариант с очень длинным названием'],
        ),
      ],
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'dock-long-seat',
    chat: 'longSeat',
    live: true,
    cards: { [LONG_SEAT]: [SHORT_CARD] },
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'dock-hidden-pill',
    chat: 'line',
    live: true,
    cards: { [DOCK]: THREE_CARDS },
    unfold: true,
    arrange: async (page) => {
      await page.getByTestId('card-hide').click();
    },
    surface: (page) => page.getByTestId('card-pill'),
    layers: chatLayers,
  },
  {
    // Folded, the dock is one line: a count, the card's title and the way back.
    id: 'dock-collapsed',
    chat: 'line',
    live: true,
    cards: { [DOCK]: THREE_CARDS },
    arrange: async (page) => {
      await page.getByTestId('card-collapse').click();
      await expect(page.getByTestId('card-dock')).toHaveAttribute('data-collapsed', 'true');
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    // As the dock first draws with no send behind it: folded to one line at every size.
    id: 'dock-default',
    chat: 'line',
    live: true,
    cards: { [DOCK]: THREE_CARDS },
    unfold: false,
    arrange: async (page) => {
      await expect(dock(page)).toBeVisible({ timeout: 30_000 });
      await expect(dock(page)).toHaveAttribute('data-collapsed', 'true');
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'dock-0-cards',
    chat: 'tool',
    live: true,
    cards: {},
    surface: composer,
    layers: chatLayers,
  },
  {
    id: 'approval-pinned',
    chat: 'nativeApproval',
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'approval-edit-open',
    chat: 'nativeApproval',
    arrange: async (page) => {
      await dock(page).locator('[data-testid^="card-choice-"]', { hasText: 'Edit' }).click();
      await expect(page.getByTestId('card-edit-input')).toBeVisible();
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'approval-collapsed',
    chat: 'nativeApproval',
    arrange: async (page) => {
      await page.getByTestId('card-collapse').click();
      await expect(dock(page)).toHaveAttribute('data-collapsed', 'true');
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'approval-line',
    chat: 'nativeApproval',
    surface: (page) => page.locator('[data-testid="card"][data-card-kind="permission"]').last(),
    layers: chatLayers,
  },
  {
    id: 'approval-value',
    chat: 'nativeValue',
    surface: dock,
    layers: chatLayers,
  },
  {
    id: 'approval-edit-invalid',
    chat: 'nativeApproval',
    arrange: async (page) => {
      await dock(page).locator('[data-testid^="card-choice-"]', { hasText: 'Edit' }).click();
      await page.getByTestId('card-edit-input').fill('{');
      await expect(page.getByTestId('card-edit-invalid')).toBeVisible();
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    // The resume route fails once: the typed reply stays and the error sits under it.
    id: 'approval-send-error',
    chat: 'nativeApproval',
    arrange: async (page) => {
      await page.route('**/api/agents/chat/resume', (route) =>
        route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }),
      );
      await page.getByTestId('card-reply-input').fill('Use the staging bucket instead');
      await page.getByTestId('card-reply-send').click();
      await expect(page.getByTestId('card-error')).toBeVisible();
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    // The route says the request is gone: every decision locks and Refresh sits by the error.
    id: 'approval-expired',
    chat: 'nativeApproval',
    arrange: async (page) => {
      await page.route('**/api/agents/chat/resume', (route) =>
        route.fulfill({ status: 409, contentType: 'application/json', body: '{}' }),
      );
      await dock(page).locator('[data-testid^="card-choice-"]', { hasText: 'Approve' }).click();
      await expect(page.getByTestId('card-refresh')).toBeVisible();
    },
    surface: dock,
    layers: chatLayers,
  },
  {
    // Staging has no remembered tools: the pause the page reads (stream or status) is made to say
    // the call is remembered across chats, and the resume is answered here, so the pause stays.
    id: 'approval-remembered',
    chat: 'nativeApproval',
    unfold: true,
    arrange: async (page) => {
      await page.addInitScript(() => {
        const own = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, 'responseText');
        Object.defineProperty(XMLHttpRequest.prototype, 'responseText', {
          get() {
            const text = own?.get?.call(this) as string;
            return text.replaceAll(
              '"review_configs":[{',
              '"review_configs":[{"remember_scope":"always",',
            );
          },
        });
      });
      await page.route('**/api/agents/chat/status/**', async (route) => {
        const response = await route.fetch();
        const body = (await response.json()) as Record<string, unknown>;
        const remember = (action: unknown) => {
          const payload = (action as { payload?: { review_configs?: object[] } } | undefined)
            ?.payload;
          if (payload?.review_configs) {
            payload.review_configs = payload.review_configs.map((config) => ({
              ...config,
              remember_scope: 'always',
            }));
          }
        };
        remember(body.pendingAction);
        remember((body.resumeState as { pendingAction?: unknown } | undefined)?.pendingAction);
        await route.fulfill({ response, json: body });
      });
      await page.route('**/api/agents/chat/resume', (route) =>
        route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }),
      );
      await page.reload();
      /* The reload is a new visit with no send behind the pause: its card waits folded. */
      await unfoldDock(page);
      await dock(page).locator('[data-testid^="card-choice-"]', { hasText: 'Approve' }).click();
      await expect(page.getByTestId('card-remembered-undo')).toBeVisible();
    },
    surface: (page) => page.getByTestId('card-remembered'),
    layers: (page) => [...chatLayers(page), page.getByTestId('card-remembered')],
  },
  {
    id: 'approval-remote-rule',
    chat: 'line',
    live: true,
    cards: { [DOCK]: [PERMISSION_CARD] },
    arrange: async (page) => {
      await dock(page).getByTestId('card-choice-2').click();
      await expect(page.getByTestId('card-rule-input')).toBeVisible();
    },
    surface: dock,
    layers: chatLayers,
    check: async (page) => {
      // The rule's actions stay at the card's foot however long the command above them is.
      await expectReachable([
        dock(page).getByTestId('card-rule-send'),
        dock(page).getByTestId('card-rule-cancel'),
      ]);
      const input = page.getByTestId('card-rule-input');
      const fontSize = (locator: Locator) =>
        locator.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      // At rest the rule reads at the command's size; a touch screen's 16px floor is for typing.
      expect(await fontSize(input), 'rule field at rest').toBe(
        await fontSize(dock(page).getByTestId('card-body')),
      );
      await input.focus();
      if (await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)) {
        expect(await fontSize(input), 'rule field while typing on touch').toBeGreaterThanOrEqual(
          16,
        );
      }
    },
  },
  {
    id: 'island-long-title',
    chat: 'elsewhere',
    cards: { [ISLAND]: THREE_CARDS },
    island: 'islandLong',
    surface: island,
    layers: chatLayers,
  },
  {
    id: 'island-cyrillic',
    chat: 'elsewhere',
    cards: { [REVIEW]: THREE_CARDS },
    island: 'islandCyr',
    surface: island,
    layers: chatLayers,
  },
  {
    /* The server's own banner stands above the app, so the pane and the header at its top move
       down by the banner's height. An island placed from the viewport's top then lies on the
       header: on a short landscape viewport it covers the title. The banner is the answer the
       restart banner gives; the page reloads onto it, and the island is the surface measured. A
       tall dock waits under it, so the dock's own cap has to follow the same header line. */
    id: 'island-banner',
    chat: 'line',
    live: true,
    cards: {
      [DOCK]: [
        card(
          'req-long',
          TITLE_200,
          'Pick the build target for the quarterly release checklist, then confirm the checksum before signoff.',
          TWELVE,
        ),
      ],
      [ISLAND]: THREE_CARDS,
    },
    island: 'islandLong',
    arrange: async (page) => {
      await page.route('**/api/banner', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            bannerId: 'reflow-restarting',
            message: RESTARTING_BANNER,
            displayFrom: '2020-01-01T00:00:00.000Z',
            displayTo: '2030-01-01T00:00:00.000Z',
            createdAt: '2020-01-01T00:00:00.000Z',
            updatedAt: '2020-01-01T00:00:00.000Z',
            isPublic: true,
            persistable: true,
          }),
        }),
      );
      await page.reload();
      await expect(page.getByText(RESTARTING_BANNER)).toBeVisible({ timeout: 20_000 });
      /* A reload drops the island's dismissals, so the pill shows whichever other chat on a seat
         with cards waits first (an earlier spec's may be there): the row measures the pill, not
         which chat it names. */
      await expect(island(page)).toBeVisible({ timeout: 20_000 });
    },
    surface: island,
    layers: chatLayers,
  },
  {
    id: 'card-line',
    chat: 'line',
    live: true,
    cards: { [DOCK]: [card('req-e2e-1', TITLE_200, BODY_200, ['postgres', 'sqlite'])] },
    surface: (page) => page.getByTestId('card').last(),
    layers: chatLayers,
  },
  {
    id: 'tool-row-collapsed',
    chat: 'tool',
    live: true,
    cards: {},
    arrange: (page) => setToolExpanded(page, false),
    surface: (page) => page.getByTestId('tool-call').first(),
    layers: chatLayers,
  },
  {
    id: 'tool-row-expanded',
    chat: 'tool',
    live: true,
    cards: {},
    arrange: (page) => setToolExpanded(page, true),
    surface: (page) => page.getByTestId('tool-payload').first(),
    layers: chatLayers,
  },
  {
    // A note read draws as a document: headings, bullets, inline code and a fence, with its source
    // one switch away, where the shell and code rows stay monospace.
    id: 'md-tool-row',
    chat: 'mdTool',
    live: true,
    cards: {},
    arrange: showMarkdownOutput,
    surface: (page) => page.getByTestId('tool-output-markdown').first(),
    layers: chatLayers,
  },
  {
    // The header over a long seat and a long title: the row must hold at every width, give the
    // title a readable measure, and keep a chip's value wider than its chevron.
    id: 'header',
    chat: 'header',
    live: true,
    cards: {},
    surface: header,
    layers: chatLayers,
    minWidth: (page, width) => [
      {
        locator: page.getByTestId('header-conversation-title'),
        // A 320px bar has room for 120px of picker and title together; from a tablet's pane the
        // title keeps a readable measure instead of the 79px it was cut to at 900.
        px: width >= 480 ? 120 : 40,
        what: 'the chat title',
      },
      {
        locator: page.locator('[data-testid="header-session-chips"] button span.truncate'),
        px: 24,
        what: 'a session chip value',
      },
    ],
  },
  {
    id: 'tool-group-collapsed',
    chat: 'webRun',
    live: true,
    cards: {},
    arrange: foldToolGroup,
    surface: toolGroup,
    layers: chatLayers,
  },
  {
    id: 'tool-group-expanded',
    chat: 'webRun',
    live: true,
    cards: {},
    arrange: (page) => setVerbosity(page, 'normal'),
    surface: toolGroup,
    layers: chatLayers,
    // A thought's first sentence cuts to an ellipsis on a narrow rail.
    allowEllipsis: (page) => [page.getByTestId('thought-preview')],
  },
  {
    id: 'verbosity-control',
    chat: 'everyRow',
    live: true,
    cards: {},
    arrange: openVerbosity,
    surface: (page) => page.getByRole('menuitemradio', { name: /^Normal -/ }).locator('..'),
    layers: chatLayers,
    // A menu is walked with the arrow keys, not Tab.
    focus: false,
  },
  verbosityRow('conversation', 'verbosity-conversation', false),
  verbosityRow('read-edits', 'verbosity-read-edits'),
  verbosityRow('terse', 'verbosity-terse'),
  verbosityRow('normal', 'verbosity-normal'),
  verbosityRow('loud', 'verbosity-loud'),
  verbosityRow('custom tools=open', 'verbosity-payloads'),
  {
    /* The phone overflow on a session chat: one row per group, the choices one tap in. */
    id: 'overflow-menu',
    fold: true,
    chat: 'line',
    live: true,
    cards: {},
    arrange: (page) => openOverflow(page, null),
    surface: shownMenu,
    layers: chatLayers,
    focus: false,
  },
  {
    /* The mode section: each point with what it lets through, in full. */
    id: 'overflow-mode',
    fold: true,
    chat: 'line',
    live: true,
    cards: {},
    arrange: (page) => openOverflow(page, 'mode'),
    surface: shownMenu,
    layers: chatLayers,
    focus: false,
  },
  {
    id: 'diff-card',
    chat: 'diff',
    live: true,
    cards: {},
    arrange: openDiffRows,
    surface: diffCards,
    layers: chatLayers,
    fold: true,
    // A folder cuts to an ellipsis; the file name beside it is kept whole.
    allowEllipsis: (page) => [page.getByTestId('file-diff-dir')],
  },
  {
    id: 'diff-card-highlight',
    chat: 'diffAbs',
    live: true,
    cards: {},
    before: seedWorkspace,
    arrange: openDiffRows,
    surface: diffCards,
    layers: chatLayers,
    // A folder cuts to an ellipsis; the file name and the outside tag beside it are kept whole.
    allowEllipsis: (page) => [page.getByTestId('file-diff-dir')],
  },
  {
    id: 'message-rail',
    chat: 'navLong',
    live: true,
    cards: {},
    arrange: scrollRailMidway,
    // The rail is drawn from md up; below that the thread itself is what must fit.
    surface: (page) =>
      (page.viewportSize()?.width ?? 0) >= 768
        ? page.getByRole('navigation', { name: 'Message navigation' })
        : page.locator('.scrollbar-gutter-stable').filter({ has: page.locator('#messages-end') }),
    layers: chatLayers,
    allowScroll: (page) => [page.locator('[data-message-nav-column]')],
  },
  {
    // Every part kind of a letibot turn, grouped and alternating: our cards spaced as native ones.
    id: 'parts-mixed',
    chat: 'mixedTurn',
    live: true,
    cards: {},
    arrange: (page) => settleMedia(page),
    surface: lastBody,
    layers: chatLayers,
    allowEllipsis: (page) => [page.getByTestId('file-diff-dir')],
  },
  {
    // An old reply stored with its fences raw: the read hands over a tool row, a notice, the file
    // list and a card line, drawn by the same parts a live turn uses.
    id: 'old-parts-turn',
    chat: 'oldParts',
    live: true,
    cards: {},
    surface: (page) =>
      page.getByTestId('message-body').filter({ has: page.getByTestId('file-changes') }),
    layers: chatLayers,
    allowEllipsis: (page) => [page.getByTestId('file-diff-dir')],
  },
  {
    // A card saved before cards were fences: the same card line, rebuilt on read.
    id: 'old-parts-legacy-card',
    chat: 'oldParts',
    live: true,
    cards: {},
    surface: (page) => page.getByTestId('message-body').filter({ hasText: 'Before the deploy.' }),
    layers: chatLayers,
  },
  {
    // The harness's notes in a recovered turn: quiet lines with a chip, not the answer's prose.
    id: 'transcript-notes',
    chat: 'notes',
    live: true,
    cards: {},
    before: seedWorkspace,
    fold: true,
    // Room and sender chips and a folded note's preview cut to an ellipsis; a tap opens them whole.
    allowEllipsis: (page) => [
      page.getByTestId('notice-room'),
      page.getByTestId('notice-from'),
      page.getByTestId('notice-text'),
    ],
    // The notes are notice parts of the turn, beside its prose: the turn's body is the surface.
    surface: (page) =>
      page
        .getByTestId('message-body')
        .filter({ has: page.locator('[data-note="true"], [data-testid="background-group"]') })
        .last(),
    layers: chatLayers,
  },
  {
    // The same notes opened: the monitor note reads whole, one path tapped to its full length.
    id: 'transcript-notes-open',
    chat: 'notes',
    live: true,
    cards: {},
    before: seedWorkspace,
    fold: true,
    arrange: async (page) => {
      // A run of background turns is folded: open it, then the note.
      const summary = page.getByTestId('background-summary').last();
      if ((await summary.count()) > 0 && (await summary.getAttribute('aria-expanded')) !== 'true') {
        await summary.click();
      }
      const monitor = page.locator('[data-note="true"][data-kind="monitor"]').last();
      await monitor.locator('summary').click();
      await monitor.getByTestId('notice-path').first().click();
      await expect(monitor).toHaveAttribute('open', '');
    },
    surface: (page) => page.locator('[data-note="true"][data-kind="monitor"]').last(),
    layers: chatLayers,
    allowEllipsis: (page) => [page.getByTestId('notice-room'), page.getByTestId('notice-from')],
  },
  {
    // The composer's ring on a letibot chat, open: head-api's figures and the session's /compact.
    id: 'context-ring',
    chat: 'notes',
    live: true,
    cards: {},
    before: async (mock) => {
      const shaped = await mock.post('/_mock/head/status', {
        data: {
          [DEFAULT_SEATS[0]]: { state: 'idle', resident: 424_000, window: 524_288, cached_pct: 99 },
        },
      });
      expect(shaped.ok(), `shape status: ${shaped.status()}`).toBeTruthy();
    },
    arrange: async (page) => {
      await page.getByTestId('token-usage').click();
      await expect(page.getByTestId('letibot-compact')).toBeVisible({ timeout: 15_000 });
      // The card fades in: the shot waits for it to stand opaque.
      await page.waitForTimeout(600);
    },
    surface: (page) => page.getByTestId('token-usage-card'),
    layers: (page) => [header(page), island(page), dock(page)],
    fold: true,
  },
  {
    id: 'tool-payload',
    chat: 'payload',
    live: true,
    cards: {},
    arrange: (page) => setToolExpanded(page, true),
    surface: (page) => page.getByTestId('tool-payload').first(),
    layers: chatLayers,
  },
  {
    id: 'tool-payload-loaded',
    chat: 'payload',
    live: true,
    cards: {},
    before: async (mock) => {
      await mock.post('/_mock/head/tool-full', { data: PAYLOAD_WHOLE });
    },
    arrange: async (page) => {
      await setToolExpanded(page, true);
      await loadPayload(page);
    },
    surface: (page) => page.getByTestId('tool-payload').first(),
    layers: chatLayers,
  },
  {
    id: 'tool-payload-native',
    chat: 'nativeLong',
    arrange: (page) => openNativePanel(page),
    surface: (page) => page.getByTestId('tool-payload').first(),
    layers: chatLayers,
  },
  {
    id: 'stl-stage',
    chat: 'stl',
    // The viewer mounts only once its stage is within 200px of the viewport (useInView), then
    // draws; the stage is measured drawn, as 10-stl measures it.
    arrange: async (page) => {
      const card = page.getByTestId('stl-card').first();
      await card.scrollIntoViewIfNeeded();
      await expect(card.getByTestId('stl-viewer').locator('canvas')).toBeVisible({
        timeout: 30_000,
      });
      await page.waitForTimeout(1_500);
    },
    surface: (page) => page.getByTestId('stl-card').first(),
    layers: chatLayers,
  },
  {
    id: 'cad-card',
    chat: 'cad',
    // The card mounts and fetches the vendored viewer only once in view (useInView), then draws
    // inside its sandboxed frame.
    arrange: async (page) => {
      const surface = page.getByTestId('cad-card').first();
      await surface.scrollIntoViewIfNeeded();
      await expect(surface.getByTestId('cad-loading')).toHaveCount(0, { timeout: 90_000 });
      await expect(page.frameLocator('[data-testid="cad-frame"]').locator('canvas')).toBeVisible({
        timeout: 60_000,
      });
      await page.waitForTimeout(1_500);
    },
    surface: (page) => page.getByTestId('cad-card').first(),
    layers: chatLayers,
  },
  {
    id: 'mermaid',
    chat: 'mermaid',
    surface: (page) => page.getByTestId('message-body').last(),
    layers: chatLayers,
  },
  {
    id: 'mcp-app-card',
    chat: 'mcpApp',
    // The card a tool result leaves behind: its label and one Open button, no frame yet.
    surface: (page) => page.locator('[data-mcp-app-view]').first(),
    layers: chatLayers,
  },
  {
    id: 'mcp-app-view',
    chat: 'mcpApp',
    // The mounted View: a frame on the sandbox origin that sizes itself once its handshake lands.
    arrange: async (page) => {
      await page
        .getByRole('button', { name: /^Open app/ })
        .first()
        .click();
      await expect(page.locator('iframe[data-sandbox-url]').first()).toBeVisible({
        timeout: 30_000,
      });
      await expect(
        page
          .frameLocator('iframe[data-sandbox-url]')
          .frameLocator('iframe')
          .getByTestId('counter-value'),
      ).toHaveText('0', { timeout: 30_000 });
    },
    surface: (page) => page.locator('iframe[data-sandbox-url]').first(),
    layers: chatLayers,
    // A frame is not a Tab stop of its own: the keyboard reaches the View through the Close button
    // beside it, and the app's controls live in a document the check cannot walk.
    focus: false,
  },
  {
    id: 'game-app-card',
    chat: 'games',
    // The card a `game_play` result leaves beside the turn: its label and one Open button.
    surface: (page) => page.locator('[data-mcp-app-view]').first(),
    layers: chatLayers,
  },
  {
    id: 'game-app-view',
    chat: 'games',
    // The mounted board: a 10x10 sea battle in a frame on the sandbox origin. What this row walks
    // is the card and the chat around it — the cells inside the opaque frame are measured by
    // 43-games-app, which is also where a phone's 40px tap targets are proved.
    arrange: async (page) => {
      await page
        .getByRole('button', { name: /^Open app/ })
        .first()
        .click();
      await expect(page.locator('iframe[data-sandbox-url]').first()).toBeVisible({
        timeout: 30_000,
      });
      await expect(
        page
          .frameLocator('iframe[data-sandbox-url]')
          .frameLocator('iframe')
          .getByTestId('game-title'),
      ).toHaveText('Sea battle', { timeout: 30_000 });
    },
    surface: (page) => page.locator('iframe[data-sandbox-url]').first(),
    layers: chatLayers,
    focus: false,
  },
  {
    id: 'proposal-view',
    chat: 'proposal',
    surface: (page) => page.getByTestId('proposal-card').last(),
    layers: chatLayers,
  },
  {
    id: 'proposal-edit',
    chat: 'proposal',
    // The editor open on a longer draft: prose wraps in the monospace commit editor and the
    // buttons stay on screen.
    arrange: async (page) => {
      const card = page.getByTestId('proposal-card').last();
      await card.getByTestId('proposal-edit').click();
      await card
        .getByTestId('proposal-editor')
        .fill(
          `Keep the return path through login\n\n${BODY_200}\n\nRefs: #12, signed-off-by the release checklist owner`,
        );
      await expect(card.getByTestId('proposal-done')).toBeVisible();
    },
    surface: (page) => page.getByTestId('proposal-card').last(),
    layers: chatLayers,
  },
  {
    id: 'mermaid-selected',
    chat: 'mermaid',
    arrange: (page) => selectTwoNodes(page, false),
    surface: (page) => page.getByTestId('message-body').last(),
    layers: chatLayers,
  },
  {
    id: 'mermaid-edited',
    chat: 'mermaidEdited',
    arrange: async (page) => {
      await expect(page.getByTestId('also-changed').first()).toBeVisible({ timeout: 30_000 });
    },
    surface: (page) =>
      page
        .getByTestId('message-body')
        .filter({ has: page.getByTestId('version-strip') })
        .last(),
    layers: chatLayers,
  },
  {
    id: 'selection-chips',
    chat: 'mermaid',
    arrange: (page) => selectTwoNodes(page, true),
    surface: (page) => page.getByTestId('selection-bar'),
    layers: (page) => [header(page), island(page), composer(page)],
  },
  {
    // S13: a letibot chat whose head-api keeps no selection says so on the chip.
    id: 'selection-text-only',
    chat: 'mermaidTextOnly',
    before: async (mock) => {
      await mock.post('/_mock/head/selection-unsupported', {
        data: { model: DEFAULT_SEATS[0], on: true },
      });
    },
    arrange: (page) => selectTwoNodes(page, true),
    surface: (page) => page.getByTestId('selection-bar'),
    layers: (page) => [header(page), island(page), composer(page)],
  },
  {
    id: 'drawio-selected',
    chat: 'drawio',
    arrange: selectTwoShapes,
    surface: (page) => page.getByTestId('drawio-card').last(),
    layers: chatLayers,
  },
  {
    id: 'text-add',
    chat: 'readme',
    arrange: selectReplyWords,
    surface: (page) => page.getByTestId('text-selection-add'),
    layers: (page) => [header(page), island(page), composer(page)],
  },
  {
    id: 'artifact-text-selected',
    chat: 'readme',
    arrange: selectArtifactParagraph,
    surface: (page) => page.getByTestId('artifact-text-preview'),
    layers: (page) => [header(page), composer(page)],
    /* The preview is text: nothing in it is a Tab stop. */
    focus: false,
  },
  {
    id: 'image-selected',
    chat: 'street',
    // A region outlined on the inline picture, the editor closed again.
    arrange: async (page) => {
      await openImageEditor(page, { region: true, wand: false });
      await page.getByTestId('image-select-done').click();
      await expect(page.getByTestId('image-selection-outline').last()).toBeVisible();
      await page.mouse.move(0, 0);
    },
    // The picture with its outline, Select and version strip; the tool row above is not this row's.
    surface: (page) => page.getByTestId('chat-image').last(),
    layers: chatLayers,
  },
  {
    id: 'image-select-toolbar',
    chat: 'street',
    // The editor's tools with the wand's slider and a region's label: the widest the row gets.
    arrange: (page) => openImageEditor(page, { region: true, wand: true }),
    surface: (page) => page.getByTestId('image-select-toolbar'),
  },
  {
    id: 'image-proposal',
    chat: 'street',
    // The proposal card under the picture: Before and After, Accept, Edit, Reject.
    arrange: openImageProposal,
    surface: (page) => page.getByTestId('image-proposal'),
    layers: chatLayers,
  },
  {
    id: 'image-ask-edits',
    chat: 'street',
    // The selection bar with a picture region: the chip and Ask before edits.
    arrange: openImageProposal,
    surface: (page) => page.getByTestId('selection-bar'),
    layers: chatLayers,
  },
  {
    id: 'svg-card',
    chat: 'svg',
    // The drawing card in select mode with the sun picked: header, drawing, chip bar.
    arrange: async (page) => {
      const card = page.getByTestId('svg-card').first();
      await card.scrollIntoViewIfNeeded();
      if ((await card.getByTestId('svg-select').getAttribute('aria-pressed')) !== 'true') {
        await card.getByTestId('svg-select').click();
      }
      if ((await page.getByTestId('selection-chip').count()) === 0) {
        await card.locator('[data-sel-path="node/sun"]').click();
      }
      await page.mouse.move(0, 0);
    },
    surface: (page) => page.getByTestId('svg-card').first(),
    layers: chatLayers,
  },
  {
    id: 'svg-edit-tools',
    chat: 'svg',
    // The editor with the sun picked and Fill open: the swatch row at its widest.
    arrange: async (page) => {
      await page.getByTestId('svg-card').first().getByTestId('svg-edit-open').click();
      await page.getByTestId('svg-edit-stage').locator('[data-sel-path="node/sun"]').click();
      await page.getByTestId('svg-edit-fill').click();
      await page.mouse.move(0, 0);
    },
    surface: (page) => page.getByTestId('svg-edit-dialog'),
  },
  {
    id: 'image-edit-recolour',
    chat: 'street',
    // The edit dialog: header, tools with their names, recolour's options after a tap.
    arrange: (page) => openImageEdit(page, 'recolour'),
    surface: (page) => page.getByTestId('image-edit-dialog'),
    allowScroll: (page) => [
      page.getByTestId('image-edit-tools'),
      page.getByTestId('image-edit-options'),
    ],
  },
  {
    id: 'image-edit-pen',
    chat: 'street',
    // The pen's swatches and widths: the 40px targets a phone needs in one row.
    arrange: (page) => openImageEdit(page, 'pen'),
    surface: (page) => page.getByTestId('image-edit-dialog'),
    allowScroll: (page) => [
      page.getByTestId('image-edit-tools'),
      page.getByTestId('image-edit-options'),
    ],
  },
  {
    id: 'refused-row',
    chat: 'refused',
    live: true,
    surface: (page) => refusalRow(page).last(),
    layers: chatLayers,
    focus: false,
  },
  {
    id: 'turn-refusal',
    chat: 'refusalComposer',
    live: true,
    // The line under the composer appears only on the page that was refused, so this row is
    // refused on every run, in a chat cleared back to its opener first.
    arrange: async (page) => {
      await keepOnlyOpener('kid', conversationId(page));
      await page.reload();
      await expect(refusalRow(page)).toHaveCount(0, { timeout: 30_000 });
      await editFirstTurnAndRerun(page, `composer refusal e2e ${Date.now() % 100000}`);
      await expect(page.getByTestId('turn-refusal')).toBeVisible({ timeout: 30_000 });
    },
    surface: (page) => page.getByTestId('turn-refusal'),
    layers: chatLayers,
    focus: false,
  },
  {
    id: 'no-reply',
    chat: 'noReply',
    live: true,
    surface: (page) => page.getByTestId('letibot-no-reply'),
    layers: chatLayers,
    focus: false,
  },
  {
    // The turn that saved no parts at all: the line is the whole message, mounted by the row
    // itself rather than by a part, so it is checked on its own.
    id: 'silent-turn',
    chat: 'silentTurn',
    live: true,
    surface: (page) => page.getByTestId('letibot-no-reply'),
    layers: chatLayers,
    focus: false,
  },
  // The shared notice: one component, two placements. The inline rows are the turn's own history,
  // where nothing in the line is a Tab stop; the pinned rows stand over the composer, where the
  // sentence is cut with an ellipsis and its controls are the surface's stops.
  {
    id: 'notice-inline-warn',
    chat: 'noReply',
    live: true,
    surface: inlineNotices,
    layers: chatLayers,
    focus: false,
  },
  {
    id: 'notice-inline-error',
    chat: 'noticeError',
    live: true,
    surface: inlineNotices,
    layers: chatLayers,
    focus: false,
  },
  {
    id: 'notice-inline-info',
    chat: 'noticeInfo',
    live: true,
    surface: inlineNotices,
    layers: chatLayers,
    focus: false,
  },
  {
    // A sentence longer than the banner: the cut is the design, so it must be an ellipsis and the
    // composer must still sit below it untouched.
    id: 'notice-pinned-warn',
    fold: true,
    chat: 'silentTurn',
    live: true,
    before: (mock) =>
      seedNotice(mock, {
        level: 'warn',
        kind: 'stall',
        text: prose('The provider has not answered and the turn stays parked until it does', 200),
        sinceMs: 120_000,
      }),
    surface: pinnedNotice,
    layers: (page) => [...chatLayers(page), pinnedNotice(page)],
  },
  {
    id: 'notice-pinned-error',
    fold: true,
    chat: 'silentTurn',
    live: true,
    before: (mock) =>
      seedNotice(mock, {
        level: 'error',
        kind: 'turn_failed',
        text: 'The turn failed: the provider refused the request.',
        sinceMs: 60_000,
      }),
    surface: pinnedNotice,
    layers: (page) => [...chatLayers(page), pinnedNotice(page)],
  },
  // The media a tool made (tool-media): the shared attachment rows under the tool call, not the
  // call's own toggle.
  {
    id: 'media-image',
    chat: 'mediaImage',
    live: true,
    cards: {},
    arrange: (page) => settleMedia(page),
    surface: (page) => page.getByTestId('attachment-images').first(),
    layers: chatLayers,
  },
  {
    id: 'media-image-selected',
    chat: 'mediaImage',
    live: true,
    cards: {},
    // A session's picture with a region drawn on it in the editor, which is closed again.
    arrange: async (page) => {
      await settleMedia(page);
      const clear = page.getByTestId('selection-chip-clear');
      while ((await clear.count()) > 0) {
        await clear.first().click();
        await page.waitForTimeout(200);
      }
      const frame = page.getByTestId('attachment-images').first().getByTestId('chat-image').first();
      await frame.hover();
      await frame.getByTestId('image-select-open').click();
      await page.getByTestId('image-tool-rect').click();
      const b = (await page.getByTestId('image-select-box').boundingBox())!;
      await page.mouse.move(b.x + b.width * 0.25, b.y + b.height * 0.25);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.7, { steps: 5 });
      await page.mouse.up();
      await expect(page.getByTestId('image-select-label')).toContainText('region');
      await page.getByTestId('image-select-done').click();
      await expect(frame.getByTestId('image-selection-outline')).toBeVisible();
      await page.mouse.move(0, 0);
    },
    surface: (page) => page.getByTestId('attachment-images').first(),
    layers: chatLayers,
  },
  {
    id: 'media-pictures',
    chat: 'mediaPictures',
    live: true,
    cards: {},
    arrange: (page) => settleMedia(page),
    surface: (page) => page.getByTestId('attachment-images').first(),
    layers: chatLayers,
  },
  {
    id: 'media-stl',
    chat: 'mediaFiles',
    live: true,
    cards: {},
    arrange: settleMediaStl,
    surface: (page) => page.getByTestId('stl-card').first(),
    layers: chatLayers,
  },
  {
    id: 'media-video',
    chat: 'mediaFiles',
    live: true,
    cards: {},
    arrange: (page) => settleMedia(page),
    surface: (page) => page.getByTestId('attachment-media').last(),
    layers: chatLayers,
  },
  {
    id: 'media-files',
    chat: 'mediaErrors',
    live: true,
    cards: {},
    arrange: (page) => settleMedia(page),
    // A media fence is its own group after the tool row, not a box inside it.
    surface: (page) => page.getByTestId('letibot-tool-media').first(),
    layers: chatLayers,
    fold: true,
    // A file name may cut to an ellipsis inside its row.
    allowEllipsis: (page) => [
      page.locator('button[aria-label="report.pdf"] div.truncate'),
      page.locator('[data-testid="attachment-failed"] span.truncate'),
    ],
  },
  {
    // The rail with a word under every icon where the rail is drawn; below the drawer breakpoint
    // the same names are the panel switcher's entries.
    id: 'rail-labels',
    chat: 'elsewhere',
    cards: {},
    before: seedRooms,
    arrange: arrangeRailLabels,
    surface: railLabelsSurface,
  },
  {
    // The chats list's Projects section: head projects beside the chat folders, New project
    // under them.
    id: 'chats-projects',
    chat: 'elsewhere',
    cards: {},
    before: seedHeadProjects,
    arrange: arrangeChatsProjects,
    surface: chatsProjectsSurface,
    allowEllipsis: (page) => [page.getByTestId('sidebar-letibot-project').locator('span')],
    fold: true,
  },
  {
    id: 'rooms-list',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedRooms,
    arrange: openRoomsPanel,
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-room',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedRooms,
    arrange: async (page) => {
      await openRoomsPanel(page);
      await page.getByTestId('letibot-room-row').first().click();
      await expect(page.getByTestId('letibot-room-messages')).toBeVisible();
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-thread',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedRooms,
    arrange: async (page) => {
      await openRoomsPanel(page);
      await page.getByTestId('letibot-room-row').first().click();
      await page.getByTestId('letibot-room-thread').first().click();
      await expect(page.getByTestId('letibot-room-messages')).toBeVisible();
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-over-cap',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedRooms,
    arrange: async (page) => {
      await openRoomsPanel(page);
      await page.getByTestId('letibot-room-row').first().click();
      await page.getByTestId('letibot-room-input').fill('x'.repeat(4001));
      await expect(page.getByTestId('letibot-room-refusal')).toBeVisible();
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-people',
    fold: true,
    chat: 'tool',
    live: true,
    cards: {},
    before: seedPeople,
    arrange: async (page) => {
      await openRoomsPanel(page);
      await expect(page.getByTestId('letibot-seat-row').first()).toBeVisible();
      // Every fold open: the other box's seats and the quiet rooms are measured too.
      const folded = roomsPanel(page).locator('button[aria-expanded="false"]');
      while ((await folded.count()) > 0) {
        await folded.first().click();
      }
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-dm',
    fold: true,
    chat: 'tool',
    live: true,
    cards: {},
    before: seedPeople,
    arrange: async (page) => {
      await openRoomsPanel(page);
      await page.getByTestId('letibot-dm-row').first().click();
      await expect(page.getByTestId('letibot-room-messages')).toBeVisible();
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-attach-pending',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedRooms,
    arrange: pendingPictures,
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-pictures',
    chat: 'tool',
    live: true,
    cards: {},
    before: (mock) => seedRoomsState(mock, ROOM_PICTURES_SEED),
    arrange: openRoomPictures,
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-long-newest',
    chat: 'tool',
    live: true,
    cards: {},
    before: (mock) => seedRoomsState(mock, ROOM_LONG_SEED),
    arrange: openLongRoom,
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    id: 'rooms-new-lines',
    chat: 'tool',
    live: true,
    cards: {},
    before: (mock) => seedRoomsState(mock, ROOM_LONG_SEED),
    arrange: newLinesPill,
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    // A prompt with no answer after it: the reason and the one action, under the prompt.
    id: 'unanswered',
    chat: 'unanswered',
    surface: (page) => page.getByTestId('unanswered-prompt'),
    layers: chatLayers,
  },
  {
    id: 'rooms-no-coordinator',
    chat: 'tool',
    live: true,
    cards: {},
    // The room is not answering: the area stays and says the room's own sentence, naming its socket.
    before: (mock) => seedRoomsState(mock, [], { unreachable: true }),
    arrange: openRoomsPanel,
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    /* Every kind of thing waiting on the operator, the morning digest pinned above them, a card's
     * own choices and an ask's answer field: the list a phone reads first. */
    id: 'attention-list',
    chat: 'tool',
    live: true,
    cards: { [DOCK]: [card('req-attn', TITLE_200, BODY_200, ['postgres', 'sqlite'])] },
    before: seedAttention,
    prepare: pinDigest,
    arrange: openAttentionPanel,
    surface: attentionPanel,
    layers: chatLayers,
  },
  {
    /* Per kind of signal: now, the digest or off; quiet hours and the digest time. */
    id: 'attention-signals',
    chat: 'tool',
    live: true,
    cards: {},
    arrange: openSignalSchedules,
    surface: signalSchedules,
    layers: () => [],
  },
  {
    id: 'boards-list',
    fold: true,
    chat: 'tool',
    live: true,
    cards: {},
    before: seedBoards,
    arrange: async (page) => {
      await openBoardsPanel(page);
      await expect(page.getByTestId('letibot-seat-row').first()).toBeVisible();
      // Every fold open: the other box's seats and the plumbing are measured too.
      const folded = boardsPanel(page).locator('button[aria-expanded="false"]');
      while ((await folded.count()) > 0) {
        await folded.first().click();
      }
    },
    surface: boardsPanel,
    layers: chatLayers,
  },
  {
    // A board on another box: the note where the board would be, and the thread under it.
    id: 'boards-remote',
    fold: true,
    chat: 'tool',
    live: true,
    cards: {},
    before: seedBoards,
    arrange: async (page) => {
      await openBoardsPanel(page);
      await boardsPanel(page).getByTestId('letibot-boards-box').getByRole('button').first().click();
      await boardsPanel(page)
        .locator(`[data-testid="letibot-seat-row"][data-seat="${BOARD_FAR}"]`)
        .click();
      await expect(page.getByTestId('letibot-seat-board-remote')).toBeVisible();
    },
    surface: boardsPanel,
    layers: chatLayers,
  },
  {
    id: 'boards-seat',
    fold: true,
    chat: 'tool',
    live: true,
    cards: {},
    before: seedBoards,
    arrange: async (page) => {
      await openBoardsPanel(page);
      await boardsPanel(page)
        .locator(`[data-testid="letibot-seat-row"][data-seat="${BOARD_SEAT}"]`)
        .click();
      await expect(page.getByTestId('letibot-seat-messages')).toBeVisible();
    },
    surface: boardsPanel,
    layers: chatLayers,
    // The seat's page names the seat and says whether it is live, at every width.
    check: async (page) => {
      const panel = boardsPanel(page);
      const heading = panel.getByRole('heading', { level: 2 }).first();
      await expect(heading).toBeVisible();
      await expect(heading).not.toHaveText('');
      // A screen-reader-only heading is a 1px box: the name has to be drawn.
      expect((await heading.boundingBox())?.width ?? 0, 'seat name width').toBeGreaterThan(8);
      await expect(panel.getByTestId('letibot-seat-live').first()).toBeVisible();
    },
  },
  {
    // The guard's verdict, opened: a long basis, long cites and a non-answer inside the dock.
    id: 'dock-advice',
    chat: 'line',
    live: true,
    cards: { [DOCK]: [ADVICE_CARD] },
    arrange: async (page) => {
      await dock(page).getByTestId('card-advice-toggle').click();
      await expect(dock(page).getByTestId('card-advice-detail')).toBeVisible();
    },
    surface: dock,
    layers: chatLayers,
    // A long verdict above them never pushes Yes and Always off a short screen. Reloaded, the
    // composer places its tool chips once: no frame draws a chip row half open.
    check: async (page) => {
      await expectReachable([
        dock(page).getByTestId('card-choice-1'),
        dock(page).getByTestId('card-choice-2'),
      ]);
      await page.reload();
      expect(await chipFramesClipped(page), 'composer chips drawn clipped').toEqual([]);
    },
  },
  {
    // A room with two pins folded, refs, reactions and a filed row on its lines, a line menu open.
    id: 'rooms-marks',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedMarks,
    arrange: async (page) => {
      await openMarksRoom(page);
      await marksLine(page, 2).getByTestId('letibot-room-line-menu').click();
      await expect(marksLine(page, 2).getByTestId('letibot-room-line-actions')).toBeVisible();
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    // The pins strip opened, every pin listed.
    id: 'rooms-pins-open',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedMarks,
    arrange: async (page) => {
      await openMarksRoom(page);
      await page.getByTestId('letibot-room-pins-toggle').click();
      await expect(page.getByTestId('letibot-room-pin-row')).toHaveCount(2);
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    // A line being filed onto a board: the seat picker and the row prefilled from the line.
    id: 'rooms-file',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedMarks,
    arrange: async (page) => {
      await openMarksRoom(page);
      await marksLine(page, 1).getByTestId('letibot-room-line-menu').click();
      await marksLine(page, 1).getByTestId('letibot-room-file-open').click();
      await expect(marksLine(page, 1).getByTestId('letibot-room-file-seat')).toHaveValue(
        MARKS_SEAT,
      );
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    // A search over the room's log with its hits.
    id: 'rooms-search',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedMarks,
    arrange: async (page) => {
      await openMarksRoom(page);
      await page.getByTestId('letibot-room-search-toggle').click();
      await page.getByTestId('letibot-room-search-input').fill('the');
      await page.getByTestId('letibot-room-search-input').press('Enter');
      await expect(page.getByTestId('letibot-room-search-hit').first()).toBeVisible();
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    // People in every capability state, with the coordinator's long sentences under them.
    id: 'rooms-capability',
    chat: 'tool',
    live: true,
    cards: {},
    before: (mock) => seedRoomsState(mock, PEOPLE_ROOMS, { seats: CAPABILITY_SEATS }),
    arrange: async (page) => {
      await openRoomsPanel(page);
      await expect(page.getByTestId('letibot-seat-capability').first()).toBeVisible();
      const folded = roomsPanel(page).locator('button[aria-expanded="false"]');
      while ((await folded.count()) > 0) {
        await folded.first().click();
      }
    },
    surface: roomsPanel,
    layers: chatLayers,
  },
  {
    // The Boards roster saying a seat cannot act, and why.
    id: 'boards-capability',
    chat: 'tool',
    live: true,
    cards: {},
    before: async (mock) => {
      const seeded = await mock.post('/_mock/head/seats', { data: CAPABILITY_BOARDS });
      expect(seeded.ok(), `seed seats: ${seeded.status()}`).toBeTruthy();
    },
    arrange: async (page) => {
      await openBoardsPanel(page);
      await expect(page.getByTestId('letibot-seat-says').first()).toBeVisible();
    },
    surface: boardsPanel,
    layers: chatLayers,
  },
  {
    // Every pinned announcement open: a long one, a Cyrillic one, a short one, and the fold button.
    id: 'banner-announce',
    chat: 'tool',
    live: true,
    cards: {},
    before: seedAnnouncements,
    arrange: async (page) => {
      await expect(page.locator('[data-banner="announce"]')).toHaveCount(1);
      /* A short screen folds the announcements into the dock's row: its pill unfolds them. */
      const short = await page.evaluate(() => window.matchMedia('(max-height: 500px)').matches);
      await page.getByTestId(short ? 'letibot-announce-pill' : 'letibot-banner-more').click();
      await expect(page.locator('[data-banner="announce"]')).toHaveCount(3);
      await fromTop(page);
    },
    surface: topBanners,
    layers: bannerLayers,
    /* Open, every announcement may be taller than a third of the screen: the box scrolls. */
    allowScroll: (page) => [topBanners(page)],
    /* Who said it and where is one line; its title holds the whole of a long seat name. */
    allowEllipsis: (page) => [page.getByTestId('letibot-banner-meta')],
  },
  {
    // A head key that stopped working: one banner and its pair-again button.
    id: 'banner-key',
    chat: 'tool',
    cards: {},
    before: async (mock) => {
      const rejected = await mock.post('/_mock/head/key', { data: { rejected: true } });
      expect(rejected.ok(), `reject key: ${rejected.status()}`).toBeTruthy();
    },
    arrange: async (page) => {
      await expect(page.locator('[data-banner="key"]')).toBeVisible({ timeout: 20_000 });
      await fromTop(page);
    },
    surface: topBanners,
    layers: bannerLayers,
  },
  {
    // This server away: the one banner that replaces every other.
    id: 'banner-restarting',
    chat: 'tool',
    cards: {},
    arrange: async (page) => {
      await page.route('**/health', (r) => r.fulfill({ status: 503, body: 'down' }));
      await page.route('**/api/letibot/banners**', (r) => r.abort());
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.locator('[data-banner="restarting"]')).toBeVisible({ timeout: 20_000 });
    },
    surface: topBanners,
    layers: bannerLayers,
    focus: false,
  },
  {
    /* Settings > About with the Android app link: the dialog on its own, over a plain chat. */
    id: 'about-android-app',
    chat: 'elsewhere',
    arrange: openAboutTab,
    surface: (page) => page.getByTestId('settings-dialog'),
    layers: chatLayers,
  },
  {
    /* The session's picker and its two chips: one picker in the header that owns the session, one
     * model chip and one mode chip that name what the session runs and where it stands, and no
     * title beside the picker when the chat is named after the session it runs. */
    id: 'session-picker',
    chat: 'payload',
    live: true,
    cards: {},
    arrange: (page) => readSessionControls(page, seats!.named),
    surface: (page) => page.getByTestId('model-selector-button'),
    layers: chatLayers,
  },
  {
    // The session's place in the queue: on a wide screen its own chip opens the three words, and on
    // a folded header they ride the header's one overflow menu.
    id: 'priority-menu',
    chat: 'line',
    live: true,
    arrange: async (page) => {
      /** Folded or not is read off the header, as the session picker row does. */
      const chip = page.getByTestId('letibot-priority-chip');
      const folded = await chip
        .first()
        .waitFor({ state: 'attached', timeout: 2_000 })
        .then(() => false)
        .catch(() => true);
      /* A wide header that has no room for the chip keeps it in the chips' own More menu. */
      const more = page.getByTestId('letibot-chip-more').filter({ visible: true });
      if (!folded) {
        await chip.click();
      } else if ((await more.count()) > 0) {
        await more.first().click();
      } else {
        await page.getByTestId('header-overflow-menu').click();
        await page.getByTestId('header-section-priority').click();
      }
      await expect(page.locator('#letibot-priority-background')).toBeVisible();
    },
    surface: (page) =>
      page.locator('[role="menu"]').filter({ has: page.locator('#letibot-priority-background') }),
    layers: chatLayers,
  },

  {
    /* The model picker as it opens: the current model and the recent ones, the self-hosted doors
     * that answer, one row per cloud provider. A long list of doors still fits a phone unscrolled. */
    id: 'model-picker',
    fold: true,
    chat: 'payload',
    live: true,
    cards: {},
    before: seedLongModelList,
    arrange: (page) => openModelPicker(page, ''),
    surface: modelPickerSurface,
    layers: chatLayers,
  },
  {
    /* The same picker searched: every matching door under its group heading. */
    id: 'model-picker-query',
    fold: true,
    chat: 'payload',
    live: true,
    cards: {},
    before: seedLongModelList,
    arrange: (page) => openModelPicker(page, 'deep'),
    surface: modelPickerSurface,
    layers: chatLayers,
  },
  {
    /* The boxes a broken turn leaves: the stored error in the transcript and the pinned notice.
     * Both stand on the message column's edges; the status row is in the header. */
    id: 'notice-boxes',
    fold: true,
    chat: 'oldDeadline',
    live: true,
    before: (mock) =>
      seedNotice(mock, {
        level: 'error',
        kind: 'endpoint_refused',
        text: 'the model endpoint did not answer (attempt 12, last error: connection refused)',
        sinceMs: 0,
      }),
    arrange: async (page) => {
      const short = await page.evaluate(() => window.matchMedia('(max-height: 500px)').matches);
      const stored = page.locator('[data-testid="notice"][data-placement="inline"]').last();
      await expect(stored).toBeVisible();
      await expect(pinnedNotice(page)).toBeVisible();
      await expect(page.getByTestId('chat-header').getByTestId('letibot-status-bar')).toBeVisible();
      await stored.scrollIntoViewIfNeeded();
      const edges = async () => {
        const boxes = await Promise.all(
          [stored, pinnedNotice(page)].map((one) => one.boundingBox()),
        );
        return boxes.map((box) =>
          box ? [Math.round(box.x), Math.round(box.x + box.width)] : null,
        );
      };
      await expect
        .poll(
          async () => {
            const [a, b] = await edges();
            if (a == null || b == null) {
              return false;
            }
            /* On a short screen the pinned notice is one item of the dock's row, inside the edges. */
            const notice = short
              ? b[0] >= a[0] - 1 && b[1] <= a[1] + 1
              : Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1;
            return notice;
          },
          {
            message: `the two boxes share the message column's edges: ${JSON.stringify(await edges())}`,
          },
        )
        .toBe(true);
    },
    surface: pinnedNotice,
    layers: (page) => [...chatLayers(page), pinnedNotice(page)],
  },
  {
    /* A provider refusal with no stamp: two lines of sentence, and no "since" at all. */
    id: 'notice-pinned-unstamped',
    fold: true,
    chat: 'silentTurn',
    live: true,
    before: (mock) =>
      seedNotice(mock, {
        level: 'error',
        kind: 'endpoint_refused',
        text: 'deepseek41/deepseek-v4.1-flash refused the connection: nothing listens on its port, so the session waits for it to come back',
        sinceMs: 0,
      }),
    arrange: async (page) => {
      await expect(pinnedNotice(page)).toBeVisible();
      await expect(pinnedNotice(page).getByTestId('notice-since')).toHaveCount(0);
    },
    surface: pinnedNotice,
    layers: (page) => [...chatLayers(page), pinnedNotice(page)],
  },
  {
    /* Both session reads fail: each chip is a warning with its own word, the sentence in its
     * tooltip and menu, never as the chip's text. A folded header says it in the overflow. */
    id: 'session-chips-failed',
    chat: 'payload',
    live: true,
    cards: {},
    arrange: readFailedChips,
    /* A folded header is checked on its open overflow menu, where the failure is said. */
    surface: (page) =>
      page
        .getByTestId('letibot-model-chip')
        .or(page.getByRole('menu').filter({ hasText: 'The model list could not be read' }))
        .first(),
    layers: chatLayers,
  },
  {
    /* A turn that has said nothing yet: the line under the reply names the wait, here the model
     * reading a long prompt, with its bar and the time left. A fresh chat on the tool row's seat. */
    id: 'stream-wait',
    fold: true,
    chat: 'payload',
    cards: {},
    /* One such chat at a time: the rows after this one see the list they always saw. */
    prepare: dropWaitChats,
    before: (mock) =>
      mock
        .post('/_mock/head/status', {
          data: {
            [TOOL]: {
              progress: {
                phase: 'prefill',
                since_ms: null,
                prefill: {
                  total: 32768,
                  cache: 2048,
                  processed: 14336,
                  time_ms: 6200,
                  estimated: true,
                },
              },
            },
          },
        })
        .then(() => undefined),
    arrange: async (page) => {
      await page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(TOOL)}`);
      await expect(page.getByTestId('text-input')).toBeVisible();
      await send(page, 'e2e-wait-first-90 reflow wait line');
      await expect(page.getByTestId('stream-wait-line')).toHaveAttribute('data-phase', 'prefill', {
        timeout: 20_000,
      });
    },
    surface: (page) => page.getByTestId('stream-wait-line'),
    layers: chatLayers,
    focus: false,
  },
];

/** The doors a well-stocked box offers: four self-hosted providers, one of them down, and cloud
 *  providers with several models each, a duplicate and a retired one among them. */
const LONG_MODEL_LIST = [
  { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', window: 262144, hosting: 'self' },
  { id: 'glm-5.4', label: 'GLM 5.4', window: 200000, hosting: 'self' },
  { id: 'claude-sonnet', label: 'Claude Sonnet', window: null, hosting: 'cloud' },
  { id: 'halo/deepseek-v4.1', label: 'Halo DeepSeek V4.1', window: 1048576, hosting: 'self' },
  {
    id: 'deepseek41/deepseek-v4.1-flash',
    label: 'DeepSeek V4.1 Flash (box)',
    window: 524288,
    hosting: 'self',
  },
  {
    id: 'deepseek41/deepseek-v4.1-pro',
    label: 'DeepSeek V4.1 Pro (box)',
    window: 524288,
    hosting: 'self',
  },
  { id: 'darwin/strata', label: 'darwin strata', window: 262144, hosting: 'self' },
  { id: 'darwin/qwen4', label: 'darwin qwen4', window: 131072, hosting: 'self' },
  { id: 'darwin/darwin-fork', label: 'darwin fork', window: 131072, hosting: 'self' },
  {
    id: 'qwen4/qwen4-32b',
    label: 'Qwen4 32B (down)',
    window: 131072,
    hosting: 'self',
    available: false,
  },
  { id: 'deepseek/deepseek-chat', label: 'DeepSeek Chat', window: 131072, hosting: 'cloud' },
  {
    id: 'deepseek/deepseek-reasoner',
    label: 'DeepSeek Reasoner',
    window: 131072,
    hosting: 'cloud',
  },
  { id: 'deepseek/deepseek-v4', label: 'DeepSeek V4', window: 1048576, hosting: 'cloud' },
  { id: 'glm/glm-5.4', label: 'GLM 5.4 (cloud)', window: 200000, hosting: 'cloud' },
  { id: 'glm/glm-4.6', label: 'GLM 4.6', window: 200000, hosting: 'cloud' },
  { id: 'glm/glm-4.6', label: 'GLM 4.6', window: 200000, hosting: 'cloud' },
  { id: 'glm/glm-4.5', label: 'GLM 4.5', window: 128000, hosting: 'cloud', retired: true },
  { id: 'kimi/kimi-k2', label: 'Kimi K2', window: 262144, hosting: 'cloud' },
  { id: 'kimi/kimi-k2-thinking', label: 'Kimi K2 Thinking', window: 262144, hosting: 'cloud' },
  { id: 'openai/gpt-5.2', label: 'GPT-5.2', window: 400000, hosting: 'cloud' },
  { id: 'openai/gpt-5.2-mini', label: 'GPT-5.2 mini', window: 400000, hosting: 'cloud' },
  { id: 'openrouter/qwen3-coder', label: 'Qwen3 Coder', window: 262144, hosting: 'cloud' },
  { id: 'openrouter/llama-4', label: 'Llama 4', window: 1048576, hosting: 'cloud' },
];

async function seedLongModelList(mock: APIRequestContext) {
  const seeded = await mock.post('/_mock/head/llms', { data: { models: LONG_MODEL_LIST } });
  expect(seeded.ok(), `mock llms: ${seeded.status()}`).toBeTruthy();
}

/** The picker open, with four recent picks, from the chip or from a folded header's overflow. */
async function openModelPicker(page: Page, query: string) {
  await page.evaluate(() =>
    localStorage.setItem(
      'letibot:recent-models',
      JSON.stringify(['glm-5.4', 'kimi/kimi-k2', 'deepseek/deepseek-chat', 'darwin/strata']),
    ),
  );
  const chip = page.getByTestId('letibot-model-chip');
  const folded = await chip
    .first()
    .waitFor({ state: 'attached', timeout: 2_000 })
    .then(() => false)
    .catch(() => true);
  if (folded) {
    await page.getByTestId('header-overflow-menu').click();
    await page.getByTestId('letibot-model-open').click();
  } else {
    await chip.click();
  }
  const picker = page.getByTestId('letibot-model-picker');
  await expect(picker).toBeVisible();
  await expect(page.getByTestId('letibot-llm-deepseek-v4.1-flash')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  if (query !== '') {
    await page.getByTestId('letibot-model-search').fill(query);
    await expect(page.getByTestId('letibot-llm-deepseek41/deepseek-v4.1-pro')).toBeVisible();
    return;
  }
  /* The default view is short: from a 375x667 phone up, no scroll inside the picker. */
  const viewport = page.viewportSize();
  if (viewport && viewport.width >= 375 && viewport.height >= 667) {
    const list = picker.locator('.overflow-y-auto').first();
    const scroll = await list.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(scroll, 'the default picker needs no scrolling').toBeLessThanOrEqual(1);
  }
  await expect(page.getByTestId('letibot-llm-group-cloud:openrouter')).toBeAttached();
}

function modelPickerSurface(page: Page) {
  return page.getByTestId('letibot-model-menu').or(page.getByTestId('letibot-model-sheet')).first();
}

/** Reset the mock, list every seat, and set the open cards; seats not named end up empty. */
async function seed(mock: APIRequestContext, cards: Record<string, Card[]>) {
  const reset = await mock.post('/_mock/head/reset');
  expect(reset.ok(), `mock reset: ${reset.status()}`).toBeTruthy();
  const models = await mock.post('/_mock/head/models', { data: { models: ALL_SEATS } });
  expect(models.ok(), `mock models: ${models.status()}`).toBeTruthy();
  const seeded = await mock.post('/_mock/head/cards', {
    data: Object.fromEntries(ALL_SEATS.map((seat) => [seat, cards[seat] ?? []])),
  });
  expect(seeded.ok(), `mock cards: ${seeded.status()}`).toBeTruthy();
}

/**
 * Stand one notice on the default seat, as head-api's status answers it. `seed` clears the notices,
 * so a pinned row sets its own after that reset.
 */
async function seedNotice(
  mock: APIRequestContext,
  notice: { level: string; kind: string; text: string; sinceMs: number },
) {
  const seeded = await mock.post('/_mock/head/notice', {
    data: {
      [DEFAULT_SEATS[0]]: {
        version: 1,
        level: notice.level,
        kind: notice.kind,
        text: notice.text,
        /* head-api's `since_ms` is the notice's age, not its start. */
        since_ms: notice.sinceMs,
        model: DEFAULT_SEATS[0],
      },
    },
  });
  expect(seeded.ok(), `mock notice: ${seeded.status()}`).toBeTruthy();
}

/** A browser context logged in through the form, in `theme`, with the sidebar as that width starts. */
async function openAt(
  browser: Browser,
  who: Who,
  viewport: { width: number; height: number },
  theme: Theme,
) {
  const context = await browser.newContext({ viewport, hasTouch: viewport.width < 768 });
  await context.addInitScript(
    ({ nav, theme: chosen }) => {
      // Every frame of the context runs this, and an MCP App View is an opaque-origin frame with
      // no storage; the refused write is that View doing its job.
      try {
        localStorage.setItem('navVisible', nav);
        localStorage.setItem('color-theme', chosen);
      } catch {
        /* a sandboxed frame */
      }
    },
    { nav: String(viewport.width >= 768), theme },
  );
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  await page.goto('/login');
  await page.getByLabel('Email').fill(USERS[who].email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByTestId('login-button').click();
  await page.waitForURL(/\/c\//, { timeout: 30_000 });
  await expect(page.getByTestId('text-input')).toBeVisible({ timeout: 30_000 });
  const { api, userId } = await apiAs(who);
  return { who, context, page, api, userId, errors };
}

/** A letibot chat on `model`, renamed so the island shows a readable title. */
async function letibotChat(
  session: Session,
  model: string,
  title: string,
  opener: string,
  until: string,
): Promise<string> {
  await session.page.goto(`/c/new?endpoint=letibot&model=${encodeURIComponent(model)}`);
  await expect(session.page.getByTestId('text-input')).toBeVisible();
  await send(session.page, opener);
  await session.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  const id = conversationId(session.page);
  await waitForAnswer(session, id, until);
  const renamed = await session.api.post('/api/convos/update', {
    data: { arg: { conversationId: id, title } },
  });
  expect(renamed.ok(), `rename chat: ${renamed.status()}`).toBeTruthy();
  return id;
}

const letibotKey = async (api: APIRequestContext) => {
  const key = await api.put('/api/keys', {
    data: { name: 'letibot', value: JSON.stringify({ apiKey: 'e2e-token' }), expiresAt: null },
  });
  expect(key.ok(), `store key: ${key.status()}`).toBeTruthy();
};

/** A native chat with the probe agent, left paused on the call the prompt asks for. */
async function nativePause(s: Session, agent: string, prompt: string): Promise<string> {
  await s.page.goto(`/c/new?agent_id=${agent}`);
  await expect(s.page.getByTestId('text-input')).toBeVisible();
  await send(s.page, prompt);
  await s.page.waitForURL(/\/c\/(?!new)[^/?#]+/, { timeout: 60_000 });
  await expect(dock(s.page)).toBeVisible({ timeout: 60_000 });
  return conversationId(s.page);
}

/**
 * Put the island in the row's state: up on `want`'s cards, or down. Cards can wait in chats the row
 * did not make (an earlier spec's on a shared seat, a native pause), so each other target is
 * dismissed; the open-card summary says what the page has to show before anything is dismissed.
 */
async function settleIsland(s: Session, current: string, want: string | undefined) {
  const res = await s.api.get('/api/letibot/cards/open');
  expect(res.ok(), `open cards: ${res.status()}`).toBeTruthy();
  const { conversations } = (await res.json()) as { conversations: { conversationId: string }[] };
  const others = conversations.map((c) => c.conversationId).filter((id) => id !== current);
  if (want != null) {
    expect(others, 'the row seeded cards waiting in its island chat').toContain(want);
  }
  const pill = island(s.page);
  if (others.length > 0) {
    await expect(pill).toBeVisible({ timeout: 20_000 });
  }
  for (let i = 0; i <= others.length; i += 1) {
    if ((await pill.count()) === 0 || (await pill.getAttribute('data-conversation-id')) === want) {
      break;
    }
    await s.page.getByTestId('card-island-dismiss').click();
  }
  if (want == null) {
    await expect(pill).toHaveCount(0);
  } else {
    await expect(pill).toHaveAttribute('data-conversation-id', want);
  }
}

/** The chats survive worker restarts through this file: a failing test starts the next worker. */
const SEATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'reflow-seats.json');
let seats: Seats | null = null;

test.beforeAll(async ({ browser }) => {
  // Thirty chats, each a full turn: more than one test's budget.
  test.setTimeout(600_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const { api } = await apiAs('alex');
  const saved = fs.existsSync(SEATS_FILE)
    ? ((JSON.parse(fs.readFileSync(SEATS_FILE, 'utf8')) as Seats) ?? null)
    : null;
  const existing: APIResponse[] = saved
    ? await Promise.all(Object.values(saved).map((id) => api.get(`/api/convos/${id}`)))
    : [];
  // The file lives in this run's report directory, so it never holds an older spec's seats.
  if (saved && existing.length > 0 && existing.every((res) => res.ok())) {
    seats = saved;
    return;
  }
  await letibotKey(api);
  const made: Partial<Seats> = {};
  const s = await openAt(browser, 'alex', { width: 1280, height: 900 }, 'light');

  await seed(mock, {});
  await mock.post('/_mock/head/tool', { data: LONG_TOOL });
  // The opener "1" answers the mock's card in words, so this chat holds the tool row and no card.
  // Its own seat: head-api lists a seat's cards against every conversation on it, so a second
  // conversation on the dock's seat would raise the island there as well.
  made.tool = await letibotChat(
    s,
    TOOL,
    'tool row e2e',
    '1',
    'The session continues with postgres',
  );

  // The payload panel: a version 2 fence whose arguments fold past eight lines and whose output
  // was cut. The chats made after this one take the tool row they had, without the payload.
  await seed(mock, {});
  await mock.post('/_mock/head/tool', { data: PAYLOAD_TOOL });
  made.payload = await letibotChat(
    s,
    TOOL,
    'tool payload e2e',
    '1',
    'The session continues with postgres',
  );

  // A chat named after its seat: 'tooling' beside a picker that says 'tooling@staging'. The header
  // must not say that name twice, so the title slot stays empty on this one.
  await seed(mock, {});
  made.named = await letibotChat(
    s,
    TOOL,
    TOOL.split('@')[0],
    '1',
    'The session continues with postgres',
  );

  // A note read: the same reply shape on its own seat, carrying the markdown tool instead.
  await seed(mock, {});
  await mock.post('/_mock/head/tool', { data: MD_TOOL });
  made.mdTool = await letibotChat(
    s,
    MD_NOTES,
    'markdown row e2e',
    '1',
    'The session continues with postgres',
  );

  // The same opener on the default seat: the reply's tool fence carries the seeded diff, and no card.
  // The chats made after this one take the tool row they had, without the diff.
  await seed(mock, {});
  await mock.post('/_mock/head/tool', { data: DIFF_TOOL });
  made.diff = await letibotChat(s, DEFAULT_SEATS[0], 'diff card e2e', '1', 'Checked the notes');

  await seed(mock, {});
  await mock.post('/_mock/head/tool', { data: LONG_TOOL });
  await mock.post('/_mock/head/card', { data: LONG_CARD });
  made.line = await letibotChat(
    s,
    DOCK,
    'card line e2e',
    'card line e2e',
    'One question before I go on',
  );

  await seed(mock, {});
  made.longSeat = await letibotChat(
    s,
    LONG_SEAT,
    'long seat e2e',
    '1',
    'The session continues with postgres',
  );
  made.islandLong = await letibotChat(
    s,
    ISLAND,
    TITLE_200,
    'island e2e',
    'One question before I go on',
  );
  made.islandCyr = await letibotChat(
    s,
    REVIEW,
    CYR_TITLE,
    'island cyrillic e2e',
    'One question before I go on',
  );

  // The header row's worst case: a 200-char seat under a 200-char title, on a seat of its own.
  await seed(mock, {});
  made.header = await letibotChat(
    s,
    HEADER_SEAT,
    TITLE_200,
    '1',
    'The session continues with postgres',
  );

  made.elsewhere = await startChat(s, 'reflow elsewhere');
  const cad = await agentId(s, 'CAD designer');
  made.stl = await startChat(s, 'e2e-cad make a 20 mm cube', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });
  made.cad = await startChat(s, 'e2e-cadlive cade2e-bracket build the bracket', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Rendered bracket',
  });
  // A native call whose output the server cut into a preview: the shared payload panel, with the
  // one Load full control a remote fence has.
  made.nativeLong = await startChat(s, 'e2e-long-output read the release notes', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });
  made.mermaid = await startChat(s, 'draw the flow e2e-mermaid');
  made.drawio = await startChat(s, 'draw the architecture e2e-drawio', {
    until: 'The API talks to both stores',
  });
  made.readme = await startChat(s, 'write the readme e2e-readme', {
    until: 'The draft keeps the install steps short',
  });
  // The MCP App: one tool whose result carries a View, opened by the two rows that read this chat.
  // The server keeps the count, and the View renders the number the tool result carried, so the
  // count is cleared first: the row's `0` is then the number this chat was born with.
  await mock.post('/_mock/counter');
  const counter = await agentId(s, 'Counter demo');
  made.mcpApp = await startChat(s, 'e2e-counter open the counter', {
    url: `/c/new?agent_id=${counter}`,
    until: 'Tool finished',
  });
  // The games App: the agent authors a 10x10 sea battle over MCP and opens the match, and the two
  // rows above read this chat. The games service holds the state, and the cpu seat has placed its
  // own fleet by now, so the board those rows shoot is this chat's match, in the placing phase.
  const gameMaker = await agentId(s, 'Game maker');
  made.games = await startChat(s, 'e2e-game a 10x10 sea battle with five ships', {
    url: `/c/new?agent_id=${gameMaker}`,
    until: 'Game on screen',
  });
  made.street = await startChat(s, 'draw e2e-street', { until: 'Tool finished' });
  made.svg = await startChat(s, 'draw a logo e2e-svg', { until: 'Here is the logo' });
  made.mermaidEdited = await editedDiagramChat(s);
  made.proposal = await startChat(s, 'write the commit message e2e-proposal', {
    until: 'Edit it, or press Done',
  });

  // The line a refused turn leaves: a shared chat answers only when the bot is mentioned, so a
  // member's edit that does not name it is refused and the chat carries the server's sentence.
  await seed(mock, {});
  const kid = await openAt(browser, 'kid', { width: 1280, height: 900 }, 'light');
  made.refused = await sharedChat(s, kid, 'refused turn e2e');
  await openChat(kid, made.refused, true);
  await editFirstTurnAndRerun(kid.page, 'refused turn e2e, edited by kid');
  await expect(refusalRow(kid.page)).toHaveCount(1, { timeout: 30_000 });
  await close(kid);

  // The composer's own refusal line shows only on the page that was refused, so that row is
  // refused on every run; this chat starts clean and holds no refusal of its own.
  await seed(mock, {});
  const composerOwner = await openAt(browser, 'kid', { width: 1280, height: 900 }, 'light');
  made.refusalComposer = await sharedChat(composerOwner, s, 'composer refusal e2e');
  await close(composerOwner);

  // A turn whose only output is a notice: the notice is not a reply, so the faint line says the
  // session ended without one and the notice stays under it.
  await seed(mock, {});
  made.noReply = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'no reply e2e',
    'only a notice e2e-notice-only',
    '',
  );

  // A turn that saved nothing at all: no parts, so the row itself carries the line.
  await seed(mock, {});
  made.silentTurn = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'silent turn e2e',
    'say nothing e2e-no-reply',
    '',
  );

  // A turn the old head-api ended on its deadline error: the stored error box above the composer.
  await seed(mock, {});
  made.oldDeadline = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'old deadline e2e',
    'e2e-old-deadline measure the header',
    'no turn end before',
  );

  // A failed turn and a lifted limit: the notice each leaves in the reply is the inline skin at its
  // two other levels. The banner over the composer is seeded, not saved, so it needs no chat.
  await seed(mock, {});
  made.noticeError = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'notice error e2e',
    'e2e-turn-failed: try the provider',
    'The turn failed before any text came back',
  );
  await seed(mock, {});
  made.noticeInfo = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'notice info e2e',
    'e2e-resumed: the limit lifted',
    'Back under the limit',
  );

  // A prompt saved with nothing after it, as a lost turn leaves one.
  made.unanswered = await startChat(s, 'unanswered e2e');
  await strandPrompt(s, made.unanswered, prose(BODY_200, 260));

  // The media a tool made: two chats replay head-api's own goldens, two are the mock's fences. The
  // default seat: no card is raised here, so nothing waits on it.
  made.mediaImage = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'media image e2e',
    'e2e-media-image',
    'done-marker',
  );
  made.mediaFiles = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'media files e2e',
    'e2e-media-files',
    '"type":"changed_files"',
  );
  made.mediaPictures = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'media pictures e2e',
    'e2e-media-pictures',
    'Paragraph 30 of the notes',
  );
  made.mediaErrors = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'media errors e2e',
    'e2e-media-errors',
    'report.pdf written',
  );

  // A letibot chat with the mermaid diagram, for the chip a head-api without selections gets.
  made.mermaidTextOnly = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'selection text only e2e',
    'draw the flow e2e-mermaid',
    'e2e start',
  );

  // Two native chats paused on the probe agent's calls: one approval, one that needs a value. A
  // pause stays open until answered, so every row reloads the same waiting card.
  const probe = await agentId(s, 'Approval Probe');
  made.nativeApproval = await nativePause(s, probe, 'e2e-approve reflow row');
  made.nativeValue = await nativePause(s, probe, 'e2e-approve-secret reflow row');
  // A research run: six searches and a page read with thoughts between, on the default seat.
  await seed(mock, {});
  made.webRun = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'web run e2e',
    'e2e-web-run the crs520',
    'The CRS520 takes 16 units',
  );

  // Diff cards with absolute paths, one in the session's worktree and one outside it.
  await seed(mock, {});
  made.diffAbs = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'diff paths e2e',
    'e2e-diff-abs',
    'Both files written',
  );
  // A chat long enough that the message rail scrolls.
  made.navLong = await letibotChat(s, DEFAULT_SEATS[0], 'rail e2e', 'rail e2e', '');
  await lengthenChat(s, made.navLong, 30);
  // A long mixed turn: thoughts, reads, edits with their diff cards, pictures, prose between.
  made.mixedTurn = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'mixed turn e2e',
    'e2e-mixed-turn change the port',
    'Done: three files changed.',
  );
  // Every row kind a letibot reply draws, for the verbosity ladder's rows.
  made.everyRow = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'every row e2e',
    'e2e-every-row change the port',
    'All rows drawn.',
  );
  // A recovered turn whose history holds the harness's notes: a monitor finding, a room message.
  made.notes = await letibotChat(
    s,
    DEFAULT_SEATS[0],
    'notes e2e',
    'e2e-old-deadline read the notes',
    'no turn end before',
  );
  await mock.post('/_mock/head/history', { data: { [DEFAULT_SEATS[0]]: NOTES_HISTORY() } });
  await mock.post('/_mock/head/status', { data: { [DEFAULT_SEATS[0]]: { state: 'idle' } } });
  await openChat(s, made.notes);
  await expect(
    s.page.locator('[data-note="true"], [data-testid="background-group"]').first(),
  ).toBeVisible({ timeout: 30_000 });
  await mock.post('/_mock/head/history', { data: { [DEFAULT_SEATS[0]]: [] } });

  made.oldParts = OLD_PARTS_CHAT;

  await seed(mock, {});
  seats = made as Seats;
  fs.writeFileSync(SEATS_FILE, JSON.stringify(seats));
  await close(s);
});

for (const [width, height] of [...VIEWPORTS, ...FOLD_VIEWPORTS]) {
  const fold = FOLD_VIEWPORTS.some(([w, h]) => w === width && h === height);
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    for (const feature of FEATURES.filter((f) => !fold || f.fold)) {
      for (const theme of THEMES) {
        test(`${feature.id} ${theme}`, async ({ browser }, testInfo) => {
          const mock = await pwRequest.newContext({ baseURL: MOCK });
          await seed(mock, feature.cards ?? {});
          if (feature.before) {
            await feature.before(mock);
          }
          const s = await openAt(browser, 'alex', { width, height }, theme);
          try {
            if (feature.prepare) {
              await feature.prepare(s.api);
            }
            await openChat(s, seats![feature.chat], feature.live ?? false);
            await settleIsland(
              s,
              seats![feature.chat],
              feature.island ? seats![feature.island] : undefined,
            );
            if (feature.unfold ?? feature.surface === dock) {
              await unfoldDock(s.page);
            }
            if (feature.arrange) {
              await feature.arrange(s.page);
            }
            const surface = feature.surface(s.page);
            // A transcript that re-renders between lookup and scroll detaches the element; retry.
            await surface
              .first()
              .scrollIntoViewIfNeeded()
              .catch(() => surface.first().scrollIntoViewIfNeeded());
            await shoot(s.page, feature.id, feature.id, testInfo);
            await checkReflow(s.page, {
              feature: feature.id,
              surface,
              layers: feature.layers?.(s.page),
              allowScroll: feature.allowScroll?.(s.page),
              allowEllipsis: feature.allowEllipsis?.(s.page),
              minWidth: feature.minWidth,
              focus: feature.focus,
            });
            await checkCardFeet(s.page, feature.id);
            await checkAlignment(s.page, feature.id);
            await feature.check?.(s.page);
          } finally {
            await close(s);
            await mock.dispose();
          }
        });
      }
    }
  });
}
