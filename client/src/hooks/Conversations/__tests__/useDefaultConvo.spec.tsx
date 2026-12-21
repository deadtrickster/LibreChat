import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { TConversation, TPreset } from 'librechat-data-provider';
import useDefaultConvo from '../useDefaultConvo';

jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({
    data: { agents: { order: 0 }, Mock: { type: 'custom', order: 1 } },
  }),
}));

const wrapper = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
};

describe('useDefaultConvo', () => {
  it('keeps the fields that make the chat shared when a selection replaces the model', () => {
    const { result } = renderHook(() => useDefaultConvo(), { wrapper: wrapper() });
    const convo = result.current({
      conversation: {
        conversationId: 'c1',
        endpoint: 'agents',
        agent_id: 'agent_a',
        spec: 'mock-assistant',
        collabOwner: 'owner-1',
        collabReplies: 'mentions',
        title: 'Shared chat',
      } as TConversation,
      preset: { endpoint: 'agents', agent_id: 'agent_b', spec: 'mock-helper' } as TPreset,
      cleanOutput: true,
    });

    expect(convo).toMatchObject({
      conversationId: 'c1',
      endpoint: 'agents',
      collabOwner: 'owner-1',
      collabReplies: 'mentions',
    });
  });
});
