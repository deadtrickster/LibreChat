/**
 * The mapper: head-api's fenced stream (and a stored message's text) into LibreChat content parts.
 *
 * This module is the repository's one reader of the fence format, for a live stream and for a
 * stored message alike: the browser is never handed a fence.
 */
import {
  Constants,
  ContentTypes,
  ToolCallTypes,
  letibotMediaAttachment,
  cardAdviceOf,
  normalizeServerName,
  noticeSinceMs,
  parseLetibotAdvice,
} from 'librechat-data-provider';
import type {
  CardChoice,
  CardContentPart,
  CardDecision,
  CardKind,
  CardPayload,
  ChangedFile,
  NoticeLevel,
  NoticePayload,
  TAttachment,
  TMessageContentParts,
} from 'librechat-data-provider';
import type { ToolDiffLine, ToolDiffHunk, ToolEditDiff } from 'librechat-data-provider';
// `tool.ts` is the one declaration of the arguments shape; declaring it twice makes the barrel's
// `export *` ambiguous.
import type { LetibotToolArgs } from './tool';
import { LETIBOT_DAEMON_CODE, daemonTag, proseNotes } from './notes';

/** Which chat this content belongs to: only a `letibot` chat carries fences. */
export type LetibotBackend = 'native-agent' | 'letibot';

export type LetibotMapperOptions = {
  backend: LetibotBackend;
  /**
   * Which fences become parts. `all` (default) maps every fence kind; `tools` maps tool fences
   * and leaves every other fence in the text, for a caller that wants only the tool part.
   */
  fences?: 'all' | 'tools';
  /** The message the parts are saved on: a media attachment names it. */
  messageId?: string;
  /** head-api's id for the card the message asks (`metadata.letibotReqId`), when one is known. */
  reqId?: string;
  /** The user the message belongs to: a media attachment names it. */
  userId?: string;
  /** The conversation's endpoint and model: the session a media attachment reads its item from. */
  endpoint?: string;
  model?: string;
  /** When a live stream's bytes arrived: a notice's age is counted back from it. Stored text has
   *  none, and its notices carry no "since". */
  receivedAt?: number;
};

/** One line of a structured per-file diff, as the fence carries it. */
export type LetibotPartDiffLine = ToolDiffLine;

export type LetibotPartDiffHunk = ToolDiffHunk;

/** The structured per-file diff of one call; `note` says why an unapplied change stayed a proposal. */
export type LetibotPartEdit = ToolEditDiff;

/**
 * A tool call part. `name` is the native tool name the renderer registry routes on, while
 * `rawName` keeps the head's own name for the label chain and the tooltip: the bridge is display
 * routing only and nothing mapped is ever sent back to the head.
 */
export type LetibotToolPart = {
  type: ContentTypes.TOOL_CALL;
  tool_call: {
    type: ToolCallTypes.TOOL_CALL;
    id: string;
    name: string;
    args: LetibotToolArgs;
    output: string;
    /** 1: the call arrived in a fence that closed, so it has already run. */
    progress: number;
    runStepStatus: 'completed' | 'failed';
    rawName: string;
    outcome: string;
    label?: string;
    summary?: string;
    target?: string;
    edits?: LetibotPartEdit[];
    truncated?: boolean;
    bytes?: number;
    payloadRef?: string;
    /** The natives' own bounds: which half was cut, and how big each full value is. */
    argsTruncated?: true;
    argsLength?: number;
    outputTruncated?: true;
    outputLength?: number;
    /** How long the call ran and when it closed, as a native run step reports them. */
    runStepDurationMs?: number;
    runStepClosedAt?: number;
  };
};

export type LetibotTextPart = {
  type: ContentTypes.TEXT;
  text: string;
};

export type LetibotCardKind = CardKind;

export type LetibotCardChoice = CardChoice;

/** How the card stands: a card still streaming is not whole and the dock does not hold it. */
export type LetibotCardStatus = CardDecision['status'];

export type LetibotCardDecision = CardDecision;

export type LetibotCardPayload = CardPayload;

/** The shared card part: a question, a permission request, or a value request. */
export type LetibotCardPart = CardContentPart;

/** The shared notice vocabulary: one level set for both chat kinds. */
export type LetibotNoticeLevel = NoticeLevel;

export type LetibotNoticePayload = NoticePayload;

/** A notice part of the shared union, drawn by the one notice component in both kinds of chat. */
export type LetibotNoticePart = Extract<TMessageContentParts, { type: ContentTypes.NOTICE }>;

/** One row of a turn's file list: a path and its counts, no diff. */
export type LetibotChangedFile = ChangedFile;

/** The turn's changed-file list, where it arrived. */
export type LetibotFilesPart = Extract<TMessageContentParts, { type: ContentTypes.CHANGED_FILES }>;

/** Media a call produced, as attachments matched to the call, where they arrived. */
export type LetibotMediaPart = Extract<TMessageContentParts, { type: ContentTypes.MEDIA }>;

export type LetibotPart =
  | LetibotTextPart
  | LetibotToolPart
  | LetibotCardPart
  | LetibotNoticePart
  | LetibotFilesPart
  | LetibotMediaPart;

