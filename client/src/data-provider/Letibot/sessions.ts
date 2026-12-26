import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';
import type { TConversation } from 'librechat-data-provider';
import { refreshEndpointModels } from '~/data-provider/Endpoints/refreshModels';

/** One letibot session, exactly as head-api's `GET /v1/sessions` serves it. */
export type LetibotSessionState = 'running' | 'asking' | 'idle' | 'stopped';

export type LetibotSession = {
  id: string;
  title: string;
  model_id: string;
  llm: string;
  workspace: string;
  /** `local`, or a machine name the head knows. */
  host: string;
  state: LetibotSessionState;
  live: boolean;
  remote_control: boolean;
  last_activity_ms: number;
  open_cards: number;
  /** The session's project: a registry name or its folder's label. Newer heads only. */
  project?: string;
  /** Another live process holds the session, so a wake would be refused. Absent on an old proxy. */
  held?: LetibotSessionHold | null;
};

/** The claim on a held session: the box it names, the holding daemon's folder when known. */
export type LetibotSessionHold = {
  box: string;
  head: string | null;
  pid: number;
  since_ms: number;
};

export type LetibotSessionsResponse = { sessions: LetibotSession[] };

/** Kept out of the shared QueryKeys enum so this panel needs no data-provider build. */
export const letibotSessionsKey = (endpoint: string) => ['letibotSessions', endpoint];

export const letibotSessionsUrl = (endpoint: string): string =>
  `${apiBaseUrl()}/api/letibot/sessions?endpoint=${encodeURIComponent(endpoint)}`;

export const letibotWakeUrl = (sessionId: string): string =>
  `${apiBaseUrl()}/api/letibot/sessions/${encodeURIComponent(sessionId)}/wake`;

export const fetchLetibotSessions = (endpoint: string): Promise<LetibotSessionsResponse> =>
  request.get(letibotSessionsUrl(endpoint));
/** The route answers a refusal with `{error: {code}}`; the panel says something different per code. */
export const letibotErrorCode = (error: unknown): string => {
  const response = (error as { response?: { data?: { error?: { code?: string } } } })?.response;
  const code = response?.data?.error?.code;
  return typeof code === 'string' ? code : 'unknown';
};

/** Wakes one session and answers with the row as head-api now sees it. */
export const wakeLetibotSession = async (
  endpoint: string,
  sessionId: string,
  model?: string,
): Promise<LetibotSession> => {
  const response: { session: LetibotSession } = await request.post(letibotWakeUrl(sessionId), {
    endpoint,
    ...(model != null && model !== '' ? { model } : {}),
  });
  return response.session;
};

export const letibotSessionConversationUrl = (endpoint: string, session: LetibotSession): string =>
  `${apiBaseUrl()}/api/letibot/sessions/${encodeURIComponent(session.id)}/conversation` +
  `?endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(session.model_id)}`;

/** The user's newest chat with this session, or null when there is none yet. */
export const fetchLetibotSessionConversation = async (
  endpoint: string,
  session: LetibotSession,
): Promise<TConversation | null> => {
  const response: { conversation: TConversation | null } = await request.get(
    letibotSessionConversationUrl(endpoint, session),
  );
  return response?.conversation ?? null;
};

/** The user's sessions on one head, newest activity first. */
export const useLetibotSessionsQuery = (endpoint: string) =>
  useQuery<LetibotSessionsResponse>(
    letibotSessionsKey(endpoint),
    () => fetchLetibotSessions(endpoint),
    {
      enabled: endpoint !== '',
      staleTime: 0,
      refetchOnWindowFocus: true,
      retry: false,
    },
  );

/**
 * Wakes a session. A woken session starts offering its model, so the endpoint's model list is
 * refreshed with the list this panel showed: the chat must be able to pick it up without a reload.
 */
export const useWakeLetibotSessionMutation = (endpoint: string) => {
  const queryClient = useQueryClient();
  return useMutation<LetibotSession, unknown, { sessionId: string; model?: string }>(
    ({ sessionId, model }) => wakeLetibotSession(endpoint, sessionId, model),
    {
      onSuccess: () => {
        void queryClient.invalidateQueries(letibotSessionsKey(endpoint));
        void refreshEndpointModels(queryClient, endpoint);
      },
    },
  );
};
