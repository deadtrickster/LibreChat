import { useMemo } from 'react';
import { LETIBOT_ENDPOINT, getEndpointField, normalizeEndpointName } from 'librechat-data-provider';
import { useGetEndpointsQuery } from '~/data-provider';

/**
 * The head the sessions panel talks to: the configured letibot endpoint, or a custom endpoint
 * paired as one. Empty means the user has no letibot endpoint, and the panel is not offered. The
 * server leaves the endpoint out for a role without the letibot capability, so that role gets ''.
 */
export default function useLetibotEndpoint(): string {
  const { data: endpointsConfig } = useGetEndpointsQuery();

  return useMemo(() => {
    const names = Object.keys(endpointsConfig ?? {});
    const named = names.find((name) => normalizeEndpointName(name) === LETIBOT_ENDPOINT);
    if (named != null) {
      return named;
    }
    return (
      names.find((name) => getEndpointField(endpointsConfig, name, 'letibotPairing') === true) ?? ''
    );
  }, [endpointsConfig]);
}
