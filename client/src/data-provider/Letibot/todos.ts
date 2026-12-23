import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, request } from 'librechat-data-provider';
import type {
  LetibotTodo,
  LetibotTodoPayload,
  LetibotTodoStatus,
  LetibotTodoWriteResponse,
  LetibotTodosResponse,
} from 'librechat-data-provider';
import { verbRefusal } from './verbs';
import type { LetibotVerbRefusal } from './verbs';

/**
 * The fork's board routes for a letibot chat: the session's rows read, an operator row added, an
 * operator row moved. Every write carries the user's own stored key server-side and answers 202
 * (the frame is queued; the read-back is `GET …/todos`), so a write is drawn at once and rolled
 * back if head-api refuses it.
 */
export const letibotTodosUrl = (endpoint: string, model: string): string =>
  `${apiBaseUrl()}/api/letibot/todos?endpoint=${encodeURIComponent(endpoint)}&model=${encodeURIComponent(
    model,
  )}`;

export const letibotTodosKey = (endpoint: string, model: string) => [
  QueryKeys.letibotTodos,
  endpoint,
  model,
];

export const fetchLetibotTodos = (endpoint: string, model: string): Promise<LetibotTodosResponse> =>
  request.get(letibotTodosUrl(endpoint, model));

export type LetibotTodoRefusal = LetibotVerbRefusal;

/** The route's `{ error: { code, message } }`: `not_yours`, `no_row`, `already_there`, `no_content`. */
export const todoRefusal = verbRefusal;

/** Only the operator's own rows are writable from a chat; head-api refuses any other with `not_yours`. */
export const todoIsWritable = (todo: Pick<LetibotTodo, 'by'>): boolean => todo.by === 'operator';

/** The board is re-read this often while its tab is on screen. */
export const LETIBOT_TODOS_POLL_MS = 15_000;

const todosOptions = (endpoint: string, model: string, enabled: boolean) => ({
  queryFn: () => fetchLetibotTodos(endpoint, model),
  enabled: enabled && endpoint !== '' && model !== '',
  retry: false,
  staleTime: 0,
  refetchInterval: LETIBOT_TODOS_POLL_MS,
  refetchIntervalInBackground: false,
});

/** The session's board, every row with its status, its author and the edges it waits on. */
export const useLetibotTodosQuery = (endpoint: string, model: string, enabled = true) =>
  useQuery<LetibotTodosResponse>(
    letibotTodosKey(endpoint, model),
    todosOptions(endpoint, model, enabled),
  );

/** The row a write will land as, drawn before the daemon has taken the frame. */
const optimisticRow = (content: string, status: LetibotTodoStatus): LetibotTodo => ({
  content,
  status,
  by: 'operator',
  needs: [],
});

const withRow = (todos: LetibotTodo[], row: LetibotTodo): LetibotTodo[] => {
  const rest = todos.filter((todo) => todo.content !== row.content);
  return [...rest, row];
};

const rowMoved = (
  todos: LetibotTodo[],
  content: string,
  status: LetibotTodoStatus,
): LetibotTodo[] => todos.map((todo) => (todo.content === content ? { ...todo, status } : todo));

/** The board as a write leaves it for the read-back: the row is there, and the next read confirms it. */
const settleWrite = (
  previous: LetibotTodosResponse | undefined,
  row: LetibotTodo,
): LetibotTodosResponse => ({
  todos: withRow(previous?.todos ?? [], row),
});

/** Add a row to the operator's half of the board, drawn at once and rolled back on a refusal. */
export const useAddLetibotTodoMutation = (endpoint: string, model: string) => {
  const queryClient = useQueryClient();
  return useMutation(
    (payload: Omit<LetibotTodoPayload, 'endpoint' | 'model'>): Promise<LetibotTodoWriteResponse> =>
      request.post(`${apiBaseUrl()}/api/letibot/todos`, { ...payload, endpoint, model }),
    {
      onMutate: async (payload) => {
        await queryClient.cancelQueries(letibotTodosKey(endpoint, model));
        const previous = queryClient.getQueryData<LetibotTodosResponse>(
          letibotTodosKey(endpoint, model),
        );
        const row = optimisticRow(payload.content, payload.status ?? 'pending');
        queryClient.setQueryData<LetibotTodosResponse>(letibotTodosKey(endpoint, model), (old) =>
          settleWrite(old, row),
        );
        return { previous };
      },
      onError: (_error, _variables, context) => {
        queryClient.setQueryData(letibotTodosKey(endpoint, model), context?.previous);
      },
      onSuccess: (written) => {
        /* The daemon took the frame: the row it answered replaces the one drawn ahead of it, and a
         * refetch reads the board as the daemon holds it. */
        (queryClient.setQueryData<LetibotTodosResponse>(letibotTodosKey(endpoint, model), (old) =>
          settleWrite(old, {
            content: written.content,
            status: written.status,
            by: written.by,
            needs: [],
          }),
        ),
          void queryClient.invalidateQueries(letibotTodosKey(endpoint, model)));
      },
    },
  );
};

/** Move the state of one operator row, drawn at once and rolled back on a refusal (`not_yours`). */
export const useMoveLetibotTodoMutation = (endpoint: string, model: string) => {
  const queryClient = useQueryClient();
  return useMutation(
    (payload: Omit<LetibotTodoPayload, 'endpoint' | 'model'>): Promise<LetibotTodoWriteResponse> =>
      request.patch(`${apiBaseUrl()}/api/letibot/todos`, { ...payload, endpoint, model }),
    {
      onMutate: async (payload) => {
        await queryClient.cancelQueries(letibotTodosKey(endpoint, model));
        const previous = queryClient.getQueryData<LetibotTodosResponse>(
          letibotTodosKey(endpoint, model),
        );
        const status = payload.status ?? 'completed';
        queryClient.setQueryData<LetibotTodosResponse>(letibotTodosKey(endpoint, model), (old) => ({
          todos: rowMoved(old?.todos ?? [], payload.content, status),
        }));
        return { previous };
      },
      onError: (_error, _variables, context) => {
        queryClient.setQueryData(letibotTodosKey(endpoint, model), context?.previous);
      },
      onSuccess: () => {
        void queryClient.invalidateQueries(letibotTodosKey(endpoint, model));
      },
    },
  );
};
