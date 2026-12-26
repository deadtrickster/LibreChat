import type { SubagentIdentity, ContentTypes } from './runs';
import type { Agents } from './agents';
import type { TFile } from './files';
import type { TAttachment } from '../schemas';

/**
 * Details of the Code Interpreter tool call the run step was involved in.
 * Includes the tool call ID, the code interpreter definition, and the type of tool call.
 */
export type CodeToolCall = {
  id: string; // The ID of the tool call.
  code_interpreter: {
    input: string; // The input to the Code Interpreter tool call.
    outputs: Array<Record<string, unknown>>; // The outputs from the Code Interpreter tool call.
  };
  type: 'code_interpreter'; // The type of tool call, always 'code_interpreter'.
};

/**
 * Details of a Function tool call the run step was involved in.
 * Includes the tool call ID, the function definition, and the type of tool call.
 */
export type FunctionToolCall = {
  id: string; // The ID of the tool call object.
  function: {
    arguments: string; // The arguments passed to the function.
    name: string; // The name of the function.
    output: string | null; // The output of the function, null if not submitted.
  };
  type: 'function'; // The type of tool call, always 'function'.
};

/**
 * Details of a Retrieval tool call the run step was involved in.
 * Includes the tool call ID and the type of tool call.
 */
export type RetrievalToolCall = {
  id: string; // The ID of the tool call object.
  retrieval: unknown; // An empty object for now.
  type: 'retrieval'; // The type of tool call, always 'retrieval'.
};

/**
 * Details of a Retrieval tool call the run step was involved in.
 * Includes the tool call ID and the type of tool call.
 */
export type FileSearchToolCall = {
  id: string; // The ID of the tool call object.
  file_search: unknown; // An empty object for now.
  type: 'file_search'; // The type of tool call, always 'retrieval'.
};

/**
 * Details of the tool calls involved in a run step.
 * Can be associated with one of three types of tools: `code_interpreter`, `retrieval`, or `function`.
 */
export type ToolCallsStepDetails = {
  tool_calls: Array<CodeToolCall | RetrievalToolCall | FileSearchToolCall | FunctionToolCall>; // An array of tool calls the run step was involved in.
  type: 'tool_calls'; // Always 'tool_calls'.
};

export type ImageFile = TFile & {
  /**
   * The [File](https://platform.openai.com/docs/api-reference/files) ID of the image
   * in the message content.
   */
  file_id: string;
  filename: string;
  filepath: string;
  height: number;
  width: number;
  /**
   * Prompt used to generate the image if applicable.
   */
  prompt?: string;
  /**
   * Additional metadata used to generate or about the image/tool_call.
   */
  metadata?: Record<string, unknown>;
};

// FileCitation.ts
export type FileCitation = {
  end_index: number;
  file_citation: FileCitationDetails;
  start_index: number;
  text: string;
  type: 'file_citation';
};

export type FileCitationDetails = {
  file_id: string;
  quote: string;
};

export type FilePath = {
  end_index: number;
  file_path: FilePathDetails;
  start_index: number;
  text: string;
  type: 'file_path';
};

export type FilePathDetails = {
  file_id: string;
};

export type Text = {
  annotations?: Array<FileCitation | FilePath>;
  value: string;
};

export enum AnnotationTypes {
  FILE_CITATION = 'file_citation',
  FILE_PATH = 'file_path',
}

export enum StepStatus {
  IN_PROGRESS = 'in_progress',
  CANCELLED = 'cancelled',
  FAILED = 'failed',
  COMPLETED = 'completed',
  EXPIRED = 'expired',
}

export enum MessageContentTypes {
  TEXT = 'text',
  IMAGE_FILE = 'image_file',
}

/** One line of a structured per-file diff, as a callee reports it: `old`/`new` are its line
 *  numbers on their own side and null where that side has none (an add has no old line). */
export type ToolDiffLine = {
  op: 'context' | 'add' | 'del';
  old: number | null;
  new: number | null;
  text: string;
};

export type ToolDiffHunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: ToolDiffLine[];
};

