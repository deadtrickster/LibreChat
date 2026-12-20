import React from 'react';
import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/react';
import type { dataService } from 'librechat-data-provider';
import { registerInviteTab } from '../slots';
import InviteDialog from '../InviteDialog';
import { renderSocial } from 'test/social';

/* The hooks run from data-provider source, so its data service is mocked at that path. */
jest.mock('../../../../../packages/data-provider/src/data-service');
const mockUser = { id: 'me' };
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
  useAuthContext: () => ({ user: mockUser }),
}));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../packages/data-provider/src/data-service'),
);

registerInviteTab({
  id: 'personas',
  labelKey: 'com_social_tab_personas_test',
  render: () => <div data-testid="persona-picker" />,
});

beforeEach(() => {
  mockUser.id = 'me';
  api.getSocialEnabled.mockResolvedValue({ enabled: true });
  api.getContacts.mockResolvedValue([
    { userId: 'u-son', name: 'Mark', relation: 'family', since: '' },
    { userId: 'u-wife', name: 'Anna', relation: 'family', since: '' },
  ]);
  api.getSocialGroups.mockResolvedValue([{ groupId: 'g1', name: 'Home', members: ['u-son'] }]);
  api.getConversationMembers.mockResolvedValue([
    { userId: 'me', name: 'Me', role: 'owner' },
    { userId: 'u-wife', name: 'Anna', role: 'member' },
    { personaId: 'p-1', name: 'Tutor', role: 'persona' },
  ]);
  api.addConversationMember.mockResolvedValue({ added: [] });
  api.removeConversationMember.mockResolvedValue({ ok: true });
  api.leaveConversation.mockResolvedValue({ ok: true });
});

const open = () =>
  renderSocial(<InviteDialog conversationId="c1" open={true} onOpenChange={jest.fn()} />);

describe('InviteDialog', () => {
  it('invites a contact by userId', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'com_social_invite_name:Mark' }));
    await waitFor(() =>
      expect(api.addConversationMember).toHaveBeenCalledWith('c1', { userId: 'u-son' }),
    );
  });

  it('invites a group by groupId', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('radio', { name: 'com_social_groups' }));
    await user.click(await screen.findByRole('button', { name: 'com_social_invite_name:Home' }));
    await waitFor(() =>
      expect(api.addConversationMember).toHaveBeenCalledWith('c1', { groupId: 'g1' }),
    );
  });

  it('lets the owner remove a member and marks personas', async () => {
    const user = userEvent.setup();
    open();
    const members = await screen.findByRole('list', { name: 'com_social_members' });
    expect(await within(members).findByText('Tutor')).toBeInTheDocument();
    expect(within(members).getByText('com_social_persona')).toBeInTheDocument();
    expect(
      within(members).queryByRole('button', { name: 'com_social_remove_member:Tutor' }),
    ).not.toBeInTheDocument();

    await user.click(
      within(members).getByRole('button', { name: 'com_social_remove_member:Anna' }),
    );
    await waitFor(() => expect(api.removeConversationMember).toHaveBeenCalledWith('c1', 'u-wife'));
  });

  it('offers leave to a member instead of remove', async () => {
    mockUser.id = 'u-wife';
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('button', { name: 'com_social_leave' }));
    await waitFor(() => expect(api.leaveConversation).toHaveBeenCalledWith('c1'));
    expect(screen.queryByRole('button', { name: /com_social_remove_member/ })).toBeNull();
  });

  it('renders a registered extra tab', async () => {
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole('radio', { name: 'com_social_tab_personas_test' }));
    expect(await screen.findByTestId('persona-picker')).toBeInTheDocument();
  });
});
