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
    };

/** One card as the dock holds it: the shared payload plus where its answer goes. */
export type DockCard = {
  card: CardPayload;
  ref: CardRef;
  /** A quiet line above the card's title (a board row). */
  marker?: string;
};

/** What the person did on the card. */
export type CardResolution =
  | { kind: 'choice'; number: number }
  | { kind: 'reply'; text: string }
  | { kind: 'value'; value: string }
  | { kind: 'refuse' }
  /** A batch's collected answers, keyed by question id. */
  | { kind: 'answers'; answers: Record<string, string> };

/** What sending an answer came back as: settled, settled with a running turn, or a failure. */
export type CardAnswerResult =
  | { ok: true; follow?: boolean }
  | { ok: false; error: string };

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
    card.decision.status === 'answered' ? card.decision.note ?? '' : '',
  ]
    .filter(Boolean)
    .join(' — ');
}

/** A decision word as the card labels its option. */
export const DECISION_LABEL: Record<string, TranslationKeys> = {
  approve: 'com_ui_approve',
  reject: 'com_ui_reject',
  edit: 'com_ui_edit',
  respond: 'com_ui_respond',
};

/** An option's shown label: a decision's localized word, else the source's own label. */
export function choiceLabelOf(
  option: CardChoice,
  localize: (key: TranslationKeys) => string,
): string {
  if (option.kind === 'decision') {
    const key = DECISION_LABEL[option.optionId ?? ''];
    return key != null ? localize(key) : (option.optionId ?? '');
  }
  return option.label;
}