export type LetibotMapperEvent =
  | { type: 'text'; text: string }
  | { type: 'part'; part: LetibotPart };

/** The mapped message: its parts, and the changed files and media those parts carry. */
export type LetibotMapperResult = {
  parts: LetibotPart[];
  changedFiles: LetibotChangedFile[];
  attachments: TAttachment[];
};

export type LetibotStreamMapper = {
  /** One delta of `delta.content`: the events it settles, in order. */
  push(delta: string): LetibotMapperEvent[];
  /** The stream ended: whatever the last fence or line still held. */
  finish(): LetibotMapperEvent[];
};

const CARD_TAG = 'card';
const TOOL_TAG = 'tool';
const FILES_TAG = 'files';
const MEDIA_TAG = 'media';
const NOTICE_TAG = 'notice';
const NOTICE_TAG_FENCE = `letibot-${NOTICE_TAG}`;
/** One fence the note lifter writes: the notice's JSON on one line. */
const LIFTED_NOTICE = /^```letibot-notice\n(.+)\n```$/;
const FENCE_PREFIX = '```letibot-';
const FENCE_CLOSE = '```';
const FALLBACK_START = '<!-- letibot:fallback:start -->';
const FALLBACK_END = '<!-- letibot:fallback:end -->';
const STOPPED_MARKER = '_Stopped._';
const STOPPED_TEXT = 'Stopped.';
const LEGACY_CARD_REPLY = 'Reply with';

const TOOL_FENCE_VERSIONS: readonly unknown[] = [1, 2];
const CARD_FENCE_VERSIONS: readonly unknown[] = [1];
const CARD_KINDS = ['question', 'permission', 'sudo', 'secret', 'text'];
const MEDIA_KINDS = ['image', 'model', 'video', 'file'] as const;

type FenceTag = 'card' | 'tool' | 'files' | 'media' | 'notice' | 'unknown';

type ToolContract = {
  version: number;
  id: string;
  name: string;
  label: string;
  target: string;
  outcome: string;
  summary: string;
  output: string;
  args: LetibotToolArgs | null;
  args_bytes: number;
  args_truncated: boolean;
  output_bytes: number;
  output_truncated: boolean;
  spill: string | null;
  edits: LetibotPartEdit[];
  /** When the call started (epoch ms) and how long it ran; null when the head did not say. */
  started_ms: number | null;
  duration_ms: number | null;
};

type CardContract = {
  version: number;
  kind: LetibotCardKind;
  /** The head's own kind word (`sudo`, `secret`, ...), for display. */
  variant: string;
  advice: CardPayload['advice'] | undefined;
  title: string;
  body: string;
  because: string;
  target: string;
  options: LetibotCardChoice[];
  options_note: string;
  reply: boolean;
  free_text: boolean;
  settled: boolean;
  masked: boolean;
  note: string;
  answer: string;
  req_id: string;
};

