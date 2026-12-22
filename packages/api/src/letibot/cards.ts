/**
 * The card dock's server half: list the open cards of a letibot session and answer exactly one
 * of them, always with the requesting user's own stored key for the endpoint.
 *
 * head-api answers `/cards` with the session's open cards (oldest first) and takes an answer as
 * `{ model, req_id, choice }` or `{ model, req_id, text }`. A chat completion is never an answer:
 * the client posts here instead of sending the choice as a message.
 */
import { logger } from '@librechat/data-schemas';
import type { AppConfig } from '@librechat/data-schemas';
import type { LetibotHeadDeps, LetibotHeadFailure, LetibotHeadRequest } from './head';
import { headCall, headError, present, resolveHeadTarget } from './head';

/** One card head-api holds open for a session, as `GET {baseURL}/cards` answers it. */
export type LetibotCard = {
  req_id: string;
  /** `sudo` and `secret` ask for a value that is only forwarded, `text` for a plain one. */
  kind: 'question' | 'permission' | 'sudo' | 'secret' | 'text';
  title: string;
  body: string;
  /** `kind: 'allow_always'` marks the rung that writes a permission rule; `rule` is what it writes. */
  choices: { index: number; label: string; kind?: string; rule?: string }[];
  free_reply: boolean;
  created_ms: number;
  /** A board card's answer goes back to the seat that asked, so it never offers the rung. */
  allow_always_hidden?: boolean;
};

/** A refusal the route answers as `{ error }` under `status`. */
export type LetibotCardFailure = LetibotHeadFailure;

export type LetibotCardsResult = { ok: true; cards: LetibotCard[] } | LetibotCardFailure;
/** On success, the card as head-api listed it just before the answer; null when it could not be read.
 *  `follow` is head-api's word that the answered card was the session's own and its turn is still
 *  running, so the rest of that turn can be streamed into the chat. */
export type LetibotAnswerResult =
  | { ok: true; card: LetibotCard | null; follow: boolean }
  | LetibotCardFailure;

/** One conversation's open cards, as the sidebar badge and the island read them. */
export type LetibotOpenConversation = {
  conversationId: string;
  title: string;
  model: string;
  count: number;
  req_ids: string[];
};

export type LetibotOpenCards = { total: number; conversations: LetibotOpenConversation[] };

/** A conversation the summary fans out over; the caller reads these rows from its store. */
export type LetibotConversationRow = {
  conversationId: string;
  title: string;
  endpoint: string;
  model: string;
};

/** What every head-api call needs: the store the user's own key lives in, and how to reach out. */
export interface LetibotHeadDeps {
  getUserKeyValues: GetUserKeyValuesFunction;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface LetibotCardsRequest {
  appConfig?: AppConfig | null;
  userId: string;
  endpoint: string;
  model: string;
}

export interface LetibotAnswerRequest extends LetibotCardsRequest {
  reqId: string;
  choice?: number;
  text?: string;
  /** On the `allow_always` choice, the glob to write instead of the rule head-api listed. */
  pattern?: string;
}

/**
 * The value of one secret or text card, or the refusal of it. The value is a pass-through: it is
 * handed to head-api and kept nowhere, so no log line, message or response may repeat it.
 */
export interface LetibotSecretRequest extends LetibotCardsRequest {
  reqId: string;
  value?: string;
  refuse?: boolean;
}

const DEFAULT_ENDPOINT = 'letibot';
const DEFAULT_TIMEOUT_MS = 15_000;
/** How long the look at the card list may take before the answer goes on without it. */
const ANSWER_PEEK_MS = 2_000;
const MAX_MODEL_LENGTH = 512;
/** A value is a password, not a document: a longer one is a mistake or an attack. */
const MAX_VALUE_LENGTH = 4096;

export const present = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '';

/** Whether a custom endpoint is a letibot session: named `letibot`, or marked for pairing. */
export function isLetibotEndpoint(endpoint: Partial<TEndpoint>): boolean {
  return (
    normalizeEndpointName(endpoint.name ?? '') === DEFAULT_ENDPOINT ||
    endpoint.letibotPairing === true
  );
}

/** head-api's `{"error":"stale"}` or `{"error":{"message":"…"}}`, or our own wording. */
export function headError(data: unknown, fallback: string): string {
  if (typeof data !== 'object' || data === null) {
    return fallback;
  }
  const error = (data as { error?: unknown }).error;
  if (present(error)) {
    return error.trim();
  }
  const message = (error as { message?: unknown } | null)?.message;
  return present(message) ? message.trim() : fallback;
}

/** head-api's card kinds. Anything else reads as a question, as an older sender's did. */
const CARD_KINDS: readonly string[] = ['question', 'permission', 'sudo', 'secret', 'text'];
const isCardKind = (value: unknown): value is LetibotCard['kind'] =>
  typeof value === 'string' && CARD_KINDS.includes(value);

/** Kinds whose answer is a value sent by the secret route, never a choice or a message. */
const VALUE_KINDS: readonly LetibotCard['kind'][] = ['sudo', 'secret', 'text'];
export const isValueCard = (card: LetibotCard | null | undefined): boolean =>
  card != null && VALUE_KINDS.includes(card.kind);

function parseCard(value: unknown): LetibotCard | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const card = value as Record<string, unknown>;
  if (!present(card.req_id)) {
    return null;
  }
  const choices = Array.isArray(card.choices)
    ? card.choices
        .filter(
          (choice): choice is Record<string, unknown> =>
            typeof choice === 'object' && choice !== null,
        )
        .map((choice, index) => ({
          index: Number.isInteger(choice.index) ? (choice.index as number) : index,
          label: present(choice.label) ? choice.label : '',
          ...(present(choice.kind) ? { kind: choice.kind } : {}),
          ...(present(choice.rule) ? { rule: choice.rule } : {}),
        }))
    : [];
  return {
    req_id: card.req_id.trim(),
    kind: isCardKind(card.kind) ? card.kind : 'question',
    title: present(card.title) ? card.title : '',
    body: present(card.body) ? card.body : '',
    choices,
    free_reply: card.free_reply !== false,
    created_ms: Number.isFinite(card.created_ms) ? (card.created_ms as number) : 0,
    ...(card.allow_always_hidden === true ? { allow_always_hidden: true } : {}),
  };
}

