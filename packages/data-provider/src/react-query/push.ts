import { useQuery } from '@tanstack/react-query';
import type { UseQueryOptions } from '@tanstack/react-query';
import type * as push from '../push';
import * as dataService from '../data-service';
import { QueryKeys } from '../keys';

export const usePushPrefsQuery = (
  config?: UseQueryOptions<push.TPushPrefs>,
): ReturnType<typeof useQuery<push.TPushPrefs>> =>
  useQuery<push.TPushPrefs>([QueryKeys.pushPrefs], () => dataService.getPushPrefs(), {
    refetchOnWindowFocus: false,
    ...config,
  });
