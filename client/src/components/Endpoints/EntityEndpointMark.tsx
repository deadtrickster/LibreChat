import { Sparkles } from '@librechat/client';
import { EModelEndpoint } from 'librechat-data-provider';
import LetichatMark from '~/components/Brand/LetichatMark';

export function isEntityEndpoint(endpoint?: string | null): boolean {
  return endpoint === EModelEndpoint.agents;
}

export function EntityEndpointMark({
  endpoint,
  className = 'icon-md shrink-0',
}: {
  endpoint?: string | null;
  className?: string;
}) {
  if (endpoint === EModelEndpoint.agents) {
    return <LetichatMark className={className} aria-hidden="true" />;
  }

  return null;
}