function parseCards(data: unknown): LetibotCard[] {
  const list = (data as { cards?: unknown } | null)?.cards;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.map(parseCard).filter((card): card is LetibotCard => card !== null);
}

export type LetibotHeadTarget = { ok: true; baseURL: string; apiKey: string } | LetibotCardFailure;

/**
 * Where a letibot endpoint's head-api is and the key to send: the endpoint's configured base URL
 * (or the user's own when the endpoint leaves it to them) and the requesting user's stored key.
 * A configured server key is never used, even when the endpoint has one.
 */
export async function resolveTarget(
  deps: LetibotHeadDeps,
  {
    appConfig,
    userId,
    endpoint,
  }: { appConfig?: AppConfig | null; userId: string; endpoint: string },
): Promise<LetibotHeadTarget> {
  if (!present(endpoint)) {
    return { ok: false, status: 400, error: 'endpoint is required' };
  }
  let endpointConfig: Partial<TEndpoint> | undefined;
  try {
    endpointConfig = getCustomEndpointConfig({ endpoint, appConfig: appConfig ?? undefined });
  } catch {
    endpointConfig = undefined;
  }
  if (!endpointConfig) {
    return { ok: false, status: 400, error: `no custom endpoint named ${endpoint} is configured` };
  }
  if (!isLetibotEndpoint(endpointConfig)) {
    return { ok: false, status: 400, error: `endpoint ${endpoint} is not a letibot endpoint` };
  }

  let values: Awaited<ReturnType<GetUserKeyValuesFunction>>;
  try {
    values = await deps.getUserKeyValues({ userId, name: endpoint });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.debug(`[letibot] no readable key for ${endpoint}: ${message}`);
    values = {};
  }
  const apiKey = present(values?.apiKey) ? values.apiKey : '';
  if (!apiKey) {
    return { ok: false, status: 400, error: 'no_user_key' };
  }

  const configuredBase = String(extractEnvVariable(endpointConfig.baseURL ?? '') ?? '');
  const baseURLIsUserProvided = isUserProvided(configuredBase);
  const baseURL = (baseURLIsUserProvided ? String(values?.baseURL ?? '') : configuredBase).replace(
    /\/+$/,
    '',
  );
  if (!/^https?:\/\//i.test(baseURL)) {
    return { ok: false, status: 400, error: `endpoint ${endpoint} has no resolved http baseURL` };
  }
  if (baseURLIsUserProvided) {
    try {
      await validateEndpointURL(baseURL, endpoint, appConfig?.endpoints?.allowedAddresses);
    } catch {
      return { ok: false, status: 400, error: `endpoint ${endpoint} baseURL is not reachable` };
    }
  }
  return { ok: true, baseURL, apiKey };
}

