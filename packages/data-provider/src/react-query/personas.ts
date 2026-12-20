import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  UseQueryOptions,
  UseMutationResult,
  QueryObserverResult,
} from '@tanstack/react-query';
import * as api from '../personas';
import type { TPersona, TPersonaSpec, TPersonaCreated, TPersonaFloorSettings } from '../personas';

const K = api.PersonaQueryKeys;

export const usePersonasEnabledQuery = (
  config?: UseQueryOptions<{ enabled: boolean }>,
): QueryObserverResult<{ enabled: boolean }> =>
  useQuery<{ enabled: boolean }>([K.enabled], () => api.getPersonasEnabled(), {
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    retry: false,
    ...config,
  });

export const usePersonasQuery = (
  config?: UseQueryOptions<TPersona[]>,
): QueryObserverResult<TPersona[]> =>
  useQuery<TPersona[]>([K.personas], () => api.listPersonas(), config);

export const useConversationPersonasQuery = (
  conversationId: string | null | undefined,
  config?: UseQueryOptions<TPersona[]>,
): QueryObserverResult<TPersona[]> =>
  useQuery<TPersona[]>(
    [K.conversationPersonas, conversationId],
    () => api.getConversationPersonas(conversationId as string),
    { enabled: !!conversationId, retry: false, refetchOnWindowFocus: false, ...config },
  );

export const usePersonaFloorQuery = (
  conversationId: string | null | undefined,
  config?: UseQueryOptions<TPersonaFloorSettings>,
): QueryObserverResult<TPersonaFloorSettings> =>
  useQuery<TPersonaFloorSettings>(
    [K.floor, conversationId],
    () => api.getPersonaFloor(conversationId as string),
    { enabled: !!conversationId, retry: false, ...config },
  );

export const useCreatePersonaMutation = (): UseMutationResult<
  TPersonaCreated,
  unknown,
  TPersonaSpec
> => {
  const queryClient = useQueryClient();
  return useMutation((spec: TPersonaSpec) => api.createPersona(spec), {
    onSuccess: () => queryClient.invalidateQueries([K.personas]),
  });
};

export const useUpdatePersonaMutation = (): UseMutationResult<
  TPersona,
  unknown,
  { personaId: string; spec: Partial<TPersonaSpec> }
> => {
  const queryClient = useQueryClient();
  return useMutation(({ personaId, spec }) => api.updatePersona(personaId, spec), {
    onSuccess: () => {
      queryClient.invalidateQueries([K.personas]);
      queryClient.invalidateQueries([K.conversationPersonas]);
    },
  });
};

export const useDeletePersonaMutation = (): UseMutationResult<
  { personaId: string },
  unknown,
  string
> => {
  const queryClient = useQueryClient();
  return useMutation((personaId: string) => api.deletePersona(personaId), {
    onSuccess: () => {
      queryClient.invalidateQueries([K.personas]);
      queryClient.invalidateQueries([K.conversationPersonas]);
    },
  });
};

export const useAddConversationPersonaMutation = (
  conversationId: string,
): UseMutationResult<TPersona, unknown, string> => {
  const queryClient = useQueryClient();
  return useMutation((personaId: string) => api.addConversationPersona(conversationId, personaId), {
    onSuccess: () => queryClient.invalidateQueries([K.conversationPersonas, conversationId]),
  });
};

export const useRemoveConversationPersonaMutation = (
  conversationId: string,
): UseMutationResult<{ personaId: string }, unknown, string> => {
  const queryClient = useQueryClient();
  return useMutation(
    (personaId: string) => api.removeConversationPersona(conversationId, personaId),
    { onSuccess: () => queryClient.invalidateQueries([K.conversationPersonas, conversationId]) },
  );
};

export const useUpdatePersonaFloorMutation = (
  conversationId: string,
): UseMutationResult<TPersonaFloorSettings, unknown, Partial<TPersonaFloorSettings>> => {
  const queryClient = useQueryClient();
  return useMutation((patch) => api.updatePersonaFloor(conversationId, patch), {
    onSuccess: (data) => queryClient.setQueryData([K.floor, conversationId], data),
  });
};
