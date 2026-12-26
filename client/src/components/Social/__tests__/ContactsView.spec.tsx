import React from 'react';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/react';
import type { dataService } from 'librechat-data-provider';
import ContactsView from '../ContactsView';
import { renderSocial } from 'test/social';

/* The hooks run from data-provider source, so its data service is mocked at that path. */
jest.mock('../../../../../packages/data-provider/src/data-service');
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
  useAuthContext: () => ({ user: { id: 'me' } }),
  useRoleCan: () => true,
}));
jest.mock('~/data-provider/Assistant', () => ({
  useAssistantMeQuery: () => ({ data: undefined }),
}));
jest.mock('~/hooks/Nav/useDrawerViewport', () => ({ __esModule: true, default: () => false }));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({ __esModule: true, default: () => null }));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../packages/data-provider/src/data-service'),
);

beforeEach(() => {
  api.getSocialEnabled.mockResolvedValue({ enabled: true });
  api.getContacts.mockResolvedValue([
    { userId: 'u-wife', name: 'Anna', username: 'anna', relation: 'family', since: '' },
  ]);
  api.getContactRequests.mockResolvedValue({
    incoming: [
      {
        requestId: 'r1',
        relation: 'family',
        from: { userId: 'u-son', name: 'Mark' },
        createdAt: '',
      },
    ],
    outgoing: [
      {
        requestId: 'r2',
        relation: 'colleague',
        to: { userId: 'u-bob', name: 'Bob' },
        createdAt: '',
      },
    ],
  });
  api.getSocialGroups.mockResolvedValue([{ groupId: 'g1', name: 'Home', members: ['u-wife'] }]);
  api.respondContactRequest.mockResolvedValue({ ok: true });
  api.requestContact.mockResolvedValue({ requestId: 'r3' });
  api.createSocialGroup.mockResolvedValue({ groupId: 'g2' });
  api.addSocialGroupMember.mockResolvedValue({ ok: true });
  api.removeSocialGroupMember.mockResolvedValue({ ok: true });
  api.deleteSocialGroup.mockResolvedValue({ ok: true });
});

describe('ContactsView', () => {
  it('lists contacts and requests and accepts an incoming request', async () => {
    const user = userEvent.setup();
    renderSocial(<ContactsView />, '/contacts');

    expect(await screen.findByText('Anna')).toBeInTheDocument();
    expect(screen.getByText('Mark')).toBeInTheDocument();
    expect(screen.getByText('Bob')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'com_social_accept:Mark' }));
    await waitFor(() => expect(api.respondContactRequest).toHaveBeenCalledWith('r1', true));
  });

  it('posts a contact request with the chosen relation', async () => {
    const user = userEvent.setup();
    renderSocial(<ContactsView />, '/contacts');

    await user.type(await screen.findByLabelText('com_social_add_contact_to'), 'son@example.com');
    await user.selectOptions(screen.getByLabelText('com_social_relation'), 'family');
    await user.click(screen.getByRole('button', { name: 'com_social_send_request' }));

    await waitFor(() =>
      expect(api.requestContact).toHaveBeenCalledWith({
        to: 'son@example.com',
        relation: 'family',
      }),
    );
  });

  it('creates a group and removes a member from one', async () => {
    const user = userEvent.setup();
    renderSocial(<ContactsView />, '/contacts');

    await user.type(await screen.findByLabelText('com_social_group_name'), 'Family');
    await user.click(screen.getByRole('button', { name: 'com_social_create_group' }));
    await waitFor(() => expect(api.createSocialGroup).toHaveBeenCalledWith('Family'));

    await user.click(
      await screen.findByRole('button', { name: 'com_social_remove_from_group:Anna,Home' }),
    );
    await waitFor(() => expect(api.removeSocialGroupMember).toHaveBeenCalledWith('g1', 'u-wife'));
  });

  it('redirects away when the feature is off', async () => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
    renderSocial(<ContactsView />, '/contacts');

    expect(await screen.findByTestId('new-chat')).toBeInTheDocument();
    expect(api.getContacts).not.toHaveBeenCalled();
  });
});
