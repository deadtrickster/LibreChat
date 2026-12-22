import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import type {
  LetibotAnswerPayload,
  LetibotCardsResponse,
  LetibotOpenCards,
  LetibotSecretPayload,
} from 'librechat-data-provider';

/** The fork's card routes; every one carries the user's own stored letibot key server-side. */
export const letibotCardsUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/cards?endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(model)}`;
export const letibotAnswerUrl = (): string => `${apiBaseUrl()}/api/letibot/cards/answer`;
export const letibotSecretUrl = (): string => `${apiBaseUrl()}/api/letibot/cards/secret`;
export const letibotOpenCardsUrl = (): string => `${apiBaseUrl()}/api/letibot/cards/open`;
export const letibotEventsUrl = (): string => `${apiBaseUrl()}/api/letibot/events`;

export const letibotCardsKey = (endpoint: string, model: string) => [
  QueryKeys.letibotCards,
  endpoint,
  model,
];

/** head-api's 409 means the card is gone; every other refusal is an error to show.
 *  `follow` says the answered card was the session's own and its turn still runs. */
export type LetibotAnswerResult =
  | { answered: true; follow?: boolean }
  | { answered: false; stale: true };

export const fetchLetibotCards = (endpoint: string, model: string): Promise<LetibotCardsResponse> =>
  request.get(letibotCardsUrl(endpoint, model));

export const fetchLetibotOpenCards = (): Promise<LetibotOpenCards> =>
  request.get(letibotOpenCardsUrl());

export const answerLetibotCard = async (
  payload: LetibotAnswerPayload,
): Promise<LetibotAnswerResult> => {
  try {
    const reply = await request.post<{ answered: true; follow?: boolean }>(
      letibotAnswerUrl(),
      payload,
    );
    return { answered: true, ...(reply?.follow === true ? { follow: true } : {}) };
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 409) {
      return { answered: false, stale: true };
    }
    throw error;
  }
};

/** A missed notify push still settles within this interval. */
export const LETIBOT_CARDS_POLL_MS = 30_000;

/**
 * One card's value, or the refusal of it, on its way to the server. The outcome names what happened
 * and never carries back what was sent.
 */
export type LetibotSecretOutcome =
  | { ok: true; accepted: boolean }
  | { ok: false; status: number; error: string };

/**
 * Send the value of one secret or text card. This is a plain call and not a mutation on purpose: a
 * mutation keeps the variables it was called with, in the query cache, for as long as the cache
 * lives, and a value is not something to keep.
 */
export const submitLetibotCardSecret = async (
  payload: LetibotSecretPayload,
): Promise<LetibotSecretOutcome> => {
  try {
    const result = (await request.post(letibotSecretUrl(), payload)) as
      | { accepted?: boolean }
      | undefined;
    return { ok: true, accepted: result?.accepted === true };
  } catch (error) {
    const status = (error as { response?: { status?: number } })?.response?.status ?? 0;
    const message = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
    return {
      ok: false,
      status,
      error:
        typeof message === 'string' && message.trim()
          ? message.trim()
          : 'The value could not be sent',
    };
  }
};

/** The session's open cards, oldest first. */
export const useLetibotCardsQuery = (endpoint: string, model: string, enabled = true) =>
  useQuery<LetibotCardsResponse>(
    letibotCardsKey(endpoint, model),
    () => fetchLetibotCards(endpoint, model),
    {
      enabled: enabled && endpoint !== '' && model !== '',
      staleTime: 0,
      refetchOnWindowFocus: true,
      refetchInterval: LETIBOT_CARDS_POLL_MS,
      retry: false,
    },
  );

/** Open cards across every letibot conversation of the user: sidebar badge, tab title, island. */
export const useLetibotOpenCardsQuery = (enabled = true) =>
  useQuery<LetibotOpenCards>([QueryKeys.letibotOpenCards], fetchLetibotOpenCards, {
    enabled,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: LETIBOT_CARDS_POLL_MS,
    retry: false,
  });

/** Answers one card and drops it from the dock at once; a stale answer drops it the same way. */
export const useAnswerLetibotCardMutation = (endpoint: string, model: string) => {
  const queryClient = useQueryClient();
  const key = letibotCardsKey(endpoint, model);
  return useMutation(answerLetibotCard, {
    onSuccess: (result, payload) => {
      queryClient.setQueryData<LetibotCardsResponse>(key, (previous) =>
        previous == null
          ? previous
          : { cards: previous.cards.filter((card) => card.req_id !== payload.req_id) },
      );
      if (result.answered === false) {
        void queryClient.invalidateQueries(key);
      }
      void queryClient.invalidateQueries([QueryKeys.letibotOpenCards]);
    },
  });
};
