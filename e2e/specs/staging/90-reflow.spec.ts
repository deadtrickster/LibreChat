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
  openChat,
  PASSWORD,
  send,
  sharedChat,
  startChat,
  USERS,
  waitForAnswer,
} from './helpers';
import type { Session, Who } from './helpers';
import { checkReflow, shoot } from './reflow';

/**
 * The reflow gate: every letibot UI surface at every viewport and in both themes, each pairing
 * its own test so one failure hides none. The chats are made once; each test seeds the mock and
 * opens one. A surface that is not on rc-26 has no row yet; later branches add theirs here.
 *
 * Later branches add a row for: the switcher, the new-session dialog, the model/mode chips, the
 * notice banner, the status bar, the secret entry.
 */
const MOCK = process.env.E2E_MOCK_URL ?? 'http://localhost:3381';
const DOCK = 'artifacts@staging';
const ISLAND = 'notes@staging';
const REVIEW = 'review@staging';
const TOOL = 'tooling@staging';
const DEFAULT_SEATS = ['e2e-session@staging', DOCK, ISLAND];
/** A seat name of 200 characters, as the header's selector shows it. */
const LONG_SEAT = `${'seat-artifact-pipeline-review-quarterly-release-checklist-with-signoff-from-box1-'.repeat(10).slice(0, 200 - '@staging'.length)}@staging`;
const ALL_SEATS = [...DEFAULT_SEATS, REVIEW, TOOL, LONG_SEAT];
const CYR_TITLE = 'Вопрос о сборке артефактов для проверки';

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

type Card = { req_id: string; title: string; body: string; choices: string[] };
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

const VIEWPORTS: [number, number][] = [
  [320, 640],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1440, 900],
  [1920, 1080],
  [844, 390],
];
const THEMES = ['light', 'dark'] as const;
type Theme = (typeof THEMES)[number];

type Seats = {
  tool: string;
  payload: string;
  named: string;
  diff: string;
  line: string;
  longSeat: string;
  islandLong: string;
  islandCyr: string;
  elsewhere: string;
  stl: string;
  mermaid: string;
  street: string;
  svg: string;
  mermaidEdited: string;
  proposal: string;
  refused: string;
  refusalComposer: string;
  noReply: string;
  silentTurn: string;
  mediaImage: string;
  mediaFiles: string;
  mediaPictures: string;
  mediaErrors: string;
};

const header = (page: Page) => page.locator('[data-chat-pane-portal="0"] > div').first();
const composer = (page: Page) => page.getByTestId('composer-surface').first();
const dock = (page: Page) => page.getByTestId('letibot-card-dock');
const island = (page: Page) => page.getByTestId('letibot-card-island');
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

/** Open (or close) the one tool row's output; the row's click toggles it. */
async function setToolExpanded(page: Page, expanded: boolean) {
  const tool = page.getByTestId('letibot-tool').first();
  const output = tool.locator('pre').last();
  const isExpanded = await output.isVisible().catch(() => false);
  if (isExpanded !== expanded) {
    await tool.getByTestId('tool-call').click();
  }
  if (expanded) {
    await expect(output).toBeVisible();
  } else {
    await expect(output).toBeHidden();
  }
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
 *  the row is scrolled to first and every picture and clip is waited for. */
async function settleMedia(page: Page, which: 'first' | 'last' = 'first') {
  const rows = page.getByTestId('letibot-tool-media');
  const row = which === 'first' ? rows.first() : rows.last();
  await row.scrollIntoViewIfNeeded();
  await expect(row.first()).toBeVisible();
  await expect(row.locator('[data-status="loading"]')).toHaveCount(0, { timeout: 30_000 });
  for (const img of await row.locator('[data-testid="letibot-media-image"] img').all()) {
    await expect(img).toHaveJSProperty('complete', true, { timeout: 30_000 });
  }
  for (const video of await row.locator('[data-testid="letibot-media-video"] video').all()) {
    await expect
      .poll(() => video.evaluate((el) => (el as HTMLVideoElement).readyState))
      .toBeGreaterThanOrEqual(1);
  }
}

/** A model in the viewer: the row's bytes are fetched only once it is in view, and the viewer
 *  card mounts only once they are there, then loads its chunk and draws; the row is scrolled to
 *  first, then the card is waited for drawn, as the stl-stage row does. */
async function settleMediaStl(page: Page) {
  const model = page.getByTestId('letibot-media-model').first();
  await model.scrollIntoViewIfNeeded();
  await expect(model).toHaveAttribute('data-status', 'ready', { timeout: 30_000 });
  const card = page.getByTestId('stl-card').first();
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByTestId('stl-viewer').locator('canvas')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1_500);
}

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