type FilesContract = { version: number; files: LetibotChangedFile[] };
type NoticeContract = {
  version: number;
  level: LetibotNoticeLevel;
  kind: string;
  text: string;
  since_ms: number;
  model: string;
  label?: string;
};
type MediaItemContract = {
  id: string;
  kind: (typeof MEDIA_KINDS)[number];
  mime: string;
  name: string;
  bytes: number | null;
  width: number | null;
  height: number | null;
};
type MediaContract = { version: number; call_id: string; items: MediaItemContract[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A fence's timing field: a non-negative finite number, else null, so a missing value never
 *  reads as an instant call. */
function timing(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function defined<T>(value: T | null): value is T {
  return value !== null;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function diffLine(value: unknown): LetibotPartDiffLine | null {
  if (!isRecord(value)) {
    return null;
  }
  // An op the reader does not know draws as it was, without a colour of its own.
  const op: LetibotPartDiffLine['op'] =
    value.op === 'add' || value.op === 'del' ? value.op : 'context';
  return { op, old: numOrNull(value.old), new: numOrNull(value.new), text: text(value.text) };
}

/** A hunk without a lines list, or with nothing in it, has nothing to draw and is not kept. */
function diffHunk(value: unknown): LetibotPartDiffHunk | null {
  if (!isRecord(value) || !Array.isArray(value.lines)) {
    return null;
  }
  const lines = value.lines.map(diffLine).filter(defined);
  if (lines.length === 0) {
    return null;
  }
  return {
    oldStart: count(value.old_start),
    oldLines: count(value.old_lines),
    newStart: count(value.new_start),
    newLines: count(value.new_lines),
    lines,
  };
}

function fileDiff(value: unknown): LetibotPartEdit | null {
  if (!isRecord(value) || typeof value.path !== 'string' || value.path.length === 0) {
    return null;
  }
  return {
    path: value.path,
    created: value.created === true,
    added: count(value.added),
    removed: count(value.removed),
    truncated: value.truncated === true,
    hunks: Array.isArray(value.hunks) ? value.hunks.map(diffHunk).filter(defined) : [],
    note: typeof value.note === 'string' ? value.note.trim() : '',
  };
}

function fileChange(value: unknown): LetibotChangedFile | null {
  if (!isRecord(value) || typeof value.path !== 'string' || value.path.length === 0) {
    return null;
  }
  return {
    path: value.path,
    added: count(value.added),
    removed: count(value.removed),
    created: value.created === true,
  };
}

function cardChoice(value: unknown, index: number): LetibotCardChoice {
  const option = isRecord(value) ? value : {};
  return {
    number: typeof option.number === 'number' ? option.number : index + 1,
    label: text(option.label),
    optionId: typeof option.option_id === 'string' ? option.option_id : null,
    kind: text(option.kind) || 'choice',
    disabled: option.disabled === true,
  };
}

/** `question` and `permission` are their own kinds; `sudo`, `secret` and `text` all ask for a value. */
function cardKind(value: unknown): LetibotCardKind | null {
  if (value === 'question' || value === 'permission') {
    return value;
  }
  if (value === 'sudo' || value === 'secret' || value === 'text') {
    return 'value';
  }
  return null;
}

function cardContract(value: unknown): CardContract | null {
  if (!isRecord(value) || !CARD_FENCE_VERSIONS.includes(value.version)) {
    return null;
  }
  if (!CARD_KINDS.includes(value.kind as string)) {
    return null;
  }
  if (value.options !== undefined && !Array.isArray(value.options)) {
    return null;
  }
  const kind = cardKind(value.kind);
  if (kind === null) {
    return null;
  }
  const question = value.kind === 'question';
  const options = (Array.isArray(value.options) ? value.options : []).map(cardChoice);
  return {
    version: 1,
    kind,
    variant: text(value.kind),
    advice: cardAdviceOf(parseLetibotAdvice(value.advice)).advice,
    title: text(value.title),
    body: text(value.body),
    because: text(value.because),
    target: text(value.target),
    options,
    options_note: text(value.options_note),
    reply: typeof value.reply === 'boolean' ? value.reply : question,
    free_text: typeof value.free_text === 'boolean' ? value.free_text : question,
    settled: value.settled === true,
    masked:
      typeof value.masked === 'boolean'
        ? value.masked
        : value.kind === 'sudo' || value.kind === 'secret',
    note: text(value.note),
    answer: text(value.answer),
    req_id: text(value.req_id),
  };
}

function filesContract(value: unknown): FilesContract | null {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.files)) {
    return null;
  }
  const files = value.files.map(fileChange).filter(defined);
  return files.length > 0 ? { version: 1, files } : null;
}

/** An item needs its id and one of the four kinds; a key it does not carry is null, never 0. */
function mediaItem(value: unknown): MediaItemContract | null {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id.length === 0) {
    return null;
  }
  const kind = MEDIA_KINDS.find((candidate) => candidate === value.kind);
  if (kind === undefined) {
    return null;
  }
  return {
    id: value.id,
    kind,
    mime: text(value.mime),
    name: text(value.name),
    bytes: numOrNull(value.bytes),
    width: numOrNull(value.width),
    height: numOrNull(value.height),
  };
}

function mediaContract(value: unknown): MediaContract | null {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.items)) {
    return null;
  }
  const items = value.items.map(mediaItem).filter(defined);
  return items.length > 0 ? { version: 1, call_id: text(value.call_id), items } : null;
}

function toolArgs(value: unknown): LetibotToolArgs | null {
  if (isRecord(value)) {
    return value;
  }
  return typeof value === 'string' ? value : null;
}

function toolContract(value: unknown): ToolContract | null {
  if (!isRecord(value) || !TOOL_FENCE_VERSIONS.includes(value.version)) {
    return null;
  }
  if (typeof value.name !== 'string' || value.name.length === 0) {
    return null;
  }
  return {
    version: value.version as number,
    id: text(value.id),
    name: value.name,
    label: text(value.label),
    target: text(value.target),
    outcome: text(value.outcome) || 'ok',
    summary: text(value.summary),
    output: text(value.output),
    args: toolArgs(value.args),
    args_bytes: count(value.args_bytes),
    args_truncated: value.args_truncated === true,
    output_bytes: count(value.output_bytes),
    output_truncated: value.output_truncated === true,
    spill: typeof value.spill === 'string' && value.spill !== '' ? value.spill : null,
    edits: Array.isArray(value.edits) ? value.edits.map(fileDiff).filter(defined) : [],
    started_ms: timing(value.started_ms),
    duration_ms: timing(value.duration_ms),
  };
}

/** A notice of the version this reader knows; a level it does not know reads as info. */
function noticeContract(value: unknown): NoticeContract | null {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.text !== 'string' ||
    !value.text.trim()
  ) {
    return null;
  }
  return {
    version: 1,
    level: value.level === 'warn' || value.level === 'error' ? value.level : 'info',
    // head-api names a notice's kind `code`; an older head wrote `kind`.
    kind: text(value.code) || text(value.kind),
    text: value.text.trim(),
    since_ms: count(value.since_ms),
    model: text(value.model),
    ...(text(value.label) ? { label: text(value.label) } : {}),
  };
}