/** The structured per-file diff of one call; `note` says why an unapplied change stayed a proposal. */
export type ToolEditDiff = {
  path: string;
  created: boolean;
  added: number;
  removed: number;
  truncated: boolean;
  hunks: ToolDiffHunk[];
  note: string;
};

export type PartMetadata = {
  /** Host-resolved execution identity for a saved subagent invocation. */
  subagentIdentity?: SubagentIdentity;
  /** The callee's own wording for the call, when it names one (e.g. a remote session's fence);
   *  the row's label chain prefers it over the name-derived label. */
  label?: string;
  /** The callee's own one-line result summary. */
  summary?: string;
  /** The object the call worked on (a path, a host), when the callee names one. */
  target?: string;
  /** The callee's own outcome word (`ok`, `failed`, `denied`, `timeout`, …). */
  outcome?: string;
  /** The tool name as the callee sent it, before any display-routing bridge renamed it. */
  rawName?: string;
  /** The structured per-file diff a call made, for a row's own diff renderer. */
  edits?: ToolEditDiff[];
  /** The call's args or output were bounded for display; the whole value loads on demand. */
  truncated?: boolean;
  /** Size in bytes of the call's full output, when the callee reports it. */
  bytes?: number;
  /** What resolves the whole call: a spill locator or a call id the host reads back. */
  payloadRef?: string;
  progress?: number;
  /** The Responses run handed this call to its client, rather than a server executor. */
  clientToolCall?: true;
  asset_pointer?: string;
  status?: string;
  action?: boolean;
  auth?: string;
  expires_at?: number;
  /** Index indicating parallel sibling content (same stepIndex in multi-agent runs) */
  siblingIndex?: number;
  /** Agent ID for parallel agent rendering - identifies which agent produced this content */
  agentId?: string;
  /** Group ID for parallel content - parts with same groupId are displayed in columns */
  groupId?: number;
  /**
   * Terminal lifecycle status of the run step that produced this part, from
   * `on_run_step_closed`. Distinct from `status`, which is already claimed by
   * activity-label and question-form parts. Absent on parts predating the
   * event or from endpoints that do not emit it, in which case renderers fall
   * back to inferring "stopped" from `progress` and `isSubmitting`.
   */
  runStepStatus?: Agents.RunStepClosedStatus;
  /**
   * Wall-clock milliseconds the run step took, derived from the same
   * `on_run_step_closed` event as {@link runStepStatus} via
   * `getRunStepDurationMs`. Only written when the event carried both
   * timestamps and they agree in order — so its absence means "not
   * derivable", never "instant". The raw value is persisted unfiltered;
   * whether it is worth showing (`isReportableRunStepDuration`) is decided
   * at render time.
   */
  runStepDurationMs?: number;
  /** Host-reported close time in epoch milliseconds, when valid. Absent on older content. */
  runStepClosedAt?: number;
  /** First observed argument fragment, while this tool call is still being prepared. */
  toolPreparationStartedAt?: number;
  /** SDK handoff to direct invocation or host dispatch, not the MCP round trip. */
  toolDispatchedAt?: number;
  /** Time from the first observed argument fragment to SDK handoff, if both are known. */
  toolPreparationDurationMs?: number;
  /** Time from SDK handoff to this call's result, not database execution time. */
  toolExecutionDurationMs?: number;
  /**
   * Stamped by the background harvester when a detached task's final output
   * replaces the dispatch handle in `tool_call.output`. The handle JSON and
   * the live status-marker attachment are both transient, so after the patch
   * (or a reload) this is the only signal that the call ran in the
   * background — renderers use it to keep treating {@link runStepDurationMs}
   * as dispatch time rather than the task's runtime.
   */
  backgrounded?: boolean;
  /**
   * Stamped by the server when the run step completes, and only when the call
   * resolved to the attached-workspace `bash_tool` instance. The sandbox tool
   * shares that name, so this is the only trustworthy sign that the output
   * ends in an exit-status trailer; it is never derived from output text.
   */
  executor?: 'attached_workspace';
  /**
   * Content index this part occupied while its run streamed. The aggregator
   * writes parts at provider-source indexes, so the streamed array is sparse;
   * persistence compacts it and every part after a hole shifts down. The
   * client's final handler stamps the streamed position onto the compacted
   * parts it adopts, so index-derived render identity survives the swap
   * instead of remounting the settled message. Client-only and absent
   * everywhere else — persisted content never carries it.
   */
  streamedIndex?: number;
};

