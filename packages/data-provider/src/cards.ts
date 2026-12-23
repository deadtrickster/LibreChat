/**
 * One normalization of a card: every source becomes the same `CardPayload`.
 *
 * A remote fence, a remote open card from head-api, a native `ask_user_question` pause and a native
 * tool-approval pause all read as one shape here, so one component draws the transcript's line and
 * the pinned dock's body and one answer function sends the decision back. Pure functions only:
 * the dock, the sidebar summary and the tests all call them.
 */
import type {
  CardChoice,
  CardPayload,
  CardQuestion,
} from './types/content';
import type { LetibotCardContract, LetibotHeadCard } from './letibot';
import type { Agents } from './types/agents';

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
  };
}

/** One card head-api holds open for a session, as the dock shows it. */
export function cardFromLetibotHeadCard(card: LetibotHeadCard): CardPayload {
  return {
    kind: cardKindOfLetibot(card.kind),
    variant: card.kind,
    title: letibotHeadCardTitle(card),
    body: card.body,
    because: '',
    target: '',
    options: card.choices.map((choice, index) => ({
      number: Number.isFinite(choice.index) && choice.index > 0 ? choice.index : index + 1,
      label: choice.label,
      optionId: choice.rule ?? null,
      kind: choice.kind ?? 'choice',
      disabled: false,
    })),
    optionsNote: '',
    reply: card.free_reply !== false,
    freeText: card.free_reply !== false,
    masked: isLetibotMaskedCard(card),
    decision: { id: card.req_id, status: 'open', answer: '' },
  };
}

const askChoices = (options?: Agents.AskUserQuestionOption[]): CardChoice[] =>
  (options ?? []).map((option, index) => ({
    number: index + 1,
    label: option.label,
    optionId: option.value,
    kind: 'choice',
    disabled: false,
  }));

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
  const questions: CardQuestion[] | undefined =
    batch != null && batch.length > 1
      ? batch.map((item) => ({
          id: item.id,
          header: (item.header ?? '').trim(),
          body: askBody(item),
          because: (item.description ?? '').trim(),
          options: askChoices(item.options),
          multiSelect: item.multiSelect === true,
        }))
      : undefined;
  return {
    kind: 'question',
    variant: 'ask_user_question',
    title: askTitle(first),
    body: askBody(first),
    because: ((first as { description?: string }).description ?? '').trim(),
    target: '',
    options: askChoices(first.options),
    optionsNote: '',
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

const DECISION_ORDER: readonly Agents.ToolApprovalDecisionType[] = [
  'approve',
  'reject',
  'respond',
  'edit',
];

/** The decisions every call of an approval batch allows: one choice has to fit all of them. */
export function commonApprovalDecisions(
  payload: Agents.ToolApprovalInterruptPayload,
): Agents.ToolApprovalDecisionType[] {
  const configs = payload.review_configs ?? [];
  if (configs.length === 0) {
    return [];
  }
  const common = new Set<Agents.ToolApprovalDecisionType>(
    configs[0].allowed_decisions ?? [],
  );
  for (const config of configs.slice(1)) {
    const allowed = new Set(config.allowed_decisions ?? []);
    for (const decision of [...common]) {
      if (!allowed.has(decision)) {
        common.delete(decision);
      }
    }
  }
  return DECISION_ORDER.filter((decision) => common.has(decision));
}

function toolSummary(request: Agents.ToolApprovalRequest): string {
  return (request.description ?? '').trim() || request.name;
}

/**
 * A native tool-approval pause as the shared permission card: one card for the batch, offering the
 * decisions every paused call allows and naming what would run. Answering with one decision
 * resumes the run; the argument editor stays the approval panel's until the approval union (P9).
 */
export function cardFromToolApproval(
  payload: Agents.ToolApprovalInterruptPayload,
  actionId: string,
): CardPayload {
  const requests = payload.action_requests ?? [];
  const decisions = commonApprovalDecisions(payload);
  const names = requests.map((request) => request.name).filter((name) => name.trim() !== '');
  const body = requests[0] ? toolSummary(requests[0]) : '';
  return {
    kind: 'permission',
    variant: 'tool_approval',
    title: '',
    body,
    because: '',
    target: names.join(', '),
    options: decisions.map((decision, index) => ({
      number: index + 1,
      label: '',
      optionId: decision,
      kind: 'decision',
      disabled: false,
    })),
    optionsNote: '',
    reply: decisions.includes('respond'),
    freeText: decisions.includes('respond'),
    masked: false,
    decision: { id: actionId, status: 'open', answer: '' },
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
export function askQuestionIds(
  payload: Agents.AskUserQuestionInterruptPayload,
): string[] {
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