/**
 * The head's tool names → the native registry's names (`Part.tsx`'s `tools` map). Display routing
 * only: `read_file`, `create_file`/`edit_file`, `bash_tool` and the memory calls each have their
 * own renderer, and any other name draws the generic native row unchanged.
 */
const TOOL_NAME_BRIDGE: Readonly<Record<string, string>> = {
  read: 'read_file',
  edit: 'edit_file',
  write: 'create_file',
  bash: 'bash_tool',
  set_memory: 'set_memory',
  delete_memory: 'delete_memory',
};

/**
 * The head's own MCP id (`mcp__<server>__<tool>`) read as the native registry's key
 * (`<tool>_mcp_<normalized server>`), the name every MCP title and server lookup is keyed on.
 * A name that is not that shape - a server with no tool, an empty half - stays null.
 */
export function bridgeMCPToolName(name: string): string | null {
  const prefix = 'mcp__';
  if (!name.startsWith(prefix)) {
    return null;
  }
  const rest = name.slice(prefix.length);
  const at = rest.indexOf('__');
  if (at <= 0 || at + 2 >= rest.length) {
    return null;
  }
  const server = rest.slice(0, at);
  const tool = rest.slice(at + 2);
  return `${tool}${Constants.mcp_delimiter}${normalizeServerName(server)}`;
}

/**
 * The native name a head tool name draws as. `apply_patch` is a `create_file` only when it
 * creates files and removes nothing, and an `edit_file` otherwise; a mounted MCP tool takes the
 * registry's own key so its server and advertised title resolve.
 */
export function bridgeToolName(name: string, edits: readonly LetibotPartEdit[] = []): string {
  const mcp = bridgeMCPToolName(name);
  if (mcp !== null) {
    return mcp;
  }
  if (name === 'apply_patch') {
    const createsOnly =
      edits.length > 0 && edits.every((edit) => edit.created && edit.removed === 0);
    return createsOnly ? 'create_file' : 'edit_file';
  }
  return TOOL_NAME_BRIDGE[name] ?? name;
}

/** The client's own outcome rule (`LetibotMessage.outcomeStatus`), so both sides agree on a row. */
function outcomeStatus(outcome: string): 'completed' | 'failed' {
  return outcome === 'failed' || outcome === 'denied' || outcome === 'timeout'
    ? 'failed'
    : 'completed';
}

/** The string under a key in JSON that is still arriving, whole or cut where the stream stopped. */
function partialText(raw: string, pattern: RegExp): string {
  let value = pattern.exec(raw)?.[1] ?? '';
  // A cut inside the last escape drops that escape: what is whole is kept.
  while (value.length > 0) {
    try {
      return JSON.parse(`"${value}"`);
    } catch {
      value = value.slice(0, -1);
    }
  }
  return '';
}

/**
 * A card fence that never closed, read from the JSON arrived so far: its kind once there, its
 * title and question as far as they are there. It fills in as more arrives.
 */
function streamingCard(raw: string): CardContract {
  const kind = /"kind"\s*:\s*"(question|permission|sudo|secret|text)"/.exec(raw)?.[1];
  const question = kind === undefined || kind === 'question';
  const mapped = kind === undefined ? 'question' : cardKind(kind);
  return {
    version: 1,
    kind: mapped ?? 'question',
    variant: kind ?? '',
    advice: undefined,
    title:
      partialText(raw, /"title"\s*:\s*"((?:[^"\\]|\\.)*)"?/) ||
      (question ? 'The session asks a question' : 'The session needs permission'),
    body: partialText(raw, /"body"\s*:\s*"((?:[^"\\]|\\.)*)"?/),
    because: '',
    target: '',
    options: [],
    options_note: '',
    reply: question,
    free_text: question,
    settled: false,
    masked: kind === 'sudo' || kind === 'secret',
    note: '',
    answer: '',
    req_id: '',
  };
}

function toolPart(contract: ToolContract): LetibotToolPart {
  const truncated = contract.args_truncated || contract.output_truncated;
  // P8 resolves `payloadRef`, and today's `/api/letibot/tool` reads the call id, so a cut call
  // names its id while a spilled one names the head's own locator.
  const payloadRef = contract.spill ?? (truncated && contract.id ? contract.id : undefined);
  return {
    type: ContentTypes.TOOL_CALL,
    tool_call: {
      type: ToolCallTypes.TOOL_CALL,
      id: contract.id,
      name: bridgeToolName(contract.name, contract.edits),
      args: contract.args ?? {},
      output: contract.output,
      progress: 1,
      runStepStatus: outcomeStatus(contract.outcome),
      rawName: contract.name,
      outcome: contract.outcome,
      ...(contract.label ? { label: contract.label } : {}),
      ...(contract.summary ? { summary: contract.summary } : {}),
      ...(contract.target ? { target: contract.target } : {}),
      ...(contract.edits.length > 0 ? { edits: contract.edits } : {}),
      ...(truncated ? { truncated: true } : {}),
      ...(contract.output_bytes > 0 ? { bytes: contract.output_bytes } : {}),
      ...(payloadRef !== undefined ? { payloadRef } : {}),
      ...(contract.args_truncated ? { argsTruncated: true } : {}),
      ...(contract.args_truncated && contract.args_bytes > 0
        ? { argsLength: contract.args_bytes }
        : {}),
      ...(contract.output_truncated ? { outputTruncated: true } : {}),
      ...(contract.output_truncated && contract.output_bytes > 0
        ? { outputLength: contract.output_bytes }
        : {}),
      ...(contract.duration_ms != null ? { runStepDurationMs: contract.duration_ms } : {}),
      ...(contract.duration_ms != null && contract.started_ms != null
        ? { runStepClosedAt: contract.started_ms + contract.duration_ms }
        : {}),
    },
  };
}

