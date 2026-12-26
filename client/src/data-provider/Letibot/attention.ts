/**
 * The "waiting on me" list, the schedule each signal kind follows, and the morning digest. Every
 * call carries the user's own stored letibot key server-side.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';

export type LetibotAttentionItem = {
  kind: string;
  id: string;
  since_ms: number;
  title: string;
  body: string;
  answer: string;
  session?: string;
  model?: string;
  from?: string;
  seq?: number;
  room?: string;
  author?: string;
  to?: string;
  seat?: string;
  seat_id?: string;
  options?: string[];
  code?: string;
  card?: Record<string, unknown>;
};

/** One question the digest kept: the question first, who asks, and the row it sits on. */
export type LetibotDigestWaiting = {
  id: string;
  kind: string;
  question: string;
  source: string;
  context: string;
  since_ms: number;
  options: string[];
};

export type LetibotDigestLine = { text: string; count: number; detail: string };

export type LetibotDigestSections = {
  waiting: LetibotDigestWaiting[];
  failed: LetibotDigestLine[];
  done: LetibotDigestLine[];
  decisions: LetibotDigestLine[];
  also: LetibotDigestLine[];
  messages: { dm: number; peers: string[]; rooms: Array<{ room: string; count: number }> };
};

export type LetibotDigest = {
  id: string;
  title: string;
  text: string;
  created: number;
  counts?: Record<string, number>;
  /** Absent on a digest written before sections were kept: the card then draws `text`. */
  sections?: LetibotDigestSections | null;
};

export type LetibotAttentionResponse = {
  items: LetibotAttentionItem[];
  errors: { source: string; session?: string; why: string }[];
  box: string;
  as_of_ms: number;
  digest: LetibotDigest | null;
};

export const SIGNAL_KINDS = [
  'card',
  'ask',
  'done',
  'failed',
  'notice',
  'mention',
  'reminder',
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];
export const SIGNAL_MODES = ['realtime', 'digest', 'off'] as const;
export type SignalMode = (typeof SIGNAL_MODES)[number];

export type SignalPrefs = {
  kinds: Record<SignalKind, SignalMode>;
  quiet: { on: boolean; start: string; end: string };
  digest: { on: boolean; at: string };
  tz: string;
};

/** How often the list is read again while nothing pushes. */
export const ATTENTION_POLL_MS = 30_000;

export const letibotAttentionKey = (endpoint: string) => ['letibotAttention', endpoint];
export const letibotSignalPrefsKey = (endpoint: string) => ['letibotSignalPrefs', endpoint];

const base = () => `${apiBaseUrl()}/api/letibot`;
const withEndpoint = (path: string, endpoint: string) =>
  `${base()}${path}?endpoint=${encodeURIComponent(endpoint)}`;

export async function fetchLetibotAttention(endpoint: string): Promise<LetibotAttentionResponse> {
  const response: Partial<LetibotAttentionResponse> = await request.get(
    withEndpoint('/attention', endpoint),
  );
  return {
    items: response?.items ?? [],
    errors: response?.errors ?? [],
    box: response?.box ?? '',
    as_of_ms: response?.as_of_ms ?? 0,
    digest: response?.digest ?? null,
  };
}

/** Everything waiting on the operator; the route also tells the signal watcher to follow this head. */
export function useLetibotAttentionQuery(
  endpoint: string | null | undefined,
  options: { enabled?: boolean } = {},
) {
  return useQuery({
    queryKey: letibotAttentionKey(endpoint ?? ''),
    queryFn: () => fetchLetibotAttention(endpoint as string),
    enabled: Boolean(endpoint) && options.enabled !== false,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: ATTENTION_POLL_MS,
  });
}

export function useDismissLetibotDigestMutation(endpoint: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => request.post(`${base()}/digest/dismiss`, { endpoint, id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: letibotAttentionKey(endpoint) });
    },
  });
}

export function useLetibotSignalPrefsQuery(endpoint: string | null | undefined) {
  return useQuery<SignalPrefs>({
    queryKey: letibotSignalPrefsKey(endpoint ?? ''),
    queryFn: () => request.get(withEndpoint('/signals/prefs', endpoint as string)),
    enabled: Boolean(endpoint),
    retry: false,
  });
}

export function useSetLetibotSignalPrefsMutation(endpoint: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (prefs: Partial<SignalPrefs>): Promise<SignalPrefs> =>
      request.post(`${base()}/signals/prefs`, { endpoint, prefs }),
    onSuccess: (saved) => {
      queryClient.setQueryData(letibotSignalPrefsKey(endpoint), saved);
    },
  });
}

/** Build and send a digest now, whatever the clock says. */
export function useSendLetibotDigestMutation(endpoint: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (): Promise<{ digest: LetibotDigest | null }> =>
      request.post(`${base()}/digest/now`, { endpoint }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: letibotAttentionKey(endpoint) });
    },
  });
}
