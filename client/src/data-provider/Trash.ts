import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { dataService, QueryKeys } from 'librechat-data-provider';
import type { QueryClient, UseMutationResult, UseQueryResult } from '@tanstack/react-query';
import type * as t from 'librechat-data-provider';

export const TRASH_QUERY_KEY = 'conversationTrash';
/** The server's limit on ids per restore or delete call. */
const TRASH_BATCH = 500;

const batches = (ids: string[]): string[][] => {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += TRASH_BATCH) {
    out.push(ids.slice(i, i + TRASH_BATCH));
  }
  return out;
};

/** Every list a trashed or restored chat can appear in. */
export function invalidateConversationLists(queryClient: QueryClient) {
  queryClient.invalidateQueries([TRASH_QUERY_KEY]);
  queryClient.invalidateQueries({
    queryKey: [QueryKeys.allConversations],
    refetchPage: () => true,
  });
  queryClient.invalidateQueries({
    queryKey: [QueryKeys.archivedConversations],
    refetchPage: () => true,
  });
  queryClient.invalidateQueries([QueryKeys.pinnedConversations]);
  queryClient.invalidateQueries([QueryKeys.projectConversations]);
  queryClient.invalidateQueries([QueryKeys.projects]);
}

export const useConversationTrashQuery = (
  enabled = true,
): UseQueryResult<t.TConversationTrashResponse> =>
  useQuery([TRASH_QUERY_KEY], () => dataService.getConversationTrash(), {
    enabled,
    refetchOnWindowFocus: false,
  });

export const useRestoreConversationsMutation = (): UseMutationResult<
  t.TRestoreConversationsResponse,
  unknown,
  string[]
> => {
  const queryClient = useQueryClient();
  return useMutation(
    async (ids: string[]) => {
      let restoredCount = 0;
      const conversationIds: string[] = [];
      for (const batch of batches(ids)) {
        const result = await dataService.restoreTrashedConversations(batch);
        restoredCount += result.restoredCount;
        conversationIds.push(...result.conversationIds);
      }
      return { restoredCount, conversationIds };
    },
    { onSettled: () => invalidateConversationLists(queryClient) },
  );
};

export const useDeleteTrashedConversationsMutation = (): UseMutationResult<
  t.TDeleteTrashedConversationsResponse,
  unknown,
  string[]
> => {
  const queryClient = useQueryClient();
  return useMutation(
    async (ids: string[]) => {
      let deletedCount = 0;
      const conversationIds: string[] = [];
      for (const batch of batches(ids)) {
        const result = await dataService.deleteTrashedConversations(batch);
        deletedCount += result.deletedCount;
        conversationIds.push(...result.conversationIds);
      }
      return { deletedCount, conversationIds };
    },
    { onSettled: () => queryClient.invalidateQueries([TRASH_QUERY_KEY]) },
  );
};

export const useEmptyTrashMutation = (): UseMutationResult<
  t.TDeleteTrashedConversationsResponse,
  unknown,
  void
> => {
  const queryClient = useQueryClient();
  return useMutation(() => dataService.emptyConversationTrash(), {
    onSettled: () => queryClient.invalidateQueries([TRASH_QUERY_KEY]),
  });
};
