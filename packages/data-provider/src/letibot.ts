/**
 * The letibot head's api contract: the shapes head-api answers with and the payloads its routes
 * take. The fences it writes into a reply are read in the api alone (`packages/api` letibot
 * `parts.ts`); the browser is handed parts, never a fence.
 */
import type { NoticePayload, TMessageContentParts } from './types/content';

export type LetibotCardOptionContract = {
  number: number;
  label: string;
  option_id?: string | null;
  kind?: string;
  disabled: boolean;
};

export type LetibotCardContract = {
  version: number;
  kind: 'question' | 'permission';
  title: string;
  body: string;
  because: string;
  target: string;
  options: LetibotCardOptionContract[];
  options_note: string;
  reply: boolean;
  free_text: boolean;
  settled: boolean;
  note: string;
  /** What was answered in this chat: the chosen option's label, or the free reply. */
  answer: string;
  /** The guard's verdict on a permission, when one was given. */
  advice?: LetibotAdvice;
};

/**
 * The guard's verdict on a permission, as head-api carries it on a card. `consulted` false is a
 * rule's verdict, not a model's; `cites` empty means the verdict cites none of the operator's words.
 */
export type LetibotAdvice = {
  consulted: boolean;
  would: string;
  by: string;
  basis: string;
  cites: string[];
  unsure: string | null;
  latency_ms: number;
};

export type LetibotToolContract = {
  version: number;
  id: string;
  name: string;
  /** What the session calls this tool in its own words. Present, the row says this ahead of
   *  the label the client maps from `name`; `name` stays the id the tooltip carries. */
  label: string;
  target: string;
  outcome: string;
  summary: string;
  output: string;
  /** v2: the call's arguments - the object the model sent while its whole text fits, the bounded
   *  raw text as a string when it was cut, `{}` when the call had none; null in version 1. */
  args: LetibotToolArgs | null;
  args_bytes: number;
  args_truncated: boolean;
  /** v2: what the whole output weighed, so a preview says what is missing. */
  output_bytes: number;
  /** v2: the fence cut the preview, or the row is itself a seam of a spilled result. */
  output_truncated: boolean;
  /** v2: the 16-hex locator of a spilled result; null when nothing spilled. */
  spill: string | null;
  /** The files an edit, write or apply_patch changed, each as a unified diff. */
  edits: LetibotFileDiffContract[];
};

/** What the model sent the call: an object, or the bounded raw text of one too long to carry. */
export type LetibotToolArgs = Record<string, unknown> | string;

export type LetibotDiffOp = 'context' | 'add' | 'del';

export type LetibotDiffLineContract = {
  op: LetibotDiffOp;
  /** The line's number on its side; null where that side has no line (an add has no old). */
  old: number | null;
  new: number | null;
  text: string;
};

export type LetibotHunkContract = {
  old_start: number;
  old_lines: number;
  new_start: number;
  new_lines: number;
  lines: LetibotDiffLineContract[];
};

export type LetibotFileDiffContract = {
  path: string;
  created: boolean;
  added: number;
  removed: number;
  truncated: boolean;
  hunks: LetibotHunkContract[];
  /** Why the call did not apply and the two sides are only what it proposed; empty once applied. */
  note: string;
};

/** One row of a turn's `letibot-files` fence: a path and its counts, no diff. */
export type LetibotFileChangeContract = {
  path: string;
  added: number;
  removed: number;
  created: boolean;
};

export type LetibotFilesContract = {
  version: number;
  files: LetibotFileChangeContract[];
};

export type LetibotMediaKind = 'image' | 'model' | 'video' | 'file';

/**
 * One item a media fence names. The fence carries no byte: `GET /sessions/{model}/media/{id}`
 * brings them, owner-only. `bytes` is absent (null) when the head could not measure the file - absent
 * is not 0 - and `width`/`height` are a picture's pixels and only a picture's.
 */
/** A media item the session offers as an edit, for the person to accept or reject. */
export type LetibotMediaProposal = {
  id: string;
  state: 'proposed' | 'accepted' | 'rejected';
  base_version: number | null;
};

export type LetibotMediaItem = {
  id: string;
  kind: LetibotMediaKind;
  mime: string;
  /** The file's own name, never its path. */
  name: string;
  bytes: number | null;
  width: number | null;
  height: number | null;
  /** Absent unless the item is offered as an edit. */
  proposal?: LetibotMediaProposal;
};

