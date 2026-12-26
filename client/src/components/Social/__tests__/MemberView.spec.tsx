import React from 'react';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/react';
import type { dataService } from 'librechat-data-provider';
import type { TPersona } from 'librechat-data-provider';
import { renderSocial } from 'test/social';

/** The real persona tab, registered by the personas feature itself. */
import '~/components/Personas/wiring';
import MembersStrip from '../MembersStrip';
import AddToChat from '../AddToChat';

jest.mock('../../../../../packages/data-provider/src/data-service');
jest.mock('../../../../../packages/data-provider/src/personas', () => {
  const actual = jest.requireActual('../../../../../packages/data-provider/src/personas');
  return {
    ...actual,
    getPersonasEnabled: jest.fn(),
    listPersonas: jest.fn(),
    getPersona: jest.fn(),
    getConversationPersonas: jest.fn(),
    addConversationPersona: jest.fn(),
    removeConversationPersona: jest.fn(),
    getPersonaFloor: jest.fn(),
    updatePersonaFloor: jest.fn(),
  };
});
/** The member signed in: Anna, not the owner of the chat. */
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
  useAuthContext: () => ({ user: { id: 'u-anna', name: 'Anna' } }),
}));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../packages/data-provider/src/data-service'),
);
const personaApi = jest.mocked(
  jest.requireMock<typeof import('../../../../../packages/data-provider/src/personas')>(
    '../../../../../packages/data-provider/src/personas',
  ),
);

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
  api.getConversationMembers.mockResolvedValue([
    { userId: 'me', name: 'Ilia', username: 'ilia', role: 'owner' },
    { userId: 'u-anna', name: 'Anna', username: 'anna', role: 'member' },
    { personaId: 'p-1', name: 'Tutor', role: 'persona' },
  ]);
  api.getContacts.mockResolvedValue([
    { userId: 'u-mark', name: 'Mark', relation: 'family', since: '' },
  ]);
  api.getSocialGroups.mockResolvedValue([]);
  api.addConversationMember.mockResolvedValue({ added: [] });
  personaApi.getPersonasEnabled.mockResolvedValue({ enabled: true });
  personaApi.listPersonas.mockResolvedValue([persona('p1', 'Tutor')]);
  personaApi.getConversationPersonas.mockResolvedValue([persona('p1', 'Tutor')]);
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

describe('a member of a shared chat', () => {
  it('sees who is in the chat and opens the invite dialog on the member view', async () => {
    const user = userEvent.setup();
    renderSocial(<MembersStrip conversationId="c1" />);

    await user.click(
      await screen.findByRole('button', { name: 'com_social_members_of:Ilia, Anna, Tutor' }),
    );

    const members = await screen.findByRole('list', { name: 'com_social_members' });
    expect(within(members).getByText('Ilia')).toBeInTheDocument();
    expect(within(members).getByText('Anna')).toBeInTheDocument();
    /* No invite pickers: the member adds nobody to someone else's chat. */
    expect(screen.queryByRole('radio', { name: 'com_social_contacts' })).toBeNull();
    expect(screen.queryByRole('button', { name: /com_social_invite_name/ })).toBeNull();
    /* Removing is the owner's; leaving is the member's. */
    expect(within(members).queryByRole('button', { name: /com_social_remove_member/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'com_social_leave' })).toBeInTheDocument();
  }, 20000);

  it('adds no people from the + button, and manages no personas there', async () => {
    const user = userEvent.setup();
    renderSocial(<AddToChat conversationId="c1" />);

    await user.click(await screen.findByTestId('add-to-chat-button'));
    expect(await screen.findByTestId('add-to-chat-personas')).toBeInTheDocument();
    expect(screen.queryByTestId('add-to-chat-people')).toBeNull();
    expect(screen.queryByRole('button', { name: /com_social_invite_name/ })).toBeNull();
    /* The persona floor and its add/remove controls belong to the owner. */
    expect(await screen.findByText('Tutor')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /com_ui_persona_remove/ })).toBeNull();
    expect(screen.queryByText('com_ui_persona_add')).toBeNull();
    await waitFor(() => expect(personaApi.getConversationPersonas).toHaveBeenCalledWith('c1'));
  }, 20000);
});
