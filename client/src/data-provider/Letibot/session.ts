import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LetibotInterruptPayload,
  LetibotInterruptResponse,
  LetibotModeResponse,
  LetibotModesResponse,
  LetibotModelSwitchResponse,
  LetibotModelWhen,
  LetibotModelsResponse,
  LetibotStatusResponse,
  LetibotVisibilityPayload,
  LetibotVisibilityResponse,
} from 'librechat-data-provider';

/**
 * The fork's session routes. Every one carries the user's own stored letibot key server-side; the
 * browser names the session by its endpoint and model, as it does for the cards.
 */
const query = (endpoint: string, model: string) =>
  `endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(model)}`;

export const letibotModelsUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/models?${query(endpoint, model)}`;
export const letibotModesUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/modes?${query(endpoint, model)}`;
export const letibotStatusUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/status?${query(endpoint, model)}`;
export const letibotModelUrl = (): string => `${apiBaseUrl()}/api/letibot/model`;
export const letibotModeUrl = (): string => `${apiBaseUrl()}/api/letibot/mode`;
export const letibotInterruptUrl = (): string => `${apiBaseUrl()}/api/letibot/interrupt`;
export const letibotVisibilityUrl = (): string => `${apiBaseUrl()}/api/letibot/visibility`;

export const letibotModelsKey = (endpoint: string, model: string) => [
  QueryKeys.letibotModels,
  endpoint,
  model,
];
export const letibotModesKey = (endpoint: string, model: string) => [
  QueryKeys.letibotModes,
  endpoint,
  model,
];
export const letibotStatusKey = (endpoint: string, model: string) => [
  QueryKeys.letibotStatus,
  endpoint,
  model,
];

export const fetchLetibotModels = (
  endpoint: string,
  model: string,
): Promise<LetibotModelsResponse> => request.get(letibotModelsUrl(endpoint, model));

/** The permission points the session can stand at, and the point it stands at now. */
export const fetchLetibotModes = (endpoint: string, model: string): Promise<LetibotModesResponse> =>
  request.get(letibotModesUrl(endpoint, model));

/** Stops the session's turn. Closing the completion stream alone does not. */
export const interruptLetibot = (
  payload: LetibotInterruptPayload,
): Promise<LetibotInterruptResponse> => request.post(letibotInterruptUrl(), payload);

export const fetchLetibotStatus = (
  endpoint: string,
  model: string,
): Promise<LetibotStatusResponse> => request.get(letibotStatusUrl(endpoint, model));

export type LetibotModelSwitchPayload = {
  endpoint: string;
  model: string;
  llm: string;
  when: LetibotModelWhen;
};

export type LetibotModePayload = {
  endpoint: string;
  model: string;
  mode: string;
};

/** A mode change either set the mode, or raised a consent card the user must answer. */
export type LetibotModeOutcome = { set: true; mode: string } | { set: false; pendingCard: string };

export const switchLetibotModel = (
  payload: LetibotModelSwitchPayload,
): Promise<LetibotModelSwitchResponse> => request.post(letibotModelUrl(), payload);

export const setLetibotMode = async (payload: LetibotModePayload): Promise<LetibotModeOutcome> => {
  const answer: LetibotModeResponse = await request.post(letibotModeUrl(), payload);
  return 'pending_card' in answer
    ? { set: false, pendingCard: answer.pending_card }
    : { set: true, mode: answer.mode };
};

/** The status bar reads the session this often; the interval pauses while the tab is hidden. */
export const LETIBOT_STATUS_POLL_MS = 15_000;

/** How often a chat that is in sight says so again, so the daemon's grace never lapses on a person
 *  who is watching and simply has not typed. */
export const LETIBOT_VISIBILITY_PING_MS = 60_000;

/**
 * Report whether this chat's page is in front of a person. A ping owns no cache and no retry: the
 * next visibility event, the next focus, or the 60 s refresh sends it again, so a failed one is
 * dropped here rather than queued.
 */
export const setLetibotVisibility = (
  payload: LetibotVisibilityPayload,
): Promise<LetibotVisibilityResponse> => request.post(letibotVisibilityUrl(), payload);

const sessionQuery = (endpoint: string, model: string, enabled: boolean) => ({
  enabled: enabled && endpoint !== '' && model !== '',
  staleTime: 0,
  retry: false,
});

/** The LLMs the session can run and the one it runs now, for the header's model chip. */
export const useLetibotModelsQuery = (endpoint: string, model: string, enabled = true) =>
  useQuery<LetibotModelsResponse>(
    letibotModelsKey(endpoint, model),
    () => fetchLetibotModels(endpoint, model),
    { ...sessionQuery(endpoint, model, enabled), refetchOnWindowFocus: true, staleTime: 30_000 },
  );

/** The permission points and where the session stands, for the header's mode chip. */
export const useLetibotModesQuery = (endpoint: string, model: string, enabled = true) =>
  useQuery<LetibotModesResponse>(
    letibotModesKey(endpoint, model),
    () => fetchLetibotModes(endpoint, model),
    { ...sessionQuery(endpoint, model, enabled), refetchOnWindowFocus: true, staleTime: 30_000 },
  );

/** What the session is doing and its latest notice, polled while the chat is on screen: the status
 *  bar and the notice banner share the one read. */
export const useLetibotStatusQuery = (endpoint: string, model: string, enabled = true) =>
  useQuery<LetibotStatusResponse>(
    letibotStatusKey(endpoint, model),
    () => fetchLetibotStatus(endpoint, model),
    {
      ...sessionQuery(endpoint, model, enabled),
      refetchInterval: LETIBOT_STATUS_POLL_MS,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: true,
    },
  );

/** Switches the session's LLM. A switch that waits for the turn end leaves the chip on the LLM
 *  that is still running: the session reads its own `current` back from head-api. */
export const useSwitchLetibotModelMutation = (endpoint: string, model: string) => {
  const queryClient = useQueryClient();
  return useMutation(switchLetibotModel, {
    onSuccess: (answer) => {
      if (answer.applies !== 'now') {
        void queryClient.invalidateQueries(letibotModelsKey(endpoint, model));
        return;
      }
      queryClient.setQueryData<LetibotModelsResponse>(letibotModelsKey(endpoint, model), (prev) =>
        prev == null ? prev : { ...prev, current: answer.current },
      );
    },
  });
};

/** Sets the session's mode; what it set is the caller's to remember, see `letibotModeAtom`. */
export const useSetLetibotModeMutation = (endpoint: string, model: string) => {
  const queryClient = useQueryClient();
  return useMutation(setLetibotMode, {
    onSuccess: (outcome) => {
      if (outcome.set) {
        /* The daemon recorded the point: the chip reads its own word back from `GET /modes`. */
        void queryClient.invalidateQueries(letibotModesKey(endpoint, model));
        return;
      }
      /* A consent card is now open: the dock lists it on its next read. */
      void queryClient.invalidateQueries([QueryKeys.letibotCards, endpoint, model]);
      void queryClient.invalidateQueries([QueryKeys.letibotOpenCards]);
    },
  });
};

/**
 * The sentence a refused session call came back with — the daemon's own words, which is what a
 * person needs to act on — and the code when it named one. `window_too_small` is the refusal whose
 * fix is a fold rather than a retry, so the chip says so instead of showing a generic failure.
 */
export type LetibotRefusalRow = {
  sentence: string;
  code: string;
  resident: number;
  window: number;
};

export const letibotRefusal = (error: unknown, fallback: string): LetibotRefusalRow => {
  const data = (error as { response?: { data?: Record<string, unknown> } })?.response?.data;
  const sentence = typeof data?.error === 'string' ? (data.error as string).trim() : '';
  const code = typeof data?.code === 'string' ? (data.code as string).trim() : '';
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return {
    sentence: sentence !== '' ? sentence : fallback,
    code,
    resident: count(data?.resident),
    window: count(data?.window),
  };
};
