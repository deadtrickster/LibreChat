/**
 * What the mock's head-api holds during a shot round: a waiting board card, a provider notice,
 * room lines with a pinned announcement, seats and their boards, sessions and projects. Spec 89
 * shoots them in one letibot session; spec 107 shoots them as the panels around it.
 */
export const SEED_SEAT = 'e2e-session@staging';

/**
 * The recovered turn's rows as head-api re-reads them: harness notes and the model's no-op replies
 * to them, one room line relayed whole.
 */
export const notesHistory = () => {
  const now = Date.now();
  const turn = 't-ugly#1';
  const row = (seq: number, role: string, text: string) => ({
    seq,
    role,
    text,
    ts: now - (20 - seq) * 1_000,
    turn_id: turn,
  });
  return [
    row(0, 'user', 'e2e-old-deadline what is pending'),
    row(
      1,
      'notice',
      '#7470 [host] from letibot@box1 (external) to all, evidence 24f7b60c0, announce\n> "stack 9 (24f7b60c0) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. New: self-hosted outage wait + auto-resume, provider notices lift on recovery."',
    ),
    row(2, 'assistant', 'Nothing pending.'),
    row(
      3,
      'notice',
      `[monitor] beyond the ask: wrote ${SPILL}/touch-image-test.js outside the worktree; added a skip to ${SPILL}/touch-image-area.js; added a skip to ${SPILL}/old-layout-test.js, and 3 more`,
    ),
    row(
      4,
      'notice',
      '#7471 [host] from letibot@box1 (external) to all, evidence 535414944, announce\n> "stack 10 (535414944) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. TUI user-story fixes, head-api `held` + board answer route."',
    ),
    row(5, 'notice', '[meanwhile] cc@box2 finished the reflow gate: 114 passed'),
    row(6, 'assistant', 'Nothing pending.'),
  ];
};

/** A real session's spill path: long enough to try the column edge of a note or a room line. */
export const SPILL =
  '/home/alex/.cache/letibot/gc/box1.home.example/s-1797541287947235456/tmp/spill';

export const BOARD_CARD = {
  req_id: 'req-ugly-board',
  title: 'Board question from letibot@box1',
  body: 'Which box should run the next staging gate: box2 or box3?',
  choices: ['box2', 'box3'],
};

/** The host room's announcement, word for word as the session's room notes relay it. */
const STACK_10 =
  'stack 10 (535414944) deployed fleet-wide, head-api restarted. Seats: reconnect /mcp. TUI user-story fixes, head-api `held` + board answer route.';

export const ROOM_LINES: {
  author: string;
  kind: string;
  text: string;
  to?: string;
  say?: string;
}[] = [
  {
    author: 'letibot@box1',
    kind: 'external',
    say: 'announce',
    text: STACK_10,
  },
  {
    author: 'cc@box2',
    kind: 'external',
    text: 'gating rc-34d on box2 - specs 96, 97, 98 and the reflow rows, declared.',
  },
  { author: 'operator', kind: 'operator', text: 'still ugly. fix the header chips first' },
  {
    author: 'letibot-artifacts@box1',
    kind: 'session',
    to: 'operator',
    text: `wrote ${SPILL}/touch-image-test.js outside the worktree; it is a scratch file and goes away with the session`,
  },
  {
    author: 'cc@box2',
    kind: 'external',
    say: 'blocker',
    text: 'blocked: box2 disk at 96%, the gate cannot unpack the image',
  },
  { author: 'operator', kind: 'operator', text: 'cleaned /build, go on' },
  {
    author: 'cc@box2',
    kind: 'external',
    text: '**green**: 1276 passed. Branch `ik/rc-34d` at `4f7edbd433`, see https://example.test/report/rc-34d/index.html',
  },
];

/** The pinned line of the host room, over the app as its announcement banner. */
export const PINNED_ROOM = {
  room: 'host',
  members: 6,
  lines: [
    {
      text: STACK_10,
      author: 'letibot@box1',
      say: 'announce',
      pinned: { by: 'operator', ms: Date.now() - 60_000 },
    },
  ],
};

export const BOARDS_SEED = {
  seats: [
    {
      id: 'box1/cc-1',
      name: 'letibot@box1',
      kind: 'cc-seat',
      box: 'box1',
      live: true,
      who: 'letibot@box1 · coordinating rc-34d',
    },
    {
      id: 'box1/s-artifacts',
      name: 'letibot-artifacts@box1',
      kind: 'session',
      box: 'box1',
      live: true,
      who: 'letibot-artifacts@box1 · touch image tests',
    },
    { id: 'box2/cc-3', name: 'cc@box2', kind: 'cc-seat', box: 'box2', live: true },
  ],
  boards: {
    'box1/cc-1': [
      {
        content: 'gate rc-34d on box2: specs and the reflow suite',
        status: 'in_progress',
        by: 'model',
        when: null,
        needs: [],
      },
      {
        content: 'which box runs the next staging gate',
        status: 'pending',
        by: 'model',
        when: null,
        needs: [{ kind: 'operator', content: '' }],
      },
      {
        content: 'push ik/rc-34d once green',
        status: 'pending',
        by: 'operator',
        when: null,
        needs: [],
      },
    ],
    'box1/s-artifacts': [
      { content: 'touch image tests', status: 'in_progress', by: 'model', when: null, needs: [] },
    ],
    'box2/cc-3': [],
  },
  messages: {
    'box1/cc-1': [
      { author: 'operator', kind: 'operator', to: 'letibot@box1', text: 'status of rc-34d?' },
      {
        author: 'letibot@box1',
        kind: 'external',
        to: 'operator',
        text: 'merging boards-v2, then the gate on box2. 3 rows open.',
      },
    ],
  },
};

