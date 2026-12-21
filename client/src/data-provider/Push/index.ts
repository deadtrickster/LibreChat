import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MutationKeys, QueryKeys, dataService } from 'librechat-data-provider';
import type {
  TPushPrefs,
  TPushResult,
  TPushSubscriptionBody,
  TPushOk,
} from 'librechat-data-provider';
import type { UseMutationResult } from '@tanstack/react-query';

/** The kinds a user turned off. Shared by every device of the account. */
export { usePushPrefsQuery } from 'librechat-data-provider/react-query';

/** Stores this device's subscription; the endpoint is its push credential. */
export const useSubscribePushMutation = (): UseMutationResult<
  TPushOk,
  unknown,
  TPushSubscriptionBody
> =>
  useMutation((subscription: TPushSubscriptionBody) => dataService.subscribePush(subscription), {
    mutationKey: [MutationKeys.subscribePush],
  });

export const useUnsubscribePushMutation = (): UseMutationResult<
  TPushOk,
  unknown,
  { endpoint: string }
> =>
  useMutation(({ endpoint }) => dataService.unsubscribePush(endpoint), {
    mutationKey: [MutationKeys.unsubscribePush],
  });

export const useTestPushMutation = (): UseMutationResult<TPushResult, unknown, void> =>
  useMutation(() => dataService.testPush(), { mutationKey: [MutationKeys.testPush] });

export const useSetPushPrefsMutation = (): UseMutationResult<
  TPushPrefs,
  unknown,
  Partial<TPushPrefs>
> => {
  const queryClient = useQueryClient();
  return useMutation((prefs: Partial<TPushPrefs>) => dataService.setPushPrefs(prefs), {
    mutationKey: [MutationKeys.updatePushPrefs],
    onSuccess: (saved) => {
      queryClient.setQueryData([QueryKeys.pushPrefs], saved);
    },
  });
};
