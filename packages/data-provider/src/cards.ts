/**
 * One normalization of a card: every source becomes the same `CardPayload`.
 *
 * A remote fence, a remote open card from head-api, a native `ask_user_question` pause and a native
 * tool-approval pause all read as one shape here, so one component draws the transcript's line and
 * the pinned dock's body and one answer function sends the decision back. Pure functions only:
 * the dock, the sidebar summary and the tests all call them.
 */
import { ContentTypes } from './types/runs';
import type {
  CardAdvice,
  CardCall,
  CardChoice,
  CardContentPart,
  CardPayload,
  CardQuestion,
} from './types/content';
import type { LetibotAdvice, LetibotCardContract, LetibotHeadCard } from './letibot';
import type { Agents } from './types/agents';

/**
 * Whether a part is the shared card part. The persona `card` part has the same `type` and its own
 * payload, with no decision; only the shared payload names a kind and a decision status.
 */
export function isCardContentPart(part: unknown): part is CardContentPart {
  const candidate = part as { type?: unknown; card?: Partial<CardPayload> } | null | undefined;
  const card = candidate?.card;
  return (
    candidate?.type === ContentTypes.CARD &&
    card != null &&
    typeof card.kind === 'string' &&
    typeof card.decision?.status === 'string'
  );
}

/** The head's value-asking kinds: their answer is a value the card only forwards. */
export const LETIBOT_VALUE_KINDS: readonly LetibotHeadCard['kind'][] = ['sudo', 'secret', 'text'];

export const isLetibotValueCard = (card: LetibotHeadCard): boolean =>
  LETIBOT_VALUE_KINDS.includes(card.kind);

/** A sudo or secret answer hides what is typed, unless head-api says the value is not sensitive. */
export const isLetibotMaskedCard = (card: LetibotHeadCard): boolean =>
  (card.kind === 'sudo' || card.kind === 'secret') && card.masked !== false;

/** `question` and `permission` are their own kinds; `sudo`, `secret` and `text` ask for a value. */
export function cardKindOfLetibot(kind: LetibotHeadCard['kind']): CardPayload['kind'] {
  if (kind === 'question' || kind === 'permission') {
    return kind;
  }
  return 'value';
}

/** A board seat as a person reads it: a handle as it is, a raw id as its box, never the id. */
export function boardSeatLabel(card: Pick<LetibotHeadCard, 'seat' | 'seat_id'>): string {
  const raw = (card.seat ?? card.seat_id ?? '').trim();
  if (/^[^/@\s]+@[^/@\s]+$/.test(raw)) {
    return raw;
  }
  const id = /^([^/]+)\/(?:cc-|s-)/.exec(raw);
  return id ? `a seat on ${id[1]}` : 'a seat';
}

/** The quiet line a board question carries above its title: the board row it belongs to. */
export function boardRowMarker(card: LetibotHeadCard): string {
  if (card.owner !== 'board') {
    return '';
  }
  const row = (card.board_row ?? '').trim();
  return row ? `On the board · ${row}` : '';
}

/** The title a card shows: a board question names the seat, never head-api's own title text. */
export function letibotHeadCardTitle(card: LetibotHeadCard): string {
  return card.owner === 'board' ? `Board question from ${boardSeatLabel(card)}` : card.title;
}

const contractOptions = (options: LetibotCardContract['options']): CardChoice[] =>
  options.map((option, index) => ({
    number: Number.isFinite(option.number) && option.number > 0 ? option.number : index + 1,
    label: option.label,
    optionId: option.option_id ?? null,
    kind: option.kind ?? 'choice',
    disabled: option.disabled === true,
  }));

/** The guard's verdict as the shared card carries it, or nothing when there is none. */
export function cardAdviceOf(advice: LetibotAdvice | null | undefined): { advice?: CardAdvice } {
  if (advice == null) {
    return {};
  }
  return {
    advice: {
      consulted: advice.consulted,
      would: advice.would,
      by: advice.by,
      basis: advice.basis,
      cites: advice.cites,
      unsure: advice.unsure,
      latencyMs: advice.latency_ms,
    },
  };
}

/** A card fence's contract as the shared card. `reqId` is the message's `letibotReqId`, if any. */
export function cardFromLetibotContract(
  contract: LetibotCardContract,
  options: { reqId?: string } = {},
): CardPayload {
  const reqId = (options.reqId ?? '').trim();
  return {
    kind: contract.kind,
    variant: contract.kind,
    title: contract.title,
    body: contract.body,
    because: contract.because,
    target: contract.target,
    options: contractOptions(contract.options),
    optionsNote: contract.options_note,
    reply: contract.reply,
    freeText: contract.free_text,
    masked: false,
    decision: {
      id: reqId,
      status: contract.settled ? 'answered' : 'open',
      answer: contract.answer,
      ...(contract.note ? { note: contract.note } : {}),
    },
    ...cardAdviceOf(contract.advice),
  };
}