function cardStatus(streaming: boolean, settled: boolean): LetibotCardStatus {
  if (streaming) {
    return 'streaming';
  }
  return settled ? 'answered' : 'open';
}

function cardPart(
  contract: CardContract,
  options: LetibotMapperOptions,
  streaming = false,
): LetibotCardPart {
  const status = cardStatus(streaming, contract.settled);
  return {
    type: ContentTypes.CARD,
    card: {
      kind: contract.kind,
      ...(contract.variant ? { variant: contract.variant } : {}),
      title: contract.title,
      body: contract.body,
      because: contract.because,
      target: contract.target,
      options: contract.options,
      optionsNote: contract.options_note,
      reply: contract.reply,
      freeText: contract.free_text,
      masked: contract.masked,
      decision: {
        id: contract.req_id || options.reqId || '',
        status,
        answer: contract.answer,
        ...(contract.note ? { note: contract.note } : {}),
      },
      ...(contract.advice ? { advice: contract.advice } : {}),
    },
  };
}

function noticePart(notice: NoticeContract, receivedAt?: number): LetibotNoticePart {
  const sinceMs = noticeSinceMs(notice.since_ms, receivedAt);
  return {
    type: ContentTypes.NOTICE,
    notice: {
      level: notice.level,
      text: notice.text,
      ...(notice.kind ? { kind: notice.kind } : {}),
      ...(sinceMs != null ? { sinceMs } : {}),
      ...(notice.model ? { model: notice.model } : {}),
      ...(notice.label ? { label: notice.label } : {}),
    },
  };
}

function stoppedNotice(): LetibotNoticePart {
  return {
    type: ContentTypes.NOTICE,
    notice: { level: 'info', text: STOPPED_TEXT, kind: 'stopped' },
  };
}

/**
 * A media item as a native attachment, matched to the call that made it: its id is the head's
 * media id and its `filepath` is the fork route that streams the bytes. A fence item that names no
 * call attaches to the message, which is an empty `toolCallId`.
 */
function mediaAttachment(
  item: MediaItemContract,
  callId: string,
  options: LetibotMapperOptions,
): TAttachment {
  return letibotMediaAttachment(
    {
      id: item.id,
      kind: item.kind,
      mime: item.mime,
      name: item.name,
      bytes: item.bytes,
      width: item.width,
      height: item.height,
    },
    {
      callId,
      endpoint: options.endpoint ?? '',
      model: options.model ?? '',
      messageId: options.messageId,
      userId: options.userId,
    },
  );
}

/** The fence a complete line opens; an unknown `letibot-*` tag degrades like a shape we cannot read. */
function fenceOpener(trimmed: string): FenceTag | null {
  if (!trimmed.startsWith(FENCE_PREFIX)) {
    return null;
  }
  const tag = trimmed.slice(FENCE_PREFIX.length);
  if (tag.length === 0 || /\s/.test(tag)) {
    return null;
  }
  if (tag === CARD_TAG) {
    return 'card';
  }
  if (tag === TOOL_TAG) {
    return 'tool';
  }
  if (tag === FILES_TAG) {
    return 'files';
  }
  if (tag === MEDIA_TAG) {
    return 'media';
  }
  if (tag === NOTICE_TAG) {
    return 'notice';
  }
  return 'unknown';
}

type Phase = 'prose' | 'fence' | 'post' | 'fallback' | 'legacy_card' | 'note';

/**
 * A line the harness put in the session's text rather than the model: a monitor finding, a
 * `[meanwhile]` aside, a relayed room line (`#7471 [host] from seat ...`) with its quote under it.
 * Read as a note, so it is never drawn as the answer's own prose.
 */
const HARNESS_NOTE = /^\[(monitor|meanwhile)\]\s/;
const ROOM_NOTE = /^#\d+ \[[^\]\s]+\] from \S/;

/** The note kind a prose line opens, or null for prose; a daemon line is `daemon:<tag>`. */
function harnessNoteKind(trimmed: string): string | null {
  const harness = HARNESS_NOTE.exec(trimmed);
  if (harness) {
    return harness[1];
  }
  if (ROOM_NOTE.test(trimmed)) {
    return 'room';
  }
  const tag = daemonTag(trimmed);
  return tag != null ? `${LETIBOT_DAEMON_CODE}:${tag}` : null;
}