/** Metadata for parallel content rendering - subset of PartMetadata */
export type ContentMetadata = Pick<PartMetadata, 'agentId' | 'groupId' | 'streamedIndex'>;

export type ContentPart = (
  | CodeToolCall
  | RetrievalToolCall
  | FileSearchToolCall
  | FunctionToolCall
  | Agents.AgentToolCall
  | ImageFile
  | Text
) &
  PartMetadata;

export type TextData = (Text & PartMetadata) | undefined;

export type SummaryContentPart = {
  type: ContentTypes.SUMMARY;
  content?: Array<{ type: ContentTypes.TEXT; text: string }>;
  tokenCount?: number;
  summarizing?: boolean;
  /** A summarize round that ended in error. Partial deltas already streamed
   *  into this slot are kept, so the renderer needs this to avoid presenting
   *  truncated text under the "Conversation summarized" label. */
  failed?: boolean;
  /** Set when the user compacted the context manually rather than the
   *  automatic detour firing on context pressure. */
  initiatedBy?: 'user';
  /** This compaction is part of an ordinary assistant reply. */
  inline?: true;
  summaryVersion?: number;
  model?: string;
  provider?: string;
  createdAt?: string;
  boundary?: {
    messageId: string;
    contentIndex: number;
  };
};

/**
 * A user steering message injected mid-run at a tool-batch boundary.
 * Persisted inline in the response message's content array (keyed by the
 * type name like `text`/`think` so token counting reads it for free);
 * replayed as a user message on subsequent turns by `formatAgentMessages`.
 */
export type SteerContentPart = {
  type: ContentTypes.STEER;
  steer: string;
  steerId?: string;
  /** Stable optimistic-client id used to settle a POST whose response was lost. */
  clientSteerId?: string;
  createdAt?: number;
  /** Attachments steered with the message; re-encoded per turn on replay
   *  like any other user-message media (refs only, never encoded data). */
  files?: Partial<TFile>[];
  /** Quoted excerpts steered with the message, persisted separately from the
   *  typed text (mirroring `TMessage.quotes`) so the UI renders them as
   *  reference blocks; merged into the model-bound user turn on every replay. */
  quotes?: string[];
};

/** What a card asks for: a clarification, permission for a tool, or a value kept nowhere. */
export type CardKind = 'question' | 'permission' | 'value';

/** One selectable answer on a card: numbered, labelled, and either enabled or spent. */
export type CardChoice = {
  /** The 1-based number the card shows and accepts as a digit key. */
  number: number;
  label: string;
  /** The opaque value sent back for this choice (native option value; remote option id when the
   *  head named one). Null when the choice is answered by its number alone. */
  optionId: string | null;
  /** Remote option kind (e.g. `allow_always`), `decision` for a native approval's decision, or
   *  `choice`. */
  kind: string;
  disabled: boolean;
  /** On an `allow_always` choice: the rule it writes. The card lets the person edit it first. */
  rule?: string;
};

/** One paused tool call of a native approval: what it runs and what may be decided on it. */
export type CardCall = {
  /** The tool call id the resume route names this call's decision by. */
  id: string;
  title: string;
  body: string;
  target: string;
  /** The call's arguments as pretty JSON: what the argument editor starts from. */
  args: string;
  options: CardChoice[];
  /** The call takes a typed response instead of running (`respond`). */
  reply: boolean;
  /** The call needs a value only the person has; it is typed in a field, never kept. */
  value?: { masked: boolean };
};

/** How a card stands: still arriving, waiting for an answer, or settled history. */
export type CardDecisionStatus = 'streaming' | 'open' | 'answered';

export type CardDecision = {
  /** The id an answer names the card by: a remote `req_id` or a native `actionId`; '' unknown. */
  id: string;
  status: CardDecisionStatus;
  /** What settled it: the chosen label or the free reply. Never a value card's value. */
  answer: string;
  /** How/where it settled, when the source said (e.g. answered in a terminal head). */
  note?: string;
};