/** One card head-api holds open for a session, as the dock shows it. */
export function cardFromLetibotHeadCard(card: LetibotHeadCard): CardPayload {
  return {
    kind: cardKindOfLetibot(card.kind),
    variant: card.owner === 'board' ? 'board' : card.kind,
    title: letibotHeadCardTitle(card),
    body: card.body,
    because: '',
    target: '',
    options: card.choices
      .filter((choice) => !(card.allow_always_hidden === true && choice.kind === 'allow_always'))
      .map((choice, index) => ({
        number: Number.isFinite(choice.index) && choice.index > 0 ? choice.index : index + 1,
        label: choice.label,
        optionId: choice.rule ?? null,
        kind: choice.kind ?? 'choice',
        disabled: false,
        ...(choice.kind === 'allow_always' ? { rule: (choice.rule ?? '').trim() } : {}),
      })),
    optionsNote: '',
    reply: card.free_reply !== false,
    freeText: card.free_reply !== false,
    masked: isLetibotMaskedCard(card),
    decision: { id: card.req_id, status: 'open', answer: '' },
    ...cardAdviceOf(card.advice),
  };
}

/** A model-supplied catch-all option (`Other`, `Something else`) becomes the reply placeholder. */
const isOtherOption = (option: Agents.AskUserQuestionOption): boolean =>
  option.value.trim().toLowerCase() === 'other' ||
  /^other\b|something else|type (my|your) own|free[- ]?form/i.test(option.label);

const askChoices = (
  options?: Agents.AskUserQuestionOption[],
): { options: CardChoice[]; otherLabel?: string } => {
  const list = options ?? [];
  const other = [...list].reverse().find(isOtherOption);
  const choices = other == null ? list : list.filter((option) => option !== other);
  return {
    options: choices.map((option, index) => ({
      number: index + 1,
      label: option.label,
      optionId: option.value,
      kind: 'choice',
      disabled: false,
    })),
    ...(other != null ? { otherLabel: other.label } : {}),
  };
};

/** A batch item's header or prompt, as the card's title and body. */
function askTitle(item: { header?: string; question: string }): string {
  return (item.header ?? '').trim();
}

function askBody(item: { question: string }): string {
  return (item.question ?? '').trim();
}

/**
 * A native `ask_user_question` pause as the shared card. A single question fills the card's own
 * fields; a batch also carries every question so one card collects all the answers a resume needs.
 */
export function cardFromAskUserQuestion(data: {
  actionId: string;
  question: Agents.AskUserQuestionRequest;
  questions?: Agents.AskUserQuestionBatchItem[];
}): CardPayload {
  const batch =
    Array.isArray(data.questions) && data.questions.length > 0 ? data.questions : undefined;
  const first = batch != null ? batch[0] : data.question;
  const top = askChoices(first.options);
  const questions: CardQuestion[] | undefined =
    batch != null
      ? batch.map((item) => {
          const split = askChoices(item.options);
          return {
            id: item.id,
            header: (item.header ?? '').trim(),
            body: askBody(item),
            because: (item.description ?? '').trim(),
            options: split.options,
            multiSelect: item.multiSelect === true,
            ...(split.otherLabel != null ? { otherLabel: split.otherLabel } : {}),
          };
        })
      : undefined;
  return {
    kind: 'question',
    variant: 'ask_user_question',
    title: askTitle(first),
    body: askBody(first),
    because: ((first as { description?: string }).description ?? '').trim(),
    target: '',
    options: top.options,
    optionsNote: '',
    ...(top.otherLabel != null ? { otherLabel: top.otherLabel } : {}),
    reply: true,
    freeText: true,
    masked: false,
    decision: { id: data.actionId, status: 'open', answer: '' },
    ...(questions != null ? { questions } : {}),
  };
}

/** Whether the pause has a batched question list (answers keyed by question id) or one prompt. */
export function isBatchedAsk(payload: Agents.AskUserQuestionInterruptPayload): boolean {
  return Array.isArray(payload.questions) && payload.questions.length > 0;
}

/** Argument keys whose value reads as the whole call (a command, a query, a path). */
const HEADLINE_ARGS = ['command', 'cmd', 'code', 'query', 'path', 'url', 'file_path'];

function parsedArgs(args: Agents.ToolApprovalRequest['arguments']): unknown {
  if (typeof args !== 'string') {
    return args ?? {};
  }
  try {
    return JSON.parse(args) as unknown;
  } catch {
    return args;
  }
}

/** The arguments as pretty JSON: what the card's argument editor starts from. */
export function approvalArgsText(args: Agents.ToolApprovalRequest['arguments']): string {
  const parsed = parsedArgs(args);
  if (typeof parsed === 'string') {
    return parsed;
  }
  try {
    return JSON.stringify(parsed, null, 2) ?? '{}';
  } catch {
    return '{}';
  }
}

/** What a paused call would do, as the card's body: the command or query alone when the call has
 *  one, else its arguments. A remote permission card's body is the same thing in the head's words. */
export function approvalBody(args: Agents.ToolApprovalRequest['arguments']): string {
  const parsed = parsedArgs(args);
  if (parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const record = parsed as Record<string, unknown>;
    for (const key of HEADLINE_ARGS) {
      const value = record[key];
      if (typeof value === 'string' && value.trim() !== '') {
        return value;
      }
    }
    return Object.keys(record).length === 0 ? '' : approvalArgsText(args);
  }
  return typeof parsed === 'string' ? parsed : approvalArgsText(args);
}

