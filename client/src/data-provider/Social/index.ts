import { useMutation } from '@tanstack/react-query';
import { dataService } from 'librechat-data-provider';
import { useSocialEnabledQuery } from 'librechat-data-provider/react-query';
import type { UseMutationOptions, UseMutationResult } from '@tanstack/react-query';
import type * as so from 'librechat-data-provider';

/** False while loading and on any failure (the routes answer 404 when the feature is off).
 *  A fresh page's first request can leave before the auth header is set, so one retry
 *  carries the token; every observer of this key then gets the answer. */
export const useSocialEnabled = (): boolean =>
  useSocialEnabledQuery({ retry: 1, retryDelay: 500 }).data?.enabled === true;

/** Any participant of a shared chat changes its shared settings (model, who the AI answers). */
export const useUpdateConversationSettingsMutation = (): UseMutationResult<
  so.TCollabSettingsResponse,
  unknown,
  { conversationId: string } & so.TCollabSettingsPatch
> =>
  useMutation(({ conversationId, ...patch }) =>
    dataService.updateConversationSettings(conversationId, patch),
  );

/** The chat moves onto the deployment's fallback model after its own provider stopped answering. */
export const useSwitchToFallbackMutation = (
  options?: UseMutationOptions<so.TFallbackSwitchResponse, unknown, { conversationId: string }>,
): UseMutationResult<so.TFallbackSwitchResponse, unknown, { conversationId: string }> =>
  useMutation(
    ({ conversationId }) => dataService.switchConversationToFallback(conversationId),
    options,
  );
