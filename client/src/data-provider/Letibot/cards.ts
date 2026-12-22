import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import type {
  LetibotAnswerPayload,
  LetibotCardsResponse,
  LetibotOpenCards,
} from 'librechat-data-provider';

/** The fork's card routes; every one carries the user's own stored letibot key server-side. */
export const letibotCardsUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/cards?endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(model)}`;
export const letibotAnswerUrl = (): string => `${apiBaseUrl()}/api/letibot/cards/answer`;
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