/** One question of a native ask batch: the answer key, its prompt, and its own options. */
export type CardQuestion = {
  /** The answer key the resume route names this question by. */
  id: string;
  header: string;
  body: string;
  because: string;
  options: CardChoice[];
  multiSelect: boolean;
  /** The free-form answer's own placeholder, when the model gave one (e.g. `Other`). */
  otherLabel?: string;
};

/** The guard's verdict on a permission card: what it would do, who said it, and why. */
export type CardAdvice = {
  /** False for a rule's verdict: no model was asked. */
  consulted: boolean;
  /** `admit`, `refuse`, `ask` or `unavailable`. */
  would: string;
  by: string;
  basis: string;
  /** The operator's own words it relied on; empty is said out loud. */
  cites: string[];
  unsure: string | null;
  latencyMs: number;
};

/**
 * One actionable card, whatever raised it. A remote card fence and a native `ask_user_question`
 * or tool approval all normalize into this, so one component draws the transcript's line and the
 * pinned dock's body, one keyboard drives it, and one function sends its answer.
 */
export type CardPayload = {
  kind: CardKind;
  title: string;
  body: string;
  /** Why the card asks (a reason line), when the source has one. */
  because: string;
  /** What the card is about (a target path or tool), shown apart from the body. */
  target: string;
  options: CardChoice[];
  optionsNote: string;
  /** The free-form answer's own placeholder, when the source gave a catch-all option for it. */
  otherLabel?: string;
  /** The card offers a free-text reply field. */
  reply: boolean;
  /** The reply is the card's own answer rather than an addition (remote free_text). */
  freeText: boolean;
  /** A value card hides what is typed unless the source said not to. */
  masked: boolean;
  /** The source's own flavour word (e.g. `sudo`, `secret`, `text`, `tool_approval`); display only. */
  variant?: string;
  decision: CardDecision;
  /**
   * A native ask batch carries every question; a card with one question (or a remote card)
   * leaves it out and the top-level fields are the question.
   */
  questions?: CardQuestion[];
  /**
   * A native approval carries every paused call; one call fills the card's own fields too, and a
   * batch of several is decided call by call.
   */
  calls?: CardCall[];
  /** The guard's verdict, on a remote permission card that carries one. */
  advice?: CardAdvice;
};

export type CardContentPart = {
  type: ContentTypes.CARD;
  card: CardPayload;
} & ContentMetadata;

/** How a notice states itself. `error` is the top level and the darkest skin. */
export type NoticeLevel = 'info' | 'warn' | 'error';

/**
 * One notice: something a run says about itself instead of replying. Both chat kinds carry it - a
 * remote session's provider notice and a native run that warns without failing - and one component
 * draws it, inline in the turn and pinned above the composer while it is the current one.
 */
export type NoticePayload = {
  level: NoticeLevel;
  /** The sentence, in the reader's language where the writer has one. */
  text: string;
  /** What it is about: `stall`, `limit_park`, `turn_failed`, `stopped`, ... */
  kind?: string;
  /** When it first stood, epoch ms. The pinned placement says how long that is. */
  sinceMs?: number;
  /** The model or session it is about, when it names one. */
  model?: string;
  /** Who or where a harness note came from (`#host · alex@box`), drawn beside its chip. */
  label?: string;
};

/** One row of a remote turn's changed-file list: a path and its counts, no diff. */
export type ChangedFile = {
  path: string;
  added: number;
  removed: number;
  created: boolean;
};

