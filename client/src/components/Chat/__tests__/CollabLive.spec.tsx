import React from 'react';
import { useForm } from 'react-hook-form';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TSocialMember } from 'librechat-data-provider';
import type { dataService } from 'librechat-data-provider';
import type { ChatFormValues } from '~/common';
import CollabLive from '../Collab/CollabLive';

jest.mock('../../../../../packages/data-provider/src/data-service', () => ({
  ...jest.requireActual('../../../../../packages/data-provider/src/data-service'),
  getSocialEnabled: jest.fn(),
  getConversationMembers: jest.fn(),
  sendConversationTyping: jest.fn(),
}));
const mockGetConversationPersonas = jest.fn();
jest.mock('../../../../../packages/data-provider/src/personas', () => ({
  ...jest.requireActual('../../../../../packages/data-provider/src/personas'),
  getConversationPersonas: (...args: unknown[]) => mockGetConversationPersonas(...args),
}));
jest.mock('~/hooks/Collab/useCollabEvents', () => ({
  __esModule: true,
  default: () => [{ kind: 'user', id: 'u-anna', name: 'Anna' }],
}));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../packages/data-provider/src/data-service'),
);

/**
 * The real app renders this in the composer band, where there is no react-hook-form provider
 * (LibreChat's ChatFormProvider is its own context); the composer's control is passed in.
 */
function Harness({ shared = true, endpoint }: { shared?: boolean; endpoint?: string }) {
  const methods = useForm<ChatFormValues>({ defaultValues: { text: '' } });
  return (
    <CollabLive conversationId="c1" shared={shared} endpoint={endpoint} control={methods.control} />
  );
}

const renderLive = (shared = true, endpoint?: string) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Harness shared={shared} endpoint={endpoint} />
    </QueryClientProvider>,
  );
};

const MEMBERS: TSocialMember[] = [
  { userId: 'me', name: 'Me', role: 'owner' },
  { userId: 'u-anna', name: 'Anna', role: 'member' },
];

beforeEach(() => {
  jest.clearAllMocks();
  api.getSocialEnabled.mockResolvedValue({ enabled: true });
  api.getConversationMembers.mockResolvedValue(MEMBERS);
  mockGetConversationPersonas.mockResolvedValue([]);
  api.sendConversationTyping.mockResolvedValue(undefined);
});

describe('CollabLive in the composer band', () => {
  it('renders who is typing of a shared chat without a form provider', async () => {
    renderLive();
    expect(await screen.findByTestId('collab-typing')).toHaveTextContent('Anna');
  });

  it('renders nothing while the chat has nobody else in it', async () => {
    api.getConversationMembers.mockResolvedValue([MEMBERS[0]]);
    const { container } = renderLive(false);
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('follows a chat that has a persona live even with nobody else in it', async () => {
    api.getConversationMembers.mockResolvedValue([MEMBERS[0]]);
    mockGetConversationPersonas.mockResolvedValue([
      { personaId: 'p-vega', name: 'Vega', owner: 'me' } as never,
    ]);
    renderLive(false);
    expect(await screen.findByTestId('collab-typing')).toHaveTextContent('Anna');
  });

  it('follows a letibot chat live even with the social graph off', async () => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
    api.getConversationMembers.mockResolvedValue([MEMBERS[0]]);
    renderLive(false, 'letibot');
    expect(await screen.findByTestId('collab-typing')).toHaveTextContent('Anna');
    expect(api.getConversationMembers).not.toHaveBeenCalled();
  });
});
