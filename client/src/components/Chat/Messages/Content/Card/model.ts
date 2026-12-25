/**
 * The shared card's client model: what a dock card is, how a clicked transcript line names one, and
 * the small display helpers shared by the line and the pinned card. Pure functions; no React.
 */
import { cardLineText } from 'librechat-data-provider';
import type { CardChoice, CardPayload } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';

/** Where a card comes from, and what its answer must name. */
export type CardRef =
  | {
      source: 'letibot';
      /** head-api's req id for the card; the answer names it. */
      reqId: string;
      endpoint: string;
      model: string;
    }
  | {
      source: 'native-ask';
      actionId: string;
      conversationId: string;
      /** The pause carries a question list: answers are keyed by question id. */
      batched: boolean;
      questionIds: string[];
    }
  | {
      source: 'native-approval';
      actionId: string;
      conversationId: string;
      /** The paused tool calls; one decision is sent for each. */
      toolCallIds: string[];
      /** The calls an approval remembers, by tool call id, as the server described them. */
      remember?: Record<string, 'chat' | 'always'>;
    };

/** One card as the dock holds it: the shared payload plus where its answer goes. */
export type DockCard = {
  card: CardPayload;
  ref: CardRef;
  /** A quiet line above the card's title (a board row). */
  marker?: string;
};

/** What one paused call of a native approval was decided as. */
export type CardCallDecision =
  | { decision: 'approve' | 'approve_always' | 'reject' }
  | { decision: 'edit'; args: Record<string, unknown> }
  | { decision: 'respond'; text: string }
  /** Held by the card only until it is sent: a value is never written anywhere else. */
  | { decision: 'value'; value: string };

/** What the person did on the card. */
export type CardResolution =
  /** A choice; on an always-allow rung, `pattern` is the rule as the person edited it. */
  | { kind: 'choice'; number: number; pattern?: string }
  | { kind: 'reply'; text: string }
  | { kind: 'value'; value: string }
  | { kind: 'refuse' }
  /** The call's arguments as the person edited them. */
  | { kind: 'edit'; args: Record<string, unknown> }
  /** A batch's collected answers, keyed by question id. */
  | { kind: 'answers'; answers: Record<string, string> }
  /** A native approval batch's decisions, keyed by tool call id. */
  | { kind: 'decisions'; decisions: Record<string, CardCallDecision> };

/** What an approval just taught: the tools now remembered, and which of them undo can reset. */
export type RememberedNotice = {
  scope: 'chat' | 'always';
  tools: string[];
  /** The tools the server's reset route forgets; a session-scoped approve has no reset. */
  undoTools: string[];
};

/** What sending an answer came back as: settled, settled with a running turn, or a failure.
 *  `expired` marks a request the source no longer holds: the card's decisions cannot land. */
export type CardAnswerResult =
  | { ok: true; follow?: boolean; remembered?: RememberedNotice }
  | { ok: false; error: string; expired?: boolean };

/** One batch's progress kept above the card, so folding the dock loses no decision. */
export type CardCallDraft = {
  step: number;
  /** Never a `value` decision: a typed value lives in the card's field only. */
  decisions: Record<string, CardCallDecision>;
};

/** The stable key of one dock card: its decision id when it has one, else its content. */
export function cardKeyOf(entry: DockCard): string {
  const id = entry.card.decision.id.trim();
  if (id !== '') {
    return `${entry.ref.source}:${id}`;
  }
  return `${entry.ref.source}:${entry.card.kind}:${entry.card.title}\u0000${entry.card.body}`;
}

/** A card line clicked in a message names a card by its req id, else by what it asks. */
export type CardRequest = {
  conversationId: string;
  /** When the line was clicked: the dock acts on the first card list fetched after this. */
  at: number;
  reqId: string;
  kind: CardPayload['kind'];
  title: string;
  body: string;
  /**
   * Set by a notification's link: the dock shows nothing else until this card is listed or this
   * time passes, so a tap never lands on another card first.
   */
  patientUntil?: number;
};

/** Whether a card line's click names this dock card. */
export function isRequestedCard(entry: DockCard, request: CardRequest): boolean {
  if (request.reqId) {
    return entry.card.decision.id === request.reqId;
  }
  const same = (a: string, b: string) => a.trim() === b.trim();
  return (
    entry.card.kind === request.kind &&
    same(entry.card.title, request.title) &&
    same(entry.card.body, request.body)
  );
}

/** The request a clicked card line makes for its card. */
export function cardRequestOf(entry: DockCard, conversationId: string): CardRequest {
  return {
    conversationId,
    at: Date.now(),
    reqId: entry.card.decision.id,
    kind: entry.card.kind,
    title: entry.card.title,
    body: entry.card.body,
  };
}

export const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, ' ').trim();

/** What the card's line shows: the card's question, else its title. */
export const lineTextOf = (card: CardPayload): string => cardLineText(card);

/** The title a card shows: its own, else what its kind asks. */
export function cardTitleOf(card: CardPayload, localize: (key: TranslationKeys) => string): string {
  if (card.title.trim() !== '') {
    return card.title;
  }
  if (card.kind === 'permission') {
    return localize('com_ui_card_needs_permission');
  }
  if (card.kind === 'value') {
    return localize('com_ui_card_needs_value');
  }
  return localize('com_ui_card_asks_question');
}

/** The line's state chip: `open`, or `answered: <answer>` where the source knows it. */
export function stateChipOf(card: CardPayload): string {
  if (card.decision.status !== 'answered') {
    return 'open';
  }
  return card.decision.answer ? `answered: ${oneLine(card.decision.answer)}` : 'answered';
}

/** What the line leaves out, for the tooltip: title, reason, target, and where it was answered. */
export function lineTooltipOf(card: CardPayload): string {
  const text = lineTextOf(card);
  return [
    card.title !== text ? card.title : '',
    oneLine(card.because),
    card.target,
    card.decision.status === 'answered' ? (card.decision.note ?? '') : '',
  ]
    .filter(Boolean)
    .join(' — ');
}

/** A decision word as the card labels its option. */
export const DECISION_LABEL: Record<string, TranslationKeys> = {
  approve: 'com_ui_approve',
  approve_always: 'com_ui_approve_always',
  reject: 'com_ui_reject',
  edit: 'com_ui_edit',
  respond: 'com_ui_respond',
};

/** An option's shown label: a decision's localized word, else the source's own label. */
export function choiceLabelOf(
  option: CardChoice,
  localize: (key: TranslationKeys) => string,
): string {
  const key = DECISION_LABEL[option.optionId ?? ''];
  if (option.kind === 'decision' || (option.label === '' && key != null)) {
    return key != null ? localize(key) : (option.optionId ?? '');
  }
  return option.label;
}

/** An option that opens a field before it is sent: the argument editor, or a rule to edit. */
export function optionOpensField(option: CardChoice): boolean {
  if (option.kind === 'decision' && option.optionId === 'edit') {
    return true;
  }
  return option.kind === 'allow_always' && (option.rule ?? '') !== '';
}

/** A card decided call by call: a native approval batch of more than one call. */
export const isSteppedCalls = (card: CardPayload): boolean => (card.calls?.length ?? 0) > 1;
