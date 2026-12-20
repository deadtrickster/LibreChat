import React from 'react';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/react';
import type { dataService } from 'librechat-data-provider';
import SharedSection from '../SharedSection';
import MembersStrip from '../MembersStrip';
import { SocialProvider } from '../context';
import SharedMarker from '../SharedMarker';
import { renderSocial } from 'test/social';

/* The hooks run from data-provider source, so its data service is mocked at that path. */
jest.mock('../../../../../packages/data-provider/src/data-service');
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
  useAuthContext: () => ({ user: { id: 'me' } }),
}));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../packages/data-provider/src/data-service'),
);

beforeEach(() => {
  api.getSocialEnabled.mockResolvedValue({ enabled: true });
  api.getConversationMembers.mockResolvedValue([
    { userId: 'me', name: 'Ilia', role: 'owner' },
    { userId: 'u-son', name: 'Mark', role: 'member' },
    { personaId: 'p-1', name: 'Tutor', role: 'persona' },
  ]);
  api.getSharedConversations.mockResolvedValue([
    { conversationId: 'c-shared', title: 'Homework', owner: 'u-son' },
    { conversationId: 'c-mine', title: 'Trip plan', owner: 'me' },
  ]);
  api.getContacts.mockResolvedValue([]);
  api.getSocialGroups.mockResolvedValue([]);
});

describe('MembersStrip', () => {
  it('shows members of a shared conversation', async () => {
    renderSocial(<MembersStrip conversationId="c1" />);
    const strip = await screen.findByRole('button', {
      name: 'com_social_members_of:Ilia, Mark, Tutor',
    });
    expect(strip).toBeInTheDocument();
    expect(screen.getByText('Ilia, Mark, Tutor')).toBeInTheDocument();
  });

  it('renders nothing for a conversation without other members', async () => {
    api.getConversationMembers.mockResolvedValue([{ userId: 'me', name: 'Ilia', role: 'owner' }]);
    const { container } = renderSocial(<MembersStrip conversationId="c1" />);
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('is hidden when the feature is off', async () => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
    const { container } = renderSocial(<MembersStrip conversationId="c1" />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    expect(api.getConversationMembers).not.toHaveBeenCalled();
  });
});

describe('SharedSection', () => {
  it('lists conversations shared with me and opens one', async () => {
    const user = userEvent.setup();
    const toggleNav = jest.fn((after?: () => void) => after?.());
    renderSocial(<SharedSection toggleNav={toggleNav} />);

    const link = await screen.findByRole('link', { name: /Homework/ });
    expect(screen.queryByText('Trip plan')).toBeNull();
    await user.click(link);
    expect(toggleNav).toHaveBeenCalled();
  });

  it('is hidden when the feature is off', async () => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
    const { container } = renderSocial(<SharedSection toggleNav={jest.fn()} />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    expect(api.getSharedConversations).not.toHaveBeenCalled();
  });
});

describe('SharedMarker', () => {
  it('stays hidden outside the sidebar provider', () => {
    const { container } = renderSocial(<SharedMarker conversationId="c-mine" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('marks a shared conversation and not a private one', async () => {
    renderSocial(
      <SocialProvider>
        <SharedMarker conversationId="c-mine" />
        <SharedMarker conversationId="c-private" />
      </SocialProvider>,
    );
    expect(await screen.findAllByTestId('convo-social-marker')).toHaveLength(1);
    expect(screen.getByTitle('com_social_shared_chat')).toBeInTheDocument();
  });
});