/** A line that may still turn out to open a note once its newline arrives. */
function mayOpenNote(trimmed: string): boolean {
  return trimmed.startsWith('[') || trimmed.startsWith('#');
}

/** What may follow a fence: its readable fallback, or the marker-less one an old message carries. */
type PostContext = {
  readable: boolean;
  legacy: { exact: boolean; head: string } | null;
};

/**
 * The one transform: bytes in, events out. A text delta passes through untouched until a line
 * that may be a fence opener (or the stop marker) begins; from there lines are buffered until the
 * fence closes, and the readable fallback after it is dropped rather than drawn.
 */
function createTransform(options: LetibotMapperOptions) {
  let pending = '';
  let phase: Phase = 'prose';
  let fence: { tag: FenceTag; lines: string[] } | null = null;
  let post: PostContext | null = null;
  let postLines: string[] = [];
  let fallback: { readable: boolean; lines: string[] } | null = null;
  let note: { kind: string; lines: string[]; raw: string[] } | null = null;

  /* The note as the mode draws it: a notice part, or in `tools` mode the notice fence the client's
     reader already draws as a note, the same one a recovered turn's history row becomes. */
  const closeNote = (events: LetibotMapperEvent[]) => {
    const open = note;
    note = null;
    phase = 'prose';
    if (!open) {
      return;
    }
    const body = open.lines.join('\n').trim();
    /* The stored-reply lifter labels a room line with its room and sender; the live line is
       lifted the same way, so a live reply and its reread draw one note. */
    const lifted = proseNotes(open.raw.join('\n'));
    if (lifted != null && lifted.startsWith('```')) {
      if (options.fences === 'tools') {
        emitText(events, `${lifted}\n`);
        return;
      }
      for (const piece of lifted.split('\n\n')) {
        const json = LIFTED_NOTICE.exec(piece.trim())?.[1];
        const notice = json != null ? noticeContract(parseJson(json)) : null;
        if (notice) {
          events.push({ type: 'part', part: noticePart(notice) });
        } else if (piece.trim() !== '') {
          emitText(events, `${piece}\n`);
        }
      }
      return;
    }
    if (options.fences === 'tools') {
      const contract = {
        version: 1,
        level: 'info',
        code: open.kind,
        text: body,
        model: '',
        since_ms: 0,
      };
      emitText(events, '```' + NOTICE_TAG_FENCE + '\n' + JSON.stringify(contract) + '\n```\n');
      return;
    }
    const daemon = open.kind.startsWith(`${LETIBOT_DAEMON_CODE}:`)
      ? open.kind.slice(LETIBOT_DAEMON_CODE.length + 1)
      : null;
    events.push({
      type: 'part',
      part: noticePart({
        version: 1,
        level: 'info',
        kind: daemon != null ? LETIBOT_DAEMON_CODE : open.kind,
        text: daemon != null ? body.replace(`[${daemon}]`, '').trim() : body,
        since_ms: 0,
        model: '',
        ...(daemon != null ? { label: daemon } : {}),
      }),
    });
  };

  const noteLine = (line: string, events: LetibotMapperEvent[]) => {
    const trimmed = line.trim();
    // A quote under a relayed line is its body; anything else ends the note.
    if (trimmed.startsWith('>')) {
      note?.lines.push(trimmed.replace(/^>\s?/, ''));
      note?.raw.push(trimmed);
      return;
    }
    closeNote(events);
    if (trimmed !== '') {
      proseLine(line, events);
    } else {
      emitText(events, `${line}\n`);
    }
  };

  const emitText = (events: LetibotMapperEvent[], value: string) => {
    if (value.length > 0) {
      events.push({ type: 'text', text: value });
    }
  };

  const enterPost = (context: PostContext) => {
    post = context;
    postLines = [];
    phase = 'post';
  };

  const closeFence = (events: LetibotMapperEvent[]) => {
    const open = fence;
    fence = null;
    if (!open) {
      phase = 'prose';
      return;
    }
    const parsed = parseJson(open.lines.join('\n'));
    if (open.tag === 'tool') {
      const tool = toolContract(parsed);
      if (tool) {
        events.push({ type: 'part', part: toolPart(tool) });
        enterPost({ readable: true, legacy: { exact: false, head: `> ${tool.name}` } });
      } else {
        enterPost({ readable: false, legacy: null });
      }
      return;
    }
    if (open.tag === 'card') {
      const card = cardContract(parsed);
      if (card) {
        events.push({ type: 'part', part: cardPart(card, options) });
        enterPost({ readable: true, legacy: { exact: true, head: `**${card.title}**` } });
      } else {
        enterPost({ readable: false, legacy: null });
      }
      return;
    }
    if (open.tag === 'files') {
      const files = filesContract(parsed);
      if (files) {
        events.push({
          type: 'part',
          part: { type: ContentTypes.CHANGED_FILES, changed_files: files.files },
        });
        enterPost({ readable: true, legacy: null });
      } else {
        enterPost({ readable: false, legacy: null });
      }
      return;
    }
    if (open.tag === 'media') {
      const media = mediaContract(parsed);
      if (media) {
        events.push({
          type: 'part',
          part: {
            type: ContentTypes.MEDIA,
            tool_media: media.items.map((item) => mediaAttachment(item, media.call_id, options)),
          },
        });
        enterPost({ readable: true, legacy: null });
      } else {
        enterPost({ readable: false, legacy: null });
      }
      return;
    }
    if (open.tag === 'notice') {
      const notice = noticeContract(parsed);
      if (notice) {
        events.push({ type: 'part', part: noticePart(notice, options.receivedAt) });
      }
      // A notice carries no readable fallback of its own, so the stream is prose again at once.
      enterPost({ readable: notice !== null, legacy: null });
      return;
    }
    enterPost({ readable: false, legacy: null });
  };

  const proseLine = (line: string, events: LetibotMapperEvent[]) => {
    const trimmed = line.trim();
    const toolsOnly = options.fences === 'tools';
    if (trimmed === STOPPED_MARKER && !toolsOnly) {
      events.push({ type: 'part', part: stoppedNotice() });
      return;
    }
    const noteKind = harnessNoteKind(trimmed);
    if (noteKind !== null) {
      note = { kind: noteKind, lines: [trimmed], raw: [trimmed] };
      phase = 'note';
      return;
    }
    const tag = fenceOpener(trimmed);
    // A fence this mode leaves alone stays exactly as it arrived, for the reader that draws it.
    if (tag !== null && !(toolsOnly && tag !== 'tool')) {
      fence = { tag, lines: [] };
      phase = 'fence';
      return;
    }
    emitText(events, `${line}\n`);
  };

  const postLine = (line: string, events: LetibotMapperEvent[]) => {
    if (line.trim() === '') {
      postLines.push(line);
      return;
    }
    const context = post;
    const held = postLines;
    const trimmed = line.trim();
    post = null;
    postLines = [];
    if (context && trimmed === FALLBACK_START) {
      fallback = { readable: context.readable, lines: [] };
      phase = 'fallback';
      return;
    }
    if (
      context?.legacy &&
      context.readable &&
      context.legacy.exact &&
      trimmed === context.legacy.head
    ) {
      phase = 'legacy_card';
      return;
    }
    if (
      context?.legacy &&
      context.readable &&
      !context.legacy.exact &&
      trimmed.startsWith(context.legacy.head)
    ) {
      phase = 'prose';
      return;
    }
    // Nothing that belongs to the fence follows: the blanks are prose again, and so is this line.
    phase = 'prose';
    for (const blank of held) {
      emitText(events, `${blank}\n`);
    }
    proseLine(line, events);
  };

  const fallbackLine = (line: string, events: LetibotMapperEvent[]) => {
    if (line.trim() !== FALLBACK_END) {
      fallback?.lines.push(line);
      return;
    }
    const current = fallback;
    fallback = null;
    phase = 'prose';
    // A known contract drops its fallback; an unreadable one is what a person reads instead of JSON.
    if (current && !current.readable) {
      emitText(events, current.lines.join('\n').trim());
    }
  };

  const lineReady = (line: string, events: LetibotMapperEvent[]) => {
    if (phase === 'prose') {
      proseLine(line, events);
      return;
    }
    if (phase === 'note') {
      noteLine(line, events);
      return;
    }
    if (phase === 'fence') {
      if (line.trim() === FENCE_CLOSE) {
        closeFence(events);
      } else {
        fence?.lines.push(line);
      }
      return;
    }
    if (phase === 'post') {
      postLine(line, events);
      return;
    }
    if (phase === 'fallback') {
      fallbackLine(line, events);
      return;
    }
    if (line.trim().startsWith(LEGACY_CARD_REPLY)) {
      phase = 'prose';
    }
  };

  const holdPartial = (events: LetibotMapperEvent[]) => {
    if (phase !== 'prose' || pending.length === 0) {
      return;
    }
    // A trailing CR may be the first half of a CRLF the next delta completes.
    if (pending.endsWith('\r')) {
      return;
    }
    const trimmed = pending.trim();
    if (trimmed.length === 0) {
      return;
    }
    if (FENCE_PREFIX.startsWith(trimmed) || trimmed.startsWith(FENCE_PREFIX)) {
      return;
    }
    if (STOPPED_MARKER.startsWith(trimmed)) {
      return;
    }
    if (mayOpenNote(trimmed)) {
      return;
    }
    emitText(events, pending);
    pending = '';
  };

  const push = (delta: string, events: LetibotMapperEvent[]) => {
    if (options.backend !== 'letibot') {
      emitText(events, delta);
      return;
    }
    pending += delta;
    let index = pending.indexOf('\n');
    while (index >= 0) {
      let line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      if (line.endsWith('\r')) {
        line = line.slice(0, -1);
      }
      lineReady(line, events);
      index = pending.indexOf('\n');
    }
    holdPartial(events);
  };

  const finish = (events: LetibotMapperEvent[]) => {
    if (options.backend !== 'letibot') {
      return;
    }
    const rest = pending.endsWith('\r') ? pending.slice(0, -1) : pending;
    pending = '';
    if (phase === 'note') {
      if (rest.trim() !== '') {
        noteLine(rest, events);
      }
      if (phase === 'note') {
        closeNote(events);
        return;
      }
      // The last line ended the note and was prose: it is already emitted.
      return;
    }
    if (phase === 'prose') {
      const noteKind = harnessNoteKind(rest.trim());
      if (noteKind !== null) {
        note = { kind: noteKind, lines: [rest.trim()], raw: [rest.trim()] };
        closeNote(events);
        return;
      }
      if (rest.length === 0) {
        return;
      }
      if (rest.trim() === STOPPED_MARKER && options.fences !== 'tools') {
        events.push({ type: 'part', part: stoppedNotice() });
        return;
      }
      emitText(events, rest);
      return;
    }
    if (phase === 'fence') {
      // A reply that ends on the closing marker itself (no trailing newline) still closed its fence.
      if (fence && rest.trim() === FENCE_CLOSE) {
        closeFence(events);
        return;
      }
      const open = fence;
      fence = null;
      if (open?.tag === 'card') {
        // The half-card rule: the card so far is drawn as streaming, the dock does not hold it.
        const raw = rest.length > 0 ? [...open.lines, rest].join('\n') : open.lines.join('\n');
        events.push({ type: 'part', part: cardPart(streamingCard(raw), options, true) });
      }
      // Any other fence cut mid-JSON is hidden: the prose before it was already emitted.
      return;
    }
    if (phase === 'post') {
      // The last line after a fence carries no newline: read it as a line, so prose it holds
      // is emitted and a fence marker it is (a fallback start, a legacy card head) is honoured.
      if (rest.trim().length > 0) {
        postLine(rest, events);
        return;
      }
      for (const blank of postLines) {
        emitText(events, `${blank}\n`);
      }
      postLines = [];
      post = null;
      return;
    }
    if (phase === 'fallback') {
      const current = fallback;
      fallback = null;
      if (current && !current.readable) {
        emitText(events, current.lines.join('\n').trim());
      }
    }
  };

  return { push, finish };
}

