import { request } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LetichatThemeChoice } from './registry';

export type ThemeAnswer = {
  choice: LetichatThemeChoice;
  roleDefault: string | null;
  choices: string[];
};

const URL = '/api/letichat/themes';
export const THEME_QUERY_KEY = ['letichatTheme'] as const;

export const fetchTheme = (): Promise<ThemeAnswer> => request.get(URL);
export const saveTheme = (choice: LetichatThemeChoice): Promise<ThemeAnswer> =>
  request.put(URL, { choice });

/** The signed-in user's look; `enabled` waits for a user, so a signed-out page asks nothing. */
export function useThemeQuery(enabled: boolean) {
  return useQuery(THEME_QUERY_KEY, fetchTheme, {
    enabled,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}

export function useSaveThemeMutation() {
  const queryClient = useQueryClient();
  return useMutation(saveTheme, {
    onMutate: async (choice) => {
      await queryClient.cancelQueries(THEME_QUERY_KEY);
      const previous = queryClient.getQueryData<ThemeAnswer>(THEME_QUERY_KEY);
      if (previous) {
        queryClient.setQueryData<ThemeAnswer>(THEME_QUERY_KEY, { ...previous, choice });
      }
      return { previous };
    },
    onError: (_error, _choice, context) => {
      if (context?.previous) {
        queryClient.setQueryData(THEME_QUERY_KEY, context.previous);
      }
    },
    onSuccess: (answer) => queryClient.setQueryData(THEME_QUERY_KEY, answer),
  });
}