export type LetibotHeadAnswer = { status: number; data: unknown };

export async function headCall(
  deps: LetibotHeadDeps,
  apiKey: string,
  url: string,
  init: { method: string; body?: unknown },
  timeoutMs: number = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
): Promise<LetibotHeadAnswer | null> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(url, {
      method: init.method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => null);
    return { status: response.status, data };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn('[letibot] head-api card request failed', failureNote ?? message);
    return null;
  }
}

/** The session's open cards, oldest first, exactly as head-api lists them. */
export async function fetchLetibotCards(
  deps: LetibotHeadDeps,
  request: LetibotCardsRequest,
): Promise<LetibotCardsResult> {
  const model = request.model;
  if (!present(model) || model.length > MAX_MODEL_LENGTH) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  const target = await resolveHeadTarget(deps, request);
  if (!target.ok) {
    return target;
  }
  const url = `${target.baseURL}/cards?model=${encodeURIComponent(model)}`;
  const answer = await headCall(deps, target.apiKey, url, { method: 'GET' });
  if (answer === null) {
    return { ok: false, status: 502, error: 'letibot head-api is unreachable' };
  }
  if (answer.status !== 200) {
    return {
      ok: false,
      status: answer.status === 401 ? 401 : 502,
      error: headError(answer.data, 'letibot head-api could not list cards'),
    };
  }
  return { ok: true, cards: parseCards(answer.data) };
}

/**
 * Answer one card by `req_id`: a choice index or free text, never both. head-api's 409 means the
 * card is gone (answered elsewhere or expired) and the dock drops it. The card is read from the
 * list first, while head-api still holds it: once answered it is gone, and the caller settles the
 * message that held it with what was answered. A list that cannot be read in time never holds the
 * answer back.
 *
 * The always-allow choice carries the glob to write as `pattern`: trimmed, and left out when blank
 * so head-api writes the rule it listed. A `pattern` beside free text is refused as
 * `pattern_not_allowed` before head-api is asked; head-api gives the same refusal for a `pattern`
 * on any other choice.
 */
