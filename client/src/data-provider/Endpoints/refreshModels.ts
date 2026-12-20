import { QueryKeys, dataService } from 'librechat-data-provider';
import type { QueryClient } from '@tanstack/react-query';

/**
 * Asks for the endpoint's model list again, even when its query is fresh: a list that changes
 * upstream (models exposed, renamed or removed) has to be offered without a page reload.
 * When no query exists for the endpoint yet, one is started for its next observer to share.
 */
export function refreshEndpointModels(queryClient: QueryClient, endpoint: string): Promise<void> {
  if (!endpoint) {
    return Promise.resolve();
  }
  const queryKey = [QueryKeys.models, endpoint];
  const query = queryClient.getQueryCache().find(queryKey);
  if (query != null) {
    return query.fetch().then(() => undefined);
  }
  return queryClient
    .prefetchQuery(queryKey, () => dataService.getModels(endpoint))
    .then(() => undefined);
}