/**
 * Media parts side by side read as one group, as a native tool's attachments do: each run of
 * them becomes one part. Anything between two media parts keeps them apart.
 */
export function joinLetibotMedia<T extends { type?: string }>(parts: T[]): T[] {
  const joined: T[] = [];
  for (const part of parts) {
    const last = joined[joined.length - 1] as unknown as LetibotMediaPart | undefined;
    if (part?.type === ContentTypes.MEDIA && last?.type === ContentTypes.MEDIA) {
      const media = (part as unknown as LetibotMediaPart).tool_media;
      joined[joined.length - 1] = {
        ...last,
        tool_media: [...last.tool_media, ...media],
      } as unknown as T;
      continue;
    }
    joined.push(part);
  }
  return joined;
}

/**
 * Fold a stream's events into the message's shape, the way a stored message is mapped: every
 * prose run becomes one trimmed TEXT part, and the structured parts keep their order.
 */
export function foldLetibotEvents(events: LetibotMapperEvent[]): LetibotMapperResult {
  const parts: LetibotPart[] = [];
  let prose = '';
  const flush = () => {
    const trimmed = prose.trim();
    if (trimmed.length > 0) {
      parts.push({ type: ContentTypes.TEXT, text: trimmed });
    }
    prose = '';
  };
  for (const event of events) {
    if (event.type === 'text') {
      prose += event.text;
    } else {
      flush();
      parts.push(event.part);
    }
  }
  flush();
  const joined = joinLetibotMedia(parts);
  const changedFiles: LetibotChangedFile[] = [];
  const attachments: TAttachment[] = [];
  for (const part of joined) {
    if (part.type === ContentTypes.CHANGED_FILES) {
      changedFiles.push(...part.changed_files);
    } else if (part.type === ContentTypes.MEDIA) {
      attachments.push(...part.tool_media);
    }
  }
  return { parts: joined, changedFiles, attachments };
}

/** A live stream of `delta.content` mapped to part events, one delta at a time. */
export function createLetibotStreamMapper(options: LetibotMapperOptions): LetibotStreamMapper {
  const transform = createTransform(options);
  return {
    push(delta: string): LetibotMapperEvent[] {
      const events: LetibotMapperEvent[] = [];
      transform.push(delta, events);
      return events;
    },
    finish(): LetibotMapperEvent[] {
      const events: LetibotMapperEvent[] = [];
      transform.finish(events);
      return events;
    },
  };
}

/** A stored message's text mapped to its parts. A native chat's prose passes through untouched. */
export function mapLetibotContent(
  content: string,
  options: LetibotMapperOptions,
): LetibotMapperResult {
  if (options.backend !== 'letibot') {
    const parts: LetibotPart[] =
      content.length > 0 ? [{ type: ContentTypes.TEXT, text: content }] : [];
    return { parts, changedFiles: [], attachments: [] };
  }
  const events: LetibotMapperEvent[] = [];
  const transform = createTransform(options);
  transform.push(content, events);
  transform.finish(events);
  return foldLetibotEvents(events);
}