/** The `letibot-media` fence after a call's tool fence: what the call made that a person can look at. */
export type LetibotMediaContract = {
  version: 1;
  /** The call whose tool fence precedes this fence. */
  call_id: string;
  items: LetibotMediaItem[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

const finite = count;

const present = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

/** A card's `advice`, or null when there is none or it is not one. */
export function parseLetibotAdvice(value: unknown): LetibotAdvice | null {
  if (!isRecord(value) || typeof value.would !== 'string') {
    return null;
  }
  return {
    consulted: value.consulted === true,
    would: value.would.trim(),
    by: text(value.by),
    basis: text(value.basis),
    cites: Array.isArray(value.cites)
      ? value.cites.filter((cite): cite is string => typeof cite === 'string')
      : [],
    unsure: typeof value.unsure === 'string' && value.unsure.trim() !== '' ? value.unsure : null,
    latency_ms: count(value.latency_ms),
  };
}

/** The custom endpoint that serves letibot sessions unless a deployment names another. */
export const LETIBOT_ENDPOINT = 'letibot';

/** What a turn asks the endpoint for beyond its text: right now, only the rest
 *  of the turn a card answer unblocked. */
export type LetibotTurn = { follow?: boolean };

/** The turn marker a follow submission carries, so the endpoint streams the
 *  session's running turn instead of answering a new prompt. */
export const LETIBOT_FOLLOW_TURN: LetibotTurn = { follow: true };

/** One card head-api holds open for a session, as `GET /api/letibot/cards` forwards it. */
export type LetibotHeadCard = {
  req_id: string;
  /**
   * What the card asks for. `sudo` and `secret` are answered with a value that is never kept,
   * `text` with a plain one; both go by the secret route, never as a message.
   */
  kind: 'question' | 'permission' | 'sudo' | 'secret' | 'text';
  title: string;
  body: string;
  /** `kind: 'allow_always'` marks the rung that writes a permission rule; `rule` is what it writes. */
  choices: { index: number; label: string; kind?: string; rule?: string }[];
  free_reply: boolean;
  created_ms: number;
  /** Whether the answer field hides what is typed. A secret is masked unless head-api says not. */
  masked?: boolean;
  /** Whose card it is: this session's own, or a board question relayed onto it. */
  owner?: 'session' | 'board';
  /** The asking seat's handle (`name@box`), or a raw seat id head-api still sends. */
  seat?: string;
  seat_id?: string;
  /** The asking seat's board row title, on a board card. */
  board_row?: string;
  /** A board card's answer goes back to the seat that asked, so it never offers the rung. */
  allow_always_hidden?: boolean;
  /** The guard's verdict on a permission, when one was given. */
  advice?: LetibotAdvice;
};

export type LetibotCardsResponse = { cards: LetibotHeadCard[] };

/** The answer to exactly one card: a choice index or free text, named by `req_id`. */
export type LetibotAnswerPayload = {
  endpoint: string;
  model: string;
  req_id: string;
  /** The conversation being answered in: the server settles the card's message line there. */
  conversation_id?: string;
  choice?: number;
  text?: string;
  /** On the `allow_always` choice, the glob to write; empty means the rule head-api listed. */
  pattern?: string;
};

/**
 * A value for one secret or text card, or the refusal of it. This is the only payload that ever
 * carries a value, and the server forwards it to head-api and keeps nothing.
 */
export type LetibotSecretPayload = {
  endpoint: string;
  model: string;
  req_id: string;
  value?: string;
  refuse?: true;
};

/**
 * The whole of one tool call, as `GET /api/letibot/tool` forwards head-api's answer: nothing
 * bounded, and `full` is the honest word about `output` - false when a spilled result's file was
 * gone and the route answered with what the row kept.
 */
export type LetibotToolPayload = {
  version: number;
  id: string;
  name: string;
  target: string;
  outcome: string;
  args: LetibotToolArgs;
  args_bytes: number;
  args_truncated: boolean;
  output: string;
  output_bytes: number;
  full: boolean;
  /** Present only when the output spilled. */
  spill?: string;
};

/** One verb head-api lists as runnable from a chat, in the order it lists them: head-side first. */
export type LetibotVerb = { verb: string; args: string; about: string };

export type LetibotVerbsResponse = { verbs: LetibotVerb[] };

/** The one line a chat runs: `/effort low`, exactly as head-api takes it. */
export type LetibotVerbPayload = { endpoint: string; model: string; line: string };

/** What running it answered: whether the daemon took the line, and its own sentence. */
export type LetibotVerbRunResponse = { verb: string; ok: boolean; text: string };

/** Open cards of one letibot conversation, as the sidebar badge and the island read them. */
export type LetibotOpenConversation = {
  conversationId: string;
  title: string;
  model: string;
  count: number;
  req_ids: string[];
};

export type LetibotOpenCards = { total: number; conversations: LetibotOpenConversation[] };

export type LetibotNoticeLevel = 'warn' | 'error' | 'info';

/** The code head-api's notice carries for a turn that outlived its completion stream. */
export const LETIBOT_TURN_CONTINUES = 'turn_continues';

/** One notice the provider raised: a `letibot-notice` fence in a completion, or `/status`. */
/** The `follow` route head-api adds to the one notice about a turn past the stream deadline. */
export type LetibotNoticeFollow = {
  method: string;
  path: string;
  body: Record<string, unknown>;
};

export type LetibotNotice = {
  version: 1;
  level: LetibotNoticeLevel;
  /** What happened: head-api's `code` (or the older `kind`): `provider_stall`, `turn_continues`, ... */
  kind: string;
  text: string;
  since_ms: number;
  model: string;
  /** The route a chat calls to pick the rest of a running turn up; null on every other notice. */
  follow: LetibotNoticeFollow | null;
  /** Where a harness note came from (`#host · alex@box`); absent on every other notice. */
  label?: string;
};

/** The line a stopped turn ends with. It is a notice, not prose: the api maps it to one. */
export const LETIBOT_STOPPED_MARKER = '_Stopped._';
export const LETIBOT_STOPPED_TEXT = 'Stopped.';

/** Below this a `since_ms` is an age, above it an epoch stamp: no notice has stood for 31 years. */
const NOTICE_EPOCH_FLOOR_MS = 1_000_000_000_000;

/**
 * When a notice first stood, epoch ms, or undefined when that is not known. head-api's `since_ms`
 * is how long ago it stood, so it means something only against the moment it was read (`at`).
 */
export function noticeSinceMs(sinceMs: number, at?: number): number | undefined {
  if (!Number.isFinite(sinceMs) || sinceMs <= 0) {
    return undefined;
  }
  if (sinceMs >= NOTICE_EPOCH_FLOOR_MS) {
    return sinceMs;
  }
  return at != null && at > sinceMs ? at - sinceMs : undefined;
}

/**
 * The head's notice as the shared part carries it. `/status` answers in the head's own field names
 * and always fills both strings in, so this is where the two shapes meet: the component that draws
 * a notice reads one type, whichever way the notice arrived. `at` is when the notice was read; a
 * stored one has none, and says no "since".
 */
export function noticePayload(notice: LetibotNotice, at?: number): NoticePayload {
  const sinceMs = noticeSinceMs(notice.since_ms, at);
  return {
    level: notice.level,
    text: notice.text,
    ...(notice.kind ? { kind: notice.kind } : {}),
    ...(sinceMs != null ? { sinceMs } : {}),
    ...(notice.model ? { model: notice.model } : {}),
    ...(notice.label ? { label: notice.label } : {}),
  };
}

/** `stopped` is the store's answer: the session is exposed, but no daemon stands behind it. */
export type LetibotSessionState = 'running' | 'asking' | 'idle' | 'stopped';

/**
 * The session's last measurement, as head-api's `ctx` row spells it: the prompt tokens of its last
 * turn, the window it plans compaction against, and the share of that prompt the provider served
 * from cache. All three read zero when nothing has been measured yet, which is not a full window.
 */
export type LetibotContext = {
  resident: number;
  window: number;
  cached_pct: number;
};

/**
 * What a session's place in the queue is set to. `auto` is the daemon's own rule — the session runs
 * interactive only while a head reports a person looking at it — and the other two words are a
 * person overriding that rule for this one session.
 */
export type LetibotPrioritySet = 'auto' | 'interactive' | 'background';

/**
 * What the session's model calls are scheduled as. `batch` is the wire word for a session nobody is
 * looking at, where `background` is the word the setting takes.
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
 * right now. `effective` is null under `auto`, where the answer is a reading of who is looking and
 * moves between one request and the next.
 */
export type LetibotPriority = {
  set: LetibotPrioritySet;
  effective: LetibotPriorityEffective | null;
};

/** What a session no person has touched runs as. */
export const LETIBOT_PRIORITY_AUTO: LetibotPriority = { set: 'auto', effective: null };

/** What a chat reports about its own page: whether a person has it open and in sight. */
export type LetibotVisibilityPayload = { endpoint: string; model: string; visible: boolean };

/** head-api's answer: the same word back. */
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

/** What stops a session's turn: the session by its endpoint and model, or by the conversation. */
export type LetibotInterruptPayload = {
  endpoint?: string;
  model?: string;
  conversationId?: string;
};

/** head-api's answer: whether it had a turn to stop, and that turn's id when it named one. */
export type LetibotInterruptResponse = { interrupting: boolean; turn_id: string | null };
/** Where a session's LLM runs: a model this deployment hosts, or one it calls out to. */
export type LetibotModelHosting = 'self' | 'cloud';

/** One LLM a letibot session can run, as `GET /api/letibot/models` forwards it. */
export type LetibotModelOption = {
  id: string;
  label: string;
  /** The context window in tokens, or null when head-api does not report one. */
  window: number | null;
  hosting: LetibotModelHosting;
  /** Who serves it (`deepseek41`), when head-api names one; else read off the id's prefix. */
  provider?: string;
  /** False for a door head-api says it cannot reach now; absent means it can. */
  available?: boolean;
};

export type LetibotModelsResponse = { current: string; models: LetibotModelOption[] };

/** When a model switch takes effect: at once, or at the end of the turn in flight. */
export type LetibotModelWhen = 'now' | 'turn_end';

export type LetibotModelSwitchResponse = { current: string; applies: LetibotModelWhen };

/** A mode change either lands (200) or raises a consent card the user must answer (202). */
export type LetibotModeResponse = { mode: string } | { pending_card: string };

/** One permission point, with what it lets through unasked — head-api's `modes` row. */
export type LetibotModeOption = { mode: string; about: string };

/** The points a session can stand at, narrowest first, and the point it stands at now. */
export type LetibotModesResponse = { modes: LetibotModeOption[]; current: string };

export type LetibotStatusResponse = {
  /** The session, which is the conversation's `model` in LibreChat. */
  model: string;
  /** The LLM the session runs — a different thing from the session, and what the chip shows. */
  llm: string;
  state: LetibotSessionState;
  /** Whatever head-api is currently saying about the session, or null. */
  notice: unknown;
  /** The session's last measurement: what is resident, the window, and what came from cache. */
  ctx: LetibotContext;
  /** The point the session stands at, in the daemon's own words; '' when head-api said nothing. */
  mode: string;
  /** The running turn's id, null while the session is idle. */
  turn_id: string | null;
  /** What the session is set to and scheduled as, or null when its head-api does not report it. */
  priority: LetibotPriority | null;
  /** What the running turn waits on right now, or null when head-api does not report it. */
  progress?: LetibotProgress | null;
  /** The last finished turn's figures, or null when head-api does not report them. */
  last_turn?: LetibotLastTurn | null;
};

/** The TUI header's tail: the last turn's output rate, wall time and output tokens. A figure
 *  head-api did not send is null and is not drawn. */
export type LetibotLastTurn = {
  tok_per_s: number | null;
  duration_ms: number | null;
  out_tokens: number | null;
};

/** Where a running turn is: its prompt queued, waiting for a model seat, the model reading the
 *  prompt, thinking, a tool running, or writing. */
export type LetibotProgressPhase = 'queued' | 'seat' | 'prefill' | 'thinking' | 'tool' | 'writing';

/** A prefill's counters in the server's tokens; `estimated` when the daemon computed them. */
export type LetibotPrefill = {
  total: number;
  cache: number;
  processed: number;
  time_ms: number;
  estimated: boolean;
};

export type LetibotProgress = {
  phase: LetibotProgressPhase;
  /** When the phase began, Unix ms, or null when head-api did not say. */
  since_ms: number | null;
  /** Prompts ahead of this one, while queued. */
  ahead: number | null;
  prefill: LetibotPrefill | null;
  /** The running tool, while one runs. */
  tool: { name: string; label: string } | null;
};

/**
 * The modes a session can be set to. head-api's `POST /mode` takes one of these ids; this list is
 * the chip's own words and the consent hint, for the moment before `GET /modes` has answered.
 */
export const LETIBOT_MODES: readonly { id: string; label: string; needsConsent: boolean }[] = [
  { id: 'default', label: 'Default', needsConsent: false },
  { id: 'writes-allowed', label: 'Writes allowed', needsConsent: false },
  { id: 'allow-all', label: 'Allow all', needsConsent: true },
];

/** The label a mode chip shows; an unknown id reads as itself rather than as nothing. */
export function letibotModeLabel(mode: string): string {
  const found = LETIBOT_MODES.find((entry) => entry.id === mode);
  return found != null ? found.label : mode;
}

/** One subagent a letibot session is running or has run, as `GET …/children` lists it. */
export type LetibotChild = {
  id: string;
  /** The child's title, or its short id while it has none. */
  title: string;
  state: LetibotChildState;
  model: string;
  started_ms: number;
  /** The first line of its last answer, bounded to 200 characters; empty while it has said none. */
  last_message_preview: string;
};

/** A child's state in head-api's own words: `running`, `done`, `stopped mid-turn`, `idle`, `stopped`. */
export type LetibotChildState = 'running' | 'done' | 'stopped mid-turn' | 'idle' | 'stopped';

export type LetibotChildrenResponse = { children: LetibotChild[] };

/** One row of a child's transcript. A tool row's `block` is the version 2 fence the stream sends. */
export type LetibotChildRow = {
  /** The row's place in the transcript, so a kind the page does not draw is a hole, not a renumbering. */
  i: number;
  kind: 'user' | 'assistant' | 'tool';
  text: string;
  /** Who said a user row: the operator, or a seat's handle. */
  speaker?: string;
  ts: number;
  truncated?: boolean;
  /** An assistant row that carries calls: their ids and names, before their tool rows arrive. */
  calls?: { id: string; name: string }[];
  /** A tool row: the call's id, and its fence. */
  call_id?: string;
  block?: string;
  /** The fence mapped to a content part, so the drawer draws the same native row as the chat. */
  part?: TMessageContentParts;
};

export type LetibotChildTranscriptResponse = {
  child: string;
  rows: LetibotChildRow[];
  /** Every row the read handed over, drawn or not. */
  total: number;
  /** The rows of the transcript the read no longer carries. */
  dropped: number;
  /** The ordinal to ask with for the page one row older; null when the page reaches the top. */
  next_before: number | null;
  /** The child's open cards, as the dock lists them, when it has any. */
  open_cards?: LetibotHeadCard[];
};

/** A row's status in the daemon's words; nothing is added on the way through. */
export const LETIBOT_TODO_STATUSES = [
  'pending',
  'in_progress',
  'completed',
  'postponed',
  'cancelled',
] as const;

export type LetibotTodoStatus = (typeof LETIBOT_TODO_STATUSES)[number];

/** One edge a board row waits on, as the daemon holds it. */
export type LetibotTodoNeed = { kind: string; content: string };

/** One row of the session's board. `by` is `model`, `operator`, `queue`, `Parent <id>` or `Peer <handle>`. */
export type LetibotTodo = {
  content: string;
  status: LetibotTodoStatus;
  by: string;
  needs: LetibotTodoNeed[];
};

export type LetibotTodosResponse = { todos: LetibotTodo[] };

/** What a write answers: the frame is queued, and `GET …/todos` is where the row is read back. */
export type LetibotTodoWriteResponse = {
  accepted: boolean;
  content: string;
  status: LetibotTodoStatus;
  by: string;
};

export type LetibotTodoPayload = {
  endpoint: string;
  model: string;
  content: string;
  status?: LetibotTodoStatus;
};

/** A refusal with head-api's own code, so the board can say `not_yours` from `no_row`. */
export type LetibotTodoRefusal = { status: number; code: string; message: string };

const CHILD_STATES: readonly string[] = ['running', 'done', 'stopped mid-turn', 'idle', 'stopped'];

const isChildState = (value: unknown): value is LetibotChildState =>
  typeof value === 'string' && CHILD_STATES.includes(value);

const todoStatus = (value: unknown): LetibotTodoStatus =>
  typeof value === 'string' && (LETIBOT_TODO_STATUSES as readonly string[]).includes(value)
    ? (value as LetibotTodoStatus)
    : 'pending';

/** The children list as the drawer reads it: a row without an id is nobody's child. */
export function parseLetibotChildren(value: unknown): LetibotChildrenResponse {
  const list = (value as { children?: unknown } | null)?.children;
  const children: LetibotChild[] = [];
  if (Array.isArray(list)) {
    for (const entry of list) {
      if (!isRecord(entry) || !present(entry.id)) {
        continue;
      }
      children.push({
        id: entry.id.trim(),
        title: text(entry.title),
        state: isChildState(entry.state) ? entry.state : 'idle',
        model: text(entry.model),
        started_ms: finite(entry.started_ms),
        last_message_preview: text(entry.last_message_preview),
      });
    }
  }
  return { children };
}

const ROW_KINDS: readonly string[] = ['user', 'assistant', 'tool'];

/** One transcript row, or null for a shape the drawer cannot draw. */
function childRow(value: unknown): LetibotChildRow | null {
  if (!isRecord(value) || !ROW_KINDS.includes(String(value.kind))) {
    return null;
  }
  const calls = Array.isArray(value.calls)
    ? value.calls.filter(isRecord).map((call) => ({ id: text(call.id), name: text(call.name) }))
    : undefined;
  const row: LetibotChildRow = {
    i: finite(value.i),
    kind: value.kind as LetibotChildRow['kind'],
    text: text(value.text),
    ts: finite(value.ts),
  };
  if (value.speaker != null) {
    row.speaker = text(value.speaker);
  }
  if (value.truncated != null) {
    row.truncated = value.truncated === true;
  }
  if (calls && calls.length > 0) {
    row.calls = calls;
  }
  if (value.call_id != null) {
    row.call_id = text(value.call_id);
  }
  if (value.block != null) {
    row.block = text(value.block);
  }
  if (isRecord(value.part)) {
    row.part = value.part as unknown as TMessageContentParts;
  }
  return row;
}

const CARD_KINDS: readonly string[] = ['question', 'permission', 'sudo', 'secret', 'text'];

const cardKind = (value: unknown): LetibotHeadCard['kind'] =>
  typeof value === 'string' && CARD_KINDS.includes(value)
    ? (value as LetibotHeadCard['kind'])
    : 'question';

/**
 * One page of a child's transcript, as `GET …/children/{child}/transcript` answers it. A row
 * whose kind the drawer does not know is dropped here rather than drawn as nothing, because the
 * cursor walks the ordinals it does draw.
 */
export function parseLetibotChildTranscript(value: unknown): LetibotChildTranscriptResponse {
  const record = isRecord(value) ? value : {};
  const rows = Array.isArray(record.rows)
    ? record.rows.map(childRow).filter((row): row is LetibotChildRow => row !== null)
    : [];
  const next =
    typeof record.next_before === 'number' && Number.isFinite(record.next_before)
      ? record.next_before
      : null;
  const openCards = Array.isArray(record.open_cards)
    ? record.open_cards
        .filter(isRecord)
        .map((card) => ({
          req_id: text(card.req_id),
          kind: cardKind(card.kind),
          title: text(card.title),
          body: text(card.body),
          choices: Array.isArray(card.choices)
            ? card.choices.filter(isRecord).map((choice) => ({
                index: finite(choice.index),
                label: text(choice.label),
                kind: choice.kind == null ? undefined : text(choice.kind),
                rule: choice.rule == null ? undefined : text(choice.rule),
              }))
            : [],
          free_reply: card.free_reply === true,
          created_ms: finite(card.created_ms),
        }))
        .filter((card) => card.req_id !== '')
    : undefined;
  return {
    child: text(record.child),
    rows,
    total: finite(record.total),
    dropped: finite(record.dropped),
    next_before: next,
    ...(openCards && openCards.length > 0 ? { open_cards: openCards } : {}),
  };
}

/**
 * The board as the drawer reads it. `needs` is the row's edges as the daemon holds them; a row
 * without words is no row, so it is not kept.
 */
export function parseLetibotTodos(value: unknown): LetibotTodosResponse {
  const list = (value as { todos?: unknown } | null)?.todos;
  const todos: LetibotTodo[] = [];
  if (Array.isArray(list)) {
    for (const entry of list) {
      if (!isRecord(entry) || !present(entry.content)) {
        continue;
      }
      const needs: LetibotTodoNeed[] = Array.isArray(entry.needs)
        ? entry.needs
            .filter(isRecord)
            .map((need) => ({ kind: text(need.kind), content: text(need.content) }))
        : [];
      todos.push({
        content: entry.content.trim(),
        status: todoStatus(entry.status),
        by: text(entry.by),
        needs,
      });
    }
  }
  return { todos };
}

/** The write's answer; `accepted` is only ever true when head-api said so. */
export function parseLetibotTodoWrite(value: unknown): LetibotTodoWriteResponse {
  const record = isRecord(value) ? value : {};
  return {
    accepted: record.accepted === true,
    content: text(record.content).trim(),
    status: todoStatus(record.status),
    by: text(record.by),
  };
}

/**
 * How full the window is, as a whole percent: the resident share of it. Null when nothing has been
 * measured — a session that has not run a turn yet has no share to colour, and drawing `0%` of a
 * zero window would read as an empty conversation rather than an unmeasured one.
 */
export function letibotCtxShare(ctx: LetibotContext | null | undefined): number | null {
  if (ctx == null || !Number.isFinite(ctx.window) || ctx.window <= 0) {
    return null;
  }
  const resident = Number.isFinite(ctx.resident) && ctx.resident > 0 ? ctx.resident : 0;
  return Math.min(100, Math.round((resident / ctx.window) * 100));
}

/**
 * What share of the last prompt the provider served from cache, or null when there is no reading:
 * head-api answers zeros for a session that has not measured one, and `0% cached` would be a claim
 * about a turn that never ran. A value above a hundred is head-api being wrong, so it is no reading
 * either; a real one is clamped so the chip cannot say `140%`.
 */
export function letibotCachedPct(ctx: LetibotContext | null | undefined): number | null {
  if (ctx == null || !Number.isFinite(ctx.cached_pct) || !Number.isFinite(ctx.resident)) {
    return null;
  }
  if (ctx.resident <= 0) {
    return null;
  }
  if (ctx.cached_pct < 0) {
    return 0;
  }
  return ctx.cached_pct > 100 ? null : Math.round(ctx.cached_pct);
}

/**
 * A token count as the chip and the status bar write it: `262k`, `1.2M`. A thousand is 1000, so a
 * 262144-token window reads `262k`, the way head-api names it.
 */
export function formatLetibotTokens(tokens: number | null | undefined): string {
  if (tokens == null || !Number.isFinite(tokens) || tokens < 0) {
    return '';
  }
  if (tokens < 1000) {
    return String(Math.round(tokens));
  }
  if (tokens < 1_000_000) {
    return `${Math.round(tokens / 1000)}k`;
  }
  const millions = tokens / 1_000_000;
  return `${millions >= 10 ? Math.round(millions) : Math.round(millions * 10) / 10}M`;
}

/**
 * A media item's size as a download row writes it: `332 B`, `17 KiB`, `1.5 MiB` - the words of the
 * fence's own fallback line, which counts a size down (18412 bytes is `17 KiB`). A size the head
 * could not measure reads as empty, never as 0.
 */
export function formatLetibotBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return '';
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  const kib = bytes / 1024;
  if (kib < 1024) {
    return `${kib < 10 ? Math.floor(kib * 10) / 10 : Math.floor(kib)} KiB`;
  }
  const mib = kib / 1024;
  return `${mib < 10 ? Math.floor(mib * 10) / 10 : Math.floor(mib)} MiB`;
}

/** A size in words, a thousand to the kilobyte like the token chip: `812 B`, `12 KB`, `1.2 MB`. */
export function formatLetibotChipBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) {
    return '';
  }
  if (bytes < 1000) {
    return `${Math.round(bytes)} B`;
  }
  const scale = bytes < 1_000_000 ? 1000 : 1_000_000;
  const value = bytes / scale;
  const shown = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${shown} ${scale === 1000 ? 'KB' : 'MB'}`;
}
