import { useMutation } from '@tanstack/react-query';
import { dataService } from 'librechat-data-provider';
import { useSocialEnabledQuery } from 'librechat-data-provider/react-query';
import type { UseMutationResult } from '@tanstack/react-query';
import type * as so from 'librechat-data-provider';

/** False while loading and on any failure (the routes answer 404 when the feature is off). */
export const useSocialEnabled = (): boolean =>
  useSocialEnabledQuery({ retry: false }).data?.enabled === true;

/** Any participant of a shared chat changes its shared settings (model, who the AI answers). */
export const useUpdateConversationSettingsMutation = (): UseMutationResult<
  so.TCollabSettingsResponse,
  unknown,
  { conversationId: string } & so.TCollabSettingsPatch
> =>
  useMutation(({ conversationId, ...patch }) =>
    dataService.updateConversationSettings(conversationId, patch),
  );
