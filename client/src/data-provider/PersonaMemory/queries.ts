import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deletePersonaMemoryFact, getPersonaMemory } from './service';

export const personaMemoryKey = (personaId: string) => ['personaMemory', personaId];

export const usePersonaMemoryQuery = (personaId: string) =>
  useQuery(personaMemoryKey(personaId), () => getPersonaMemory(personaId), {
    enabled: Boolean(personaId),
    refetchOnWindowFocus: false,
  });

export const useDeletePersonaFactMutation = (personaId: string) => {
  const queryClient = useQueryClient();
  return useMutation((factId: string) => deletePersonaMemoryFact(personaId, factId), {
    onSuccess: () => queryClient.invalidateQueries(personaMemoryKey(personaId)),
  });
};