export type TMessageContentParts =
  | CardContentPart
  | ({ type: ContentTypes.CHANGED_FILES; changed_files: ChangedFile[] } & ContentMetadata)
  | ({ type: ContentTypes.MEDIA; tool_media: TAttachment[] } & ContentMetadata)
  | ({
      type: ContentTypes.ERROR;
      text?: string | TextData;
      error?: string;
      /** Set when this failure is what a manual compaction produced instead of a
       *  summary. The turn has no other record of having been one, so the rerun
       *  controls read it the same way they read a summary's marker. */
      initiatedBy?: 'user';
    } & ContentMetadata)
  | ({ type: ContentTypes.NOTICE; notice: NoticePayload } & ContentMetadata)
  | ({
      type: ContentTypes.THINK;
      think?: string | TextData;
      /** Generated orientation for this user-visible reasoning step. */
      reasoning_label?: string;
      /** Stable SDK run-step identity used to correlate live revisions. */
      reasoning_label_step_id?: string;
      /** Durable provider-call count used to enforce the per-run cost cap across resumes. */
      reasoning_label_attempts?: number;
      /** Visible reasoning length included in this step's latest provider call. */
      reasoning_label_submitted_chars?: number;
      /** Monotonic provider-call revision; gaps are allowed after unsuccessful attempts. */
      reasoning_label_revision?: number;
      /** Whether the reasoning step can still produce a newer label. */
      reasoning_label_status?: 'streaming' | 'complete';
      /** The reasoning happened but its text is not available to this view
       *  (e.g. detached subagent projections retain only a marker). */
      reasoning_unavailable?: boolean;
    } & ContentMetadata)
  | (SteerContentPart & ContentMetadata)
  | ({
      type: ContentTypes.TEXT;
      text?: string | TextData;
      tool_call_ids?: string[];
      /** Open Responses semantic channel for assistant text. */
      phase?: 'commentary' | 'final_answer';
    } & ContentMetadata)
  | ({
      type: ContentTypes.TOOL_CALL;
      tool_call: (
        | CodeToolCall
        | RetrievalToolCall
        | FileSearchToolCall
        | FunctionToolCall
        | Agents.AgentToolCall
      ) &
        PartMetadata;
    } & ContentMetadata)
  | ({ type: ContentTypes.IMAGE_FILE; image_file: ImageFile & PartMetadata } & ContentMetadata)
  | (SummaryContentPart & ContentMetadata)
  | ({
      /** One-line LLM-generated note describing a completed tool batch. UI-only:
       *  never sent to the model (stripped before payload formatting). */
      type: ContentTypes.ACTIVITY_LABEL;
      activity_label?: string;
      /** Missing means the legacy/per-batch activity label. */
      activity_label_type?: 'phase';
      tool_call_ids?: string[];
      /** Parent phase bounds and telemetry. */
      activity_start_index?: number;
      /** Exclusive end of the grouped content; may precede the marker itself. */
      activity_end_index?: number;
      activity_count?: number;
      agent_ids?: string[];
      /** ok = all tools succeeded, failed = all failed, partial = mixed. */
      status?: 'ok' | 'partial' | 'failed';
      pending?: boolean;
    } & ContentMetadata)
  | (Agents.AgentUpdate & ContentMetadata)
  | (Agents.MessageContentImageUrl & ContentMetadata)
  | (Agents.MessageContentVideoUrl & ContentMetadata)
  | (Agents.MessageContentInputAudio & ContentMetadata);

/** The content part type of an `ask_user_question` pause, which `ContentTypes` does not list. */
export const ASK_USER_QUESTION = 'ask_user_question' as const;

/** The pending question an `ask_user_question` pause shows inline with the message content. */
export type AskUserQuestionData = {
  actionId: string;
  question: Agents.AskUserQuestionRequest;
  questions?: Agents.AskUserQuestionBatchItem[];
  /** The ask tool call that raised the pause, when the server reported it. */
  tool_call_id?: string;
};

/**
 * Client-written content part for an `ask_user_question` pause. It rides in the content array
 * under a type outside `ContentTypes`, so it occupies a slot like any other part.
 */
export type AskUserQuestionContentPart = ContentMetadata & {
  type: typeof ASK_USER_QUESTION;
  [ASK_USER_QUESTION]: AskUserQuestionData;
};

/** Content carried by a message, including client-written pause parts. */
export type StoredContentPart = TMessageContentParts | AskUserQuestionContentPart;

export type StreamContentData = TMessageContentParts & {
  /** The index of the current content part */
  index: number;
  /** The current text content was already served but edited to replace elements therein */
  edited?: boolean;
};