const SEAT_CC = 'box1/cc-5f1e2d3c-4b5a-4968-8776-655443322110';

const STROPPY_SESSIONS = [
  {
    id: 's-stroppy-sweep',
    title: 'tpcc-sweep',
    model_id: 'tpcc-sweep@box1',
    llm: 'darwin',
    workspace: '/home/alex/Projects/stroppy-rust',
    host: 'box1',
    state: 'running',
    live: true,
    remote_control: true,
    last_activity_ms: Date.now() - 60_000,
    open_cards: 1,
    project: 'stroppy',
  },
  {
    id: 's-stroppy-docs',
    title: 'driver-docs',
    model_id: 'driver-docs@box2',
    llm: 'glm-coding',
    workspace: '/srv/stroppy-rust',
    host: 'box2',
    state: 'stopped',
    live: false,
    remote_control: true,
    last_activity_ms: Date.now() - 3 * 3_600_000,
    open_cards: 0,
    project: 'stroppy',
  },
];

export const SESSIONS = [
  ...STROPPY_SESSIONS,
  {
    id: 's-leticode-reflow',
    title: 'reflow gate after the header merge, every width in both themes',
    model_id: 'reflow@box1',
    llm: 'deepseek41',
    workspace: '/home/alex/Projects/leticode',
    host: 'box1',
    state: 'running',
    live: true,
    remote_control: true,
    last_activity_ms: Date.now() - 20_000,
    open_cards: 2,
    project: 'leticode',
  },
];

const STROPPY = {
  name: 'stroppy',
  folders: { box1: '~/Projects/stroppy-rust', box2: '/srv/stroppy-rust' },
  keys: ['3f2a9c1b7e44', '9b1c0d2e3f40'],
  default_box: 'box2',
  prefer: ['box2', 'box1'],
  boxes: [
    {
      box: 'box2',
      folder: '/srv/stroppy-rust',
      path: '/srv/stroppy-rust',
      key: '9b1c0d2e3f40',
      rank: 0,
    },
    {
      box: 'box1',
      folder: '~/Projects/stroppy-rust',
      path: '/home/alex/Projects/stroppy-rust',
      key: '3f2a9c1b7e44',
      rank: 1,
    },
  ],
  model: 'darwin',
  mode: 'automode',
  engine: 'letibot',
  open_cards: 1,
  open_rows: 3,
  last_activity_ms: Date.now() - 60_000,
  registered: true,
  sessions: STROPPY_SESSIONS,
  seats: [
    {
      name: 'cc@box1',
      id: SEAT_CC,
      seat_id: SEAT_CC,
      kind: 'external',
      connected: true,
      project: '3f2a9c1b7e44',
      project_name: 'stroppy',
      label: 'stroppy-rust',
      doing: 'reading the sweep results for the warehouse scale run',
      box: 'box1',
    },
    {
      name: 'tpcc-sweep@box1',
      id: 'box1/s-stroppy-sweep',
      seat_id: 'box1/s-stroppy-sweep',
      kind: 'session',
      connected: true,
      project: '3f2a9c1b7e44',
      project_name: 'stroppy',
      label: 'stroppy-rust',
      doing: 'in turn',
      box: 'box1',
    },
  ],
  rooms: [
    { room: 'project/3f2a9c1b7e44', box: 'box1' },
    { room: 'project/9b1c0d2e3f40', box: 'box2' },
  ],
  board: [
    {
      seat: SEAT_CC,
      name: 'cc@box1',
      box: 'box1',
      rows: [
        {
          content: 'compare the sweep with the baseline',
          status: 'in_progress',
          by: 'model',
          when: null,
          needs: [],
        },
        {
          content: 'which warehouse count goes in the report',
          status: 'pending',
          by: 'model',
          when: null,
          needs: [{ kind: 'operator', content: '' }],
        },
      ],
    },
    {
      seat: 'box1/s-stroppy-sweep',
      name: 'tpcc-sweep@box1',
      box: 'box1',
      rows: [
        {
          content: 'run the 64-warehouse pass',
          status: 'pending',
          by: 'operator',
          when: null,
          needs: [],
        },
      ],
    },
  ],
};

const noSessions = { sessions: [], seats: [], rooms: [], board: [] };

export const PROJECTS = [
  STROPPY,
  {
    name: 'letibot',
    folders: { box3: '~/Projects/letibot' },
    keys: ['aa11bb22cc33'],
    default_box: 'box3',
    model: 'glm-coding',
    mode: 'automode',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 12,
    last_activity_ms: Date.now() - 10 * 60_000,
    registered: true,
    ...noSessions,
  },
  {
    name: 'fleet',
    folders: { box3: '~' },
    keys: ['dd44ee55ff66'],
    default_box: 'box3',
    model: '',
    mode: '',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 0,
    last_activity_ms: Date.now() - 2 * 86_400_000,
    registered: true,
    ...noSessions,
  },
  {
    name: 'scratch-tool-with-a-long-folder-label',
    folders: { box2: '~/scratch/scratch-tool-with-a-long-folder-label' },
    keys: ['0123456789ab'],
    default_box: 'box2',
    model: '',
    mode: '',
    engine: 'letibot',
    open_cards: 0,
    open_rows: 0,
    last_activity_ms: 0,
    registered: false,
    ...noSessions,
  },
];