const roomsPanel = (page: Page) => page.getByTestId('letibot-rooms-panel');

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
    const item = page.locator('[role^="menuitem"]', { hasText: 'letibot rooms' });
    await expect(item).toBeVisible();
    if (!(await panel.isVisible().catch(() => false))) {
      await item.click();
    }
  }
  await expect(panel).toBeVisible();
}

/**
 * The session's own controls, read the way a person reads them: the native selector is the SESSION
 * picker (it says "Session" and names the seat), and the two chips show the LLM the session runs
 * and the mode it stands in, never the bare words. A header with room for the chips shows them; a
 * phone has them gone, and the same rows live in the header's one overflow menu. The name is said
 * once: this renamed chat keeps its title, while a chat named after its seat leaves the slot empty.
 */
async function readSessionControls(page: Page, named: string) {
  const selector = page.getByTestId('model-selector-button');
  const title = page.getByTestId('header-conversation-title');
  await expect(selector, 'the native selector is the session picker').toHaveAttribute(
    'aria-label',
    'Session',
  );
  await expect(selector, 'it shows the session handle').toContainText(TOOL);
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
    await expect(page.getByTestId('letibot-llm-deepseek-v4.1-flash')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await expect(page.getByTestId('letibot-mode-default')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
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
  await expect(selector, 'the picker still names the session').toContainText(TOOL);
  await expect(title, 'the seat name is not said a second time').toHaveCount(0);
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
  /** Anything the mock needs after that reset and before the page opens — the box's rooms, say. */
  before?: (mock: APIRequestContext) => Promise<void>;
  /** What the page does once the chat is open. */
  arrange?: (page: Page) => Promise<void>;
  surface: (page: Page) => Locator;
  layers?: (page: Page) => Locator[];
  allowScroll?: (page: Page) => Locator[];
  allowEllipsis?: (page: Page) => Locator[];
  /** False when the surface is a line of plain text: nothing in it is a Tab stop. */
  focus?: boolean;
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
    arrange: async (page) => {
      await page.getByTestId('letibot-card-hide').click();
    },
    surface: (page) => page.getByTestId('letibot-card-pill'),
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
    id: 'island-long-title',
    chat: 'elsewhere',
    cards: { [ISLAND]: THREE_CARDS },
    surface: island,
    layers: chatLayers,
  },
  {
    id: 'island-cyrillic',
    chat: 'elsewhere',
    cards: { [REVIEW]: THREE_CARDS },
    surface: island,
    layers: chatLayers,
  },
  {
    id: 'card-line',
    chat: 'line',
    live: true,
    cards: { [DOCK]: [card('req-e2e-1', TITLE_200, BODY_200, ['postgres', 'sqlite'])] },
    surface: (page) => page.getByTestId('letibot-card').last(),
    layers: chatLayers,
  },
  {
    id: 'tool-row-collapsed',
    chat: 'tool',
    live: true,
    cards: {},
    arrange: (page) => setToolExpanded(page, false),
    surface: (page) => page.getByTestId('letibot-tool').first(),
    layers: chatLayers,
  },
  {
    id: 'tool-row-expanded',
    chat: 'tool',
    live: true,
    cards: {},
    arrange: (page) => setToolExpanded(page, true),
    surface: (page) => page.getByTestId('letibot-tool').first(),
    layers: chatLayers,
  },
  {
    id: 'diff-card',
    chat: 'diff',
    live: true,
    cards: {},
    surface: (page) => page.getByTestId('letibot-tool-diffs').first(),
    layers: chatLayers,
    // A folder cuts to an ellipsis; the file name beside it is kept whole.
    allowEllipsis: (page) => [page.getByTestId('letibot-diff-dir')],
  },
  {
    id: 'tool-payload',
    chat: 'payload',
    live: true,
    cards: {},
    arrange: (page) => setToolExpanded(page, true),
    surface: (page) => page.getByTestId('letibot-tool-payload').first(),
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
    id: 'mermaid',
    chat: 'mermaid',
    surface: (page) => page.getByTestId('message-body').last(),
    layers: chatLayers,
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
  // The media a tool made (tool-media): the row under the tool call, not the call's own toggle.
  {
    id: 'media-image',
    chat: 'mediaImage',
    live: true,
    cards: {},
    arrange: (page) => settleMedia(page),
    surface: (page) => page.getByTestId('letibot-tool-media').first(),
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
      const frame = page.getByTestId('letibot-media-image-frame').first();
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
    surface: (page) => page.getByTestId('letibot-tool-media').first(),
    layers: chatLayers,
  },
  {
    id: 'media-pictures',
    chat: 'mediaPictures',
    live: true,
    cards: {},
    arrange: (page) => settleMedia(page),
    surface: (page) => page.getByTestId('letibot-tool-media').first(),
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
    arrange: (page) => settleMedia(page, 'last'),
    surface: (page) => page.getByTestId('letibot-tool-media').last(),
    layers: chatLayers,
  },
  {
    id: 'media-files',
    chat: 'mediaErrors',
    live: true,
    cards: {},
    arrange: (page) => settleMedia(page),
    surface: (page) => page.getByTestId('letibot-tool-media').first(),
    layers: chatLayers,
    // A file name may cut to an ellipsis inside its row.
    allowEllipsis: (page) => [page.locator('[data-testid="letibot-media-file"] span.truncate')],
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
];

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
      localStorage.setItem('navVisible', nav);
      localStorage.setItem('color-theme', chosen);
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

/** The chats survive worker restarts through this file: a failing test starts the next worker. */
const SEATS_FILE = path.join(process.env.E2E_REPORT_DIR ?? os.tmpdir(), 'reflow-seats.json');
let seats: Seats | null = null;

test.beforeAll(async ({ browser }) => {
  /* Twenty chats, one turn each on a cold stack: the hook's own timeout, not a test's, since the
     default 120 s ran out on the last of them. */
  test.setTimeout(300_000);
  const mock = await pwRequest.newContext({ baseURL: MOCK });
  const { api } = await apiAs('alex');
  const saved = fs.existsSync(SEATS_FILE)
    ? ((JSON.parse(fs.readFileSync(SEATS_FILE, 'utf8')) as Seats) ?? null)
    : null;
  const existing: APIResponse[] = saved
    ? await Promise.all(Object.values(saved).map((id) => api.get(`/api/convos/${id}`)))
    : [];
  if (saved && existing.length === 20 && existing.every((res) => res.ok())) {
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

  made.elsewhere = await startChat(s, 'reflow elsewhere');
  const cad = await agentId(s, 'CAD designer');
  made.stl = await startChat(s, 'e2e-cad make a 20 mm cube', {
    url: `/c/new?agent_id=${cad}`,
    until: 'Tool finished',
  });
  made.mermaid = await startChat(s, 'draw the flow e2e-mermaid');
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
    'Files changed',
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

  await seed(mock, {});
  seats = made as Seats;
  fs.writeFileSync(SEATS_FILE, JSON.stringify(seats));
  await close(s);
});

for (const [width, height] of VIEWPORTS) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height } });

    for (const feature of FEATURES) {
      for (const theme of THEMES) {
        test(`${feature.id} ${theme}`, async ({ browser }, testInfo) => {
          const mock = await pwRequest.newContext({ baseURL: MOCK });
          await seed(mock, feature.cards ?? {});
          if (feature.before) {
            await feature.before(mock);
          }
          const s = await openAt(browser, 'alex', { width, height }, theme);
          try {
            await openChat(s, seats![feature.chat], feature.live ?? false);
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
              focus: feature.focus,
            });
          } finally {
            await close(s);
            await mock.dispose();
          }
        });
      }
    }
  });
}
