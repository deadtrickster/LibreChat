import React from 'react';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/react';
import type { dataService } from 'librechat-data-provider';
import type { TPersona } from 'librechat-data-provider';
import { renderSocial } from 'test/social';

const mockAddConversation = jest.fn();

jest.mock('../../../../../packages/data-provider/src/data-service');
jest.mock('../../../../../packages/data-provider/src/personas', () => {
  const actual = jest.requireActual('../../../../../packages/data-provider/src/personas');
  return {
    ...actual,
    getPersonasEnabled: jest.fn(),
    listPersonas: jest.fn(),
    getPersona: jest.fn(),
    createPersona: jest.fn(),
    updatePersona: jest.fn(),
    deletePersona: jest.fn(),
    getConversationPersonas: jest.fn(),
    addConversationPersona: jest.fn(),
    removeConversationPersona: jest.fn(),
    getPersonaFloor: jest.fn(),
    updatePersonaFloor: jest.fn(),
  };
});
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
  useAuthContext: () => ({ user: { id: 'me' } }),
}));
jest.mock('~/hooks/Conversations/useMultiConvo', () => ({
  __esModule: true,
  default: () => ({ show: true, addConversation: mockAddConversation }),
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: { conversationIdByIndex: () => 'conversationIdByIndex' },
}));
jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useRecoilValue: () => 'c1',
}));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../packages/data-provider/src/data-service'),
);
const personaApi = jest.mocked(
  jest.requireMock<typeof import('../../../../../packages/data-provider/src/personas')>(
    '../../../../../packages/data-provider/src/personas',
  ),
);

import AddMultiConvo from '~/components/Chat/AddMultiConvo';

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

beforeEach(() => {
  api.getSocialEnabled.mockResolvedValue({ enabled: true });
  api.getContacts.mockResolvedValue([
    { userId: 'u-anna', name: 'Anna', relation: 'family', since: '' },
  ]);
  api.getSocialGroups.mockResolvedValue([
    { groupId: 'g1', name: 'Family', members: ['u-anna', 'u-mark'] },
  ]);
  api.getConversationMembers.mockResolvedValue([{ userId: 'me', name: 'Me', role: 'owner' }]);
  api.addConversationMember.mockResolvedValue({ added: [] });
  personaApi.getPersonasEnabled.mockResolvedValue({ enabled: true });
  personaApi.listPersonas.mockResolvedValue([persona('p1', 'Tutor'), persona('p2', 'Reed')]);
  personaApi.getConversationPersonas.mockResolvedValue([persona('p0', 'Host')]);
  personaApi.addConversationPersona.mockResolvedValue(persona('p1', 'Tutor'));
  personaApi.removeConversationPersona.mockResolvedValue({ personaId: 'p0' });
  personaApi.getPersonaFloor.mockResolvedValue({
    paused: false,
    threshold: 0.5,
    budget: 2,
    cooldownMs: 0,
    minDelayMs: 0,
    maxDelayMs: 0,
    decider: null,
  });
});

describe('Add to chat (+ button)', () => {
  it('shows People and Personas sections and invites a contact', async () => {
    const user = userEvent.setup();
    renderSocial(<AddMultiConvo />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await user.click(await screen.findByTestId('add-to-chat-button'));

    expect(await screen.findByTestId('add-to-chat-people')).toBeInTheDocument();
    expect(screen.getByTestId('add-to-chat-personas')).toBeInTheDocument();
    expect(screen.getByText('com_social_people')).toBeInTheDocument();
    expect(screen.getByText('com_ui_personas')).toBeInTheDocument();
    expect(screen.queryByText('com_ui_add_multi_conversation')).toBeNull();

    await user.click(await screen.findByRole('button', { name: 'com_social_invite_name:Anna' }));
    await waitFor(() =>
      expect(api.addConversationMember).toHaveBeenCalledWith('c1', { userId: 'u-anna' }),
    );
  });

  it('invites a group', async () => {
    const user = userEvent.setup();
    renderSocial(<AddMultiConvo />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await user.click(await screen.findByTestId('add-to-chat-button'));
    await user.click(await screen.findByRole('button', { name: 'com_social_invite_name:Family' }));
    await waitFor(() =>
      expect(api.addConversationMember).toHaveBeenCalledWith('c1', { groupId: 'g1' }),
    );
  });

  it('adds a persona to the conversation', async () => {
    const user = userEvent.setup();
    renderSocial(<AddMultiConvo />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await user.click(await screen.findByTestId('add-to-chat-button'));
    await user.click(await screen.findByRole('button', { name: /Tutor/ }));
    await waitFor(() => expect(personaApi.addConversationPersona).toHaveBeenCalledWith('c1', 'p1'));
  });

  it('keeps today’s multi-conversation button when social is off', async () => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
    const user = userEvent.setup();
    renderSocial(<AddMultiConvo />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    const button = await screen.findByTestId('add-multi-convo-button');
    expect(button).toHaveAttribute('aria-label', 'com_ui_add_multi_conversation');
    expect(screen.queryByTestId('add-to-chat-button')).toBeNull();
    await user.click(button);
    expect(mockAddConversation).toHaveBeenCalled();
  });
});
