import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  UseQueryOptions,
  UseMutationResult,
  QueryObserverResult,
} from '@tanstack/react-query';
import type * as so from '../types/social';
import * as dataService from '../data-service';
import { QueryKeys, MutationKeys } from '../keys';

export const useSocialEnabledQuery = (
  config?: UseQueryOptions<so.TSocialEnabled>,
): QueryObserverResult<so.TSocialEnabled> =>
  useQuery<so.TSocialEnabled>([QueryKeys.socialEnabled], () => dataService.getSocialEnabled(), {
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    ...config,
  });

export const useContactsQuery = (
  config?: UseQueryOptions<so.TSocialContact[]>,
): QueryObserverResult<so.TSocialContact[]> =>
  useQuery<so.TSocialContact[]>(
    [QueryKeys.socialContacts],
    () => dataService.getContacts(),
    config,
  );

export const useContactRequestsQuery = (
  config?: UseQueryOptions<so.TSocialContactRequests>,
): QueryObserverResult<so.TSocialContactRequests> =>
  useQuery<so.TSocialContactRequests>(
    [QueryKeys.socialContactRequests],
    () => dataService.getContactRequests(),
    config,
  );

export const useSocialGroupsQuery = (
  config?: UseQueryOptions<so.TSocialGroup[]>,
): QueryObserverResult<so.TSocialGroup[]> =>
  useQuery<so.TSocialGroup[]>(
    [QueryKeys.socialGroups],
    () => dataService.getSocialGroups(),
    config,
  );

export const useConversationMembersQuery = (
  conversationId: string,
  config?: UseQueryOptions<so.TSocialMember[]>,
): QueryObserverResult<so.TSocialMember[]> =>
  useQuery<so.TSocialMember[]>(
    [QueryKeys.socialConversationMembers, conversationId],
    () => dataService.getConversationMembers(conversationId),
    { enabled: !!conversationId, ...config },
  );

export const useSharedConversationsQuery = (
  config?: UseQueryOptions<so.TSocialSharedConversation[]>,
): QueryObserverResult<so.TSocialSharedConversation[]> =>
  useQuery<so.TSocialSharedConversation[]>(
    [QueryKeys.socialSharedConversations],
    () => dataService.getSharedConversations(),
    config,
  );

/* Mutations invalidate the queries they change; callers add their own onSuccess as needed. */
function useSocialMutation<TVars, TData>(
  key: MutationKeys,
  fn: (vars: TVars) => Promise<TData>,
  invalidate: (vars: TVars) => unknown[][],
): UseMutationResult<TData, unknown, TVars> {
  const queryClient = useQueryClient();
  return useMutation<TData, unknown, TVars>([key], fn, {
    onSuccess: (_data, vars) => {
      for (const queryKey of invalidate(vars)) {
        queryClient.invalidateQueries(queryKey);
      }
    },
  });
}

export const useRequestContactMutation = () =>
  useSocialMutation(MutationKeys.socialRequestContact, dataService.requestContact, () => [
    [QueryKeys.socialContactRequests],
  ]);

export const useRespondContactRequestMutation = () =>
  useSocialMutation(
    MutationKeys.socialRespondContactRequest,
    (vars: { requestId: string; accept: boolean; forKid?: string }) =>
      vars.forKid
        ? dataService.respondContactRequest(vars.requestId, vars.accept, vars.forKid)
        : dataService.respondContactRequest(vars.requestId, vars.accept),
    () => [[QueryKeys.socialContactRequests], [QueryKeys.socialContacts]],
  );

export const useRemoveContactMutation = () =>
  useSocialMutation(MutationKeys.socialRemoveContact, dataService.removeContact, () => [
    [QueryKeys.socialContacts],
    [QueryKeys.socialContactRequests],
    [QueryKeys.socialGroups],
  ]);

export const useCreateSocialGroupMutation = () =>
  useSocialMutation(MutationKeys.socialCreateGroup, dataService.createSocialGroup, () => [
    [QueryKeys.socialGroups],
  ]);

export const useDeleteSocialGroupMutation = () =>
  useSocialMutation(MutationKeys.socialDeleteGroup, dataService.deleteSocialGroup, () => [
    [QueryKeys.socialGroups],
  ]);

export const useAddSocialGroupMemberMutation = () =>
  useSocialMutation(
    MutationKeys.socialAddGroupMember,
    (vars: { groupId: string; userId: string }) =>
      dataService.addSocialGroupMember(vars.groupId, vars.userId),
    () => [[QueryKeys.socialGroups]],
  );

export const useRemoveSocialGroupMemberMutation = () =>
  useSocialMutation(
    MutationKeys.socialRemoveGroupMember,
    (vars: { groupId: string; userId: string }) =>
      dataService.removeSocialGroupMember(vars.groupId, vars.userId),
    () => [[QueryKeys.socialGroups]],
  );

export const useAddConversationMemberMutation = () =>
  useSocialMutation(
    MutationKeys.socialAddConversationMember,
    (vars: { conversationId: string } & so.TSocialAddMemberBody) => {
      const { conversationId, ...body } = vars;
      return dataService.addConversationMember(conversationId, body as so.TSocialAddMemberBody);
    },
    (vars) => [[QueryKeys.socialConversationMembers, vars.conversationId]],
  );

export const useRemoveConversationMemberMutation = () =>
  useSocialMutation(
    MutationKeys.socialRemoveConversationMember,
    (vars: { conversationId: string; userId: string }) =>
      dataService.removeConversationMember(vars.conversationId, vars.userId),
    (vars) => [[QueryKeys.socialConversationMembers, vars.conversationId]],
  );

export const useLeaveConversationMutation = () =>
  useSocialMutation(
    MutationKeys.socialLeaveConversation,
    dataService.leaveConversation,
    (conversationId) => [
      [QueryKeys.socialConversationMembers, conversationId],
      [QueryKeys.socialSharedConversations],
    ],
  );
