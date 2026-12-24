import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { NewReminder, SafetyLevel, SafetyOverrides } from './service';
import {
  cancelReminder,
  createReminder,
  finishReminder,
  getAssistantContext,
  getAssistantMe,
  getKidChat,
  getKidSearches,
  getReminders,
  nameKidAssistant,
  renameAssistant,
  saveAssistantSettings,
  saveKidSettings,
  snoozeReminder,
} from './service';

export const assistantMeKey = ['assistant', 'me'];
export const remindersKey = (owner?: string) => ['assistant', 'reminders', owner ?? 'me'];

/** The person's assistant; absent (an error) when the server has none configured. */
export const useAssistantMeQuery = (enabled = true) =>
  useQuery(assistantMeKey, getAssistantMe, {
    enabled,
    retry: false,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

/** Every reminder list is refreshed by any reminder change. */
const useInvalidateReminders = () => {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries(['assistant', 'reminders']);
};

export const useRemindersQuery = (owner?: string, enabled = true) =>
  useQuery(remindersKey(owner), () => getReminders(owner), {
    enabled,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });

export const useCreateReminderMutation = () => {
  const invalidate = useInvalidateReminders();
  return useMutation((body: NewReminder) => createReminder(body), { onSuccess: invalidate });
};

export const useReminderActionMutation = () => {
  const invalidate = useInvalidateReminders();
  return useMutation(
    ({
      id,
      action,
      minutes,
    }: {
      id: string;
      action: 'snooze' | 'done' | 'cancel' | 'skip';
      minutes?: number;
    }) => {
      if (action === 'snooze') {
        return snoozeReminder(id, minutes);
      }
      if (action === 'done') {
        return finishReminder(id);
      }
      return cancelReminder(id, action === 'cancel');
    },
    { onSuccess: invalidate },
  );
};

export const useRenameAssistantMutation = () => {
  const queryClient = useQueryClient();
  return useMutation((name: string) => renameAssistant(name), {
    onSuccess: () => queryClient.invalidateQueries(assistantMeKey),
  });
};

export const useKidSettingsMutation = (kidId: string) => {
  const queryClient = useQueryClient();
  return useMutation(
    (body: { level?: SafetyLevel; overrides?: SafetyOverrides }) => saveKidSettings(kidId, body),
    { onSuccess: () => queryClient.invalidateQueries(assistantMeKey) },
  );
};

export const useNameKidAssistantMutation = (kidId: string) =>
  useMutation((name: string) => nameKidAssistant(kidId, name));

export const useKidChatQuery = (kidId: string, enabled: boolean) =>
  useQuery(['assistant', 'kid-chat', kidId], () => getKidChat(kidId), { enabled });

export const useKidSearchesQuery = (kidId: string, enabled: boolean) =>
  useQuery(['assistant', 'kid-searches', kidId], () => getKidSearches(kidId), { enabled });

export const assistantContextKey = ['assistant', 'context'];

/** The topic the next turn joins by default, and N; fetched fresh whenever the sheet opens. */
export const useAssistantContextQuery = (enabled = true) =>
  useQuery(assistantContextKey, getAssistantContext, {
    enabled,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

export const useAssistantSettingsMutation = () => {
  const queryClient = useQueryClient();
  return useMutation((newAfterMin: number) => saveAssistantSettings({ newAfterMin }), {
    onSuccess: () => {
      queryClient.invalidateQueries(assistantContextKey);
      queryClient.invalidateQueries(assistantMeKey);
    },
  });
};