export async function answerLetibotCard(
  deps: LetibotHeadDeps,
  request: LetibotAnswerRequest,
): Promise<LetibotAnswerResult> {
  const { model, reqId, choice, text, pattern } = request;
  if (!present(model) || model.length > MAX_MODEL_LENGTH) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  if (!present(reqId)) {
    return { ok: false, status: 400, error: 'req_id is required' };
  }
  const hasChoice = choice !== undefined && choice !== null;
  const hasText = text !== undefined && text !== null;
  if (hasChoice && hasText) {
    return { ok: false, status: 400, error: 'send a choice or text, not both' };
  }
  if (!hasChoice && !hasText) {
    return { ok: false, status: 400, error: 'choice or text is required' };
  }
  if (hasChoice && !Number.isInteger(choice)) {
    return { ok: false, status: 400, error: 'choice must be an integer index' };
  }
  if (hasText && !present(text)) {
    return { ok: false, status: 400, error: 'text is required' };
  }
  const hasPattern = present(pattern);
  if (hasPattern && !hasChoice) {
    return { ok: false, status: 400, error: 'pattern_not_allowed' };
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return target;
  }
  const listed = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/cards?model=${encodeURIComponent(model)}`,
    { method: 'GET' },
    ANSWER_PEEK_MS,
  );
  const card =
    listed?.status === 200
      ? (parseCards(listed.data).find((entry) => entry.req_id === reqId) ?? null)
      : null;
  /* A value card is answered by the secret route only. Here its answer would be written into the
   * message that held the card, which is exactly what a secret is never allowed to become. */
  if (isValueCard(card)) {
    return { ok: false, status: 400, error: 'use_secret_route' };
  }
  const body = hasChoice
    ? {
        model,
        req_id: reqId,
        choice,
        ...(hasPattern ? { pattern: (pattern as string).trim() } : {}),
      }
    : { model, req_id: reqId, text: (text as string).trim() };
  const answer = await headCall(deps, target.apiKey, `${target.baseURL}/cards/answer`, {
    method: 'POST',
    body,
  });
  if (answer === null) {
    return { ok: false, status: 502, error: 'letibot head-api is unreachable' };
  }
  if (answer.status === 200) {
    const reply = answer.data as { follow?: unknown } | null;
    return { ok: true, card, follow: reply?.follow === true };
  }
  if (answer.status === 409) {
    return { ok: false, status: 409, error: 'stale' };
  }
  if (answer.status === 400) {
    return {
      ok: false,
      status: 400,
      error: headError(answer.data, 'letibot head-api refused the answer'),
    };
  }
  return {
    ok: false,
    status: 502,
    error: headError(answer.data, 'letibot head-api could not take the answer'),
  };
}

/**
 * Hand head-api the value of one secret or text card, or the refusal of it. The value passes
 * through this process and is kept nowhere: it is never logged, never written to a message, and
 * never part of the answer. A failure says what went wrong here and does not repeat what head-api
 * said, because an error about a value is free to quote it. There is no look at the card list
 * either: one request carries the value, and no other request may.
 */
export async function submitLetibotCardSecret(
  deps: LetibotCardsDeps,
  request: LetibotSecretRequest,
): Promise<LetibotSecretResult> {
  const { model, reqId, value, refuse } = request;
  if (!present(model) || model.length > MAX_MODEL_LENGTH) {
    return { ok: false, status: 400, error: 'model is required' };
  }
  if (!present(reqId)) {
    return { ok: false, status: 400, error: 'req_id is required' };
  }
  const hasValue = present(value);
  if (hasValue && (value as string).length > MAX_VALUE_LENGTH) {
    return { ok: false, status: 400, error: 'the value is too long' };
  }
  if (hasValue && refuse === true) {
    return { ok: false, status: 400, error: 'send a value or a refusal, not both' };
  }
  if (!hasValue && refuse !== true) {
    return { ok: false, status: 400, error: 'value or refuse is required' };
  }
  const target = await resolveTarget(deps, request);
  if (!target.ok) {
    return target;
  }
  const body = hasValue
    ? { model, req_id: reqId, value }
    : { model, req_id: reqId, refuse: true as const };
  const answer = await headCall(
    deps,
    target.apiKey,
    `${target.baseURL}/cards/secret`,
    { method: 'POST', body },
    deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    'the secret request could not be made',
  );
  if (answer === null) {
    return { ok: false, status: 502, error: 'letibot head-api is unreachable' };
  }
  if (answer.status === 200) {
    const accepted = (answer.data as { accepted?: unknown } | null)?.accepted === true;
    return { ok: true, accepted };
  }
  if (answer.status === 404) {
    return { ok: false, status: 404, error: 'stale' };
  }
  if (answer.status === 400) {
    return { ok: false, status: 400, error: 'this card does not take a value' };
  }
  return { ok: false, status: 502, error: 'letibot head-api could not take the value' };
}

/**
 * Open cards across every letibot conversation of one user. head-api is the source of truth and
 * it is asked per distinct session model, so the counts stay right after a restart, an answer in a
 * TUI head, or a missed webhook. A model whose head-api cannot be reached counts as no cards.
 */
export async function summarizeOpenCards(
  deps: LetibotHeadDeps,
  {
    appConfig,
    userId,
    conversations,
  }: { appConfig?: AppConfig | null; userId: string; conversations: LetibotConversationRow[] },
): Promise<LetibotOpenCards> {
  const byModel = new Map<string, LetibotConversationRow[]>();
  for (const conversation of conversations) {
    if (!present(conversation.model) || !present(conversation.endpoint)) {
      continue;
    }
    const key = `${conversation.endpoint}\u0000${conversation.model}`;
    const rows = byModel.get(key);
    if (rows) {
      rows.push(conversation);
    } else {
      byModel.set(key, [conversation]);
    }
  }

  const results = await Promise.all(
    [...byModel.values()].map(async (rows) => {
      const { endpoint, model } = rows[0];
      const result = await fetchLetibotCards(deps, { appConfig, userId, endpoint, model });
      return { rows, result };
    }),
  );

  const open: LetibotOpenConversation[] = [];
  for (const { rows, result } of results) {
    if (!result.ok) {
      logger.debug(`[letibot] open cards skipped for ${rows[0].model}: ${result.error}`);
      continue;
    }
    const reqIds = result.cards.map((card) => card.req_id);
    if (reqIds.length === 0) {
      continue;
    }
    for (const row of rows) {
      open.push({
        conversationId: row.conversationId,
        title: row.title || row.model,
        model: row.model,
        count: reqIds.length,
        req_ids: reqIds,
      });
    }
  }
  open.sort((a, b) => a.title.localeCompare(b.title));
  return {
    total: open.reduce((sum, conversation) => sum + conversation.count, 0),
    conversations: open,
  };
}
