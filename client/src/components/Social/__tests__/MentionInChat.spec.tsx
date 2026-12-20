import React, { useRef } from 'react';
import { ChatContext } from '@librechat/chat/react';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { TPersona, dataService } from 'librechat-data-provider';

jest.mock('../../../../../packages/data-provider/src/data-service');
jest.mock('../../../../../packages/data-provider/src/personas', () => {
  const actual = jest.requireActual('../../../../../packages/data-provider/src/personas');
  return {
    ...actual,
    getPersonasEnabled: jest.fn(),
    listPersonas: jest.fn(),
    getConversationPersonas: jest.fn(),
    getPersonaFloor: jest.fn(),
  };
});
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
  useAuthContext: () => ({ user: { id: 'me' } }),
}));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../packages/data-provider/src/data-service'),
);
const personaApi = jest.mocked(
  jest.requireMock<typeof import('../../../../../packages/data-provider/src/personas')>(
    '../../../../../packages/data-provider/src/personas',
  ),
);

import MentionInChat from '../MentionInChat';

const persona = (personaId: string, name: string): TPersona => ({
  personaId,
  owner: 'me',
  name,
  avatar: null,
  homeConversationId: `home-${personaId}`,
  endpoint: 'openAI',
  model: 'gpt-4.1',
  agentId: null,
});

function Composer() {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <div style={{ position: 'relative' }}>
      <textarea aria-label="composer" ref={ref} />
      <MentionInChat conversationId="c1" textAreaRef={ref} />
    </div>
  );
}

const renderComposer = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Composer />
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  api.getConversationMembers.mockResolvedValue([
    { userId: 'u-anna', name: 'Anna', role: 'member' },
    { personaId: 'p1', name: 'Tutor', role: 'persona' },
  ]);
  personaApi.getConversationPersonas.mockResolvedValue([persona('p1', 'Tutor')]);
});

describe('@ mention popup with social on', () => {
  it('lists people and personas in this chat as sections', async () => {
    const user = userEvent.setup();
    renderComposer();
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalledWith('c1'));
    const box = screen.getByLabelText('composer') as HTMLTextAreaElement;
    await user.type(box, '@');

    expect(
      await screen.findByRole('listbox', { name: 'com_social_mention_title' }),
    ).toBeInTheDocument();
    const people = screen.getByRole('group', { name: 'com_social_people_here' });
    const personas = screen.getByRole('group', { name: 'com_ui_personas_here' });
    expect(people).toHaveTextContent('@Anna');
    expect(personas).toHaveTextContent('@Tutor');
  });

  it('inserts a person as a plain @Name mention', async () => {
    const user = userEvent.setup();
    renderComposer();
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalledWith('c1'));
    const box = screen.getByLabelText('composer') as HTMLTextAreaElement;
    await user.type(box, 'hi @an');
    await user.click(await screen.findByRole('option', { name: '@Anna' }));

    expect(box.value).toBe('hi @Anna ');
    expect(screen.queryByRole('listbox', { name: 'com_social_mention_title' })).toBeNull();
  });

  it('inserts a persona as an @Name mention', async () => {
    const user = userEvent.setup();
    renderComposer();
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalledWith('c1'));
    const box = screen.getByLabelText('composer') as HTMLTextAreaElement;
    await user.type(box, '@tu');
    await user.keyboard('{Enter}');

    expect(box.value).toBe('@Tutor ');
  });

  it('filters both sections by the typed query and closes on Escape', async () => {
    const user = userEvent.setup();
    renderComposer();
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalledWith('c1'));
    const box = screen.getByLabelText('composer') as HTMLTextAreaElement;
    await user.type(box, '@an');
    expect(screen.queryByRole('option', { name: '@Tutor' })).toBeNull();
    expect(screen.getByRole('option', { name: '@Anna' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox', { name: 'com_social_mention_title' })).toBeNull();
  });
});

describe('@ mention popup in a chat that answers only when mentioned', () => {
  const renderWithConversation = () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
      <QueryClientProvider client={queryClient}>
        <ChatContext.Provider
          value={
            {
              conversation: {
                conversationId: 'c1',
                endpoint: 'agents',
                model: 'gpt-4o',
                modelLabel: 'GPT-4o',
                collabOwner: 'me',
                collabReplies: 'mentions',
              },
            } as never
          }
        >
          <Composer />
        </ChatContext.Provider>
      </QueryClientProvider>,
    );
  };

  it('lists the bot first as "Bot (<model label>)" and inserts @Bot', async () => {
    const user = userEvent.setup();
    renderWithConversation();
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalledWith('c1'));
    const box = screen.getByLabelText('composer') as HTMLTextAreaElement;
    await user.type(box, '@');

    const options = await screen.findAllByRole('option');
    expect(options[0]).toHaveTextContent('Bot (GPT-4o)');
    await user.click(options[0]);
    expect(box.value).toBe('@Bot ');
  });
});