/** A native decision as a card option. `approve_always` is approve with `scope: 'session'`. */
export type CardApprovalOption = Agents.ToolApprovalDecisionType | 'approve_always';

const decisionChoice = (optionId: CardApprovalOption, number: number): CardChoice => ({
  number,
  label: '',
  optionId,
  kind: optionId === 'approve_always' ? 'allow_always' : 'decision',
  disabled: false,
});

/** The options one paused call offers, in the order every card shows them: approve, always,
 *  reject, edit. `respond` is the card's reply field, not an option. */
function callOptions(
  allowed: readonly Agents.ToolApprovalDecisionType[],
  allowAlways: boolean,
): CardChoice[] {
  const ids: CardApprovalOption[] = [];
  if (allowed.includes('approve')) {
    ids.push('approve');
    if (allowAlways) {
      ids.push('approve_always');
    }
  }
  if (allowed.includes('reject')) {
    ids.push('reject');
  }
  if (allowed.includes('edit')) {
    ids.push('edit');
  }
  return ids.map((id, index) => decisionChoice(id, index + 1));
}

/**
 * A native tool-approval pause as the shared permission card: every paused call with the
 * decisions it allows. One call fills the card's own fields; a batch is decided call by call. A
 * call the server marked for a value makes the card a value card: the masked field approves it with
 * the value, cancel rejects it. Null when no call can be decided at all.
 */
export function cardFromToolApproval(
  payload: Agents.ToolApprovalInterruptPayload,
  actionId: string,
): CardPayload | null {
  const requests = payload.action_requests ?? [];
  const configById = new Map(
    (payload.review_configs ?? []).map((config) => [config.tool_call_id, config]),
  );
  const calls: CardCall[] = [];
  let valueEntry: { masked: boolean } | undefined;
  for (const request of requests) {
    const config = configById.get(request.tool_call_id);
    if (config == null) {
      continue;
    }
    const allowed = config.allowed_decisions ?? [];
    const options = callOptions(allowed, config.allow_always === true && !config.value_entry);
    const reply = allowed.includes('respond');
    if (options.length === 0 && !reply) {
      continue;
    }
    const needsValue = config.value_entry != null && allowed.includes('approve');
    if (needsValue) {
      valueEntry = { masked: config.value_entry?.masked !== false };
    }
    calls.push({
      id: request.tool_call_id,
      title: (request.description ?? '').trim(),
      body: approvalBody(request.arguments),
      target: request.name,
      args: approvalArgsText(request.arguments),
      options,
      reply,
      ...(needsValue ? { value: { masked: config.value_entry?.masked !== false } } : {}),
    });
  }
  if (calls.length === 0) {
    return null;
  }
  const first = calls[0];
  /* A value is typed for one call: a batch holding such a call is still decided call by call, and
   * the value call's own step asks for it. */
  const isValue = valueEntry != null && calls.length === 1;
  return {
    kind: isValue ? 'value' : 'permission',
    variant: 'tool_approval',
    title: first.title,
    body: first.body,
    because: '',
    target: calls.map((call) => call.target).join(', '),
    options: isValue ? [] : first.options,
    optionsNote: '',
    reply: !isValue && first.reply,
    freeText: false,
    masked: isValue ? valueEntry?.masked !== false : false,
    decision: { id: actionId, status: 'open', answer: '' },
    calls,
  };
}

/**
 * The pending action a native run paused on, as a card: an ask question card or a permission card;
 * null for anything else. The id is the action id the resume route names.
 */
export function cardFromPendingAction(
  action: Pick<Agents.PendingAction, 'actionId' | 'payload'> | null | undefined,
): CardPayload | null {
  if (action == null || action.actionId == null || action.payload == null) {
    return null;
  }
  if (action.payload.type === 'ask_user_question') {
    const payload = action.payload;
    return cardFromAskUserQuestion({
      actionId: action.actionId,
      question: payload.question,
      questions: payload.questions,
    });
  }
  if (action.payload.type === 'tool_approval') {
    return cardFromToolApproval(action.payload, action.actionId);
  }
  return null;
}

/** The question ids a native ask pause asks for: one synthetic key for a single-prompt pause. */
export function askQuestionIds(payload: Agents.AskUserQuestionInterruptPayload): string[] {
  if (isBatchedAsk(payload)) {
    return (payload.questions ?? []).map((question) => question.id);
  }
  return [];
}

/** The tool calls a tool-approval pause holds: the resume route needs a decision for each. */
export function approvalToolCallIds(payload: Agents.ToolApprovalInterruptPayload): string[] {
  return (payload.action_requests ?? []).map((request) => request.tool_call_id);
}

/** The one-line text a card's transcript line shows: its question, else its title. */
export const cardLineText = (card: CardPayload): string => {
  const flat = (value: string) => value.replace(/\s*\n\s*/g, ' ').trim();
  return flat(card.body) || flat(card.title);
};
