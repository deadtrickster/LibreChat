import React from 'react';
import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/react';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import type { TConversation, dataService } from 'librechat-data-provider';

const mockUser = { current: { id: 'me' } };

jest.mock('../../../../../../packages/data-provider/src/data-service');
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
  useAuthContext: () => ({ user: mockUser.current }),
  useHasAccess: () => true,
  useNewConvo: () => ({ newConversation: jest.fn() }),
  useNavigateToConvo: () => ({ navigateToConvo: jest.fn() }),
  useShiftKey: () => false,
  useProjectsAccess: () => ({ loaded: true, canUse: false, canCreate: false, canShareChats: false }),
}));
jest.mock('~/Providers', () => ({
  useChatContext: () => ({ conversation: null, setConversation: jest.fn() }),
  useLiveAnnouncer: () => ({ announcePolite: jest.fn() }),
}));
jest.mock('~/data-provider', () => ({
  useDuplicateConversationMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useAssignConversationToProjectMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useDeleteConversationMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useGetStartupConfig: () => ({ data: { sharedLinksEnabled: false } }),
  useArchiveConvoMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  usePinConversationMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useMarkConversationUnreadMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useUpdateConversationMutation: () => ({ mutateAsync: jest.fn() }),
  useProjectName: () => null,
  useGetEndpointsQuery: () => ({ data: {} }),
}));
jest.mock('~/components/Conversations/ConversationEndpointIcon', () => () => null);
jest.mock('~/components/Chat/PullRequest/RowMark', () => () => null);
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useParams: () => ({ conversationId: 'c1' }),
}));
jest.mock('~/utils', () => ({
  cn: (...c: unknown[]) => c.filter(Boolean).join(' '),
  rowActionClasses: () => '',
  logger: { error: jest.fn() },
  setDocumentTitle: jest.fn(),
  isConversationUnseen: () => false,
  hasRealTitle: (t: string) => !!t && t !== 'New Chat',
}));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../../packages/data-provider/src/data-service'),
);

import Conversation from '../../Convo';
import { SocialProvider } from '../../../Social/context';
import { renderSocial } from 'test/social';

const conversation = { conversationId: 'c1', title: 'Chat one' } as TConversation;

const renderRow = () =>
  renderSocial(
    <SocialProvider>
      <DndProvider backend={HTML5Backend}>
        <Conversation conversation={conversation} retainView={jest.fn()} toggleNav={jest.fn()} />
      </DndProvider>
    </SocialProvider>,
  );

const openRowMenu = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.hover(screen.getByTestId('convo-item'));
  const trigger = await screen.findByRole('button', { name: 'com_nav_convo_menu_options' });
  await user.click(trigger);
};

beforeEach(() => {
  mockUser.current = { id: 'me' };
  api.getSocialEnabled.mockResolvedValue({ enabled: true });
  api.getSharedConversations.mockResolvedValue([]);
  api.getConversationMembers.mockResolvedValue([
    { userId: 'me', name: 'Me', role: 'owner' },
    { userId: 'u-2', name: 'Anna', role: 'member' },
  ]);
  api.getContacts.mockResolvedValue([]);
  api.getSocialGroups.mockResolvedValue([]);
  api.addConversationMember.mockResolvedValue({ added: [] });
});

describe('sidebar row Invite people', () => {
  it('lists Invite people and opens the invite dialog for this conversation', async () => {
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openRowMenu(user);
    const item = await screen.findByRole('menuitem', { name: 'com_social_invite_people' });
    await user.click(item);
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalledWith('c1'));
    expect(await screen.findByText('com_social_invite_title')).toBeInTheDocument();
    expect(await screen.findByText('Anna')).toBeInTheDocument();
  });

  it('closes the row menu behind the invite dialog', async () => {
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openRowMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'com_social_invite_people' }));
    expect(await screen.findByText('com_social_invite_title')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('menuitem', { name: 'com_ui_rename' })).toBeNull(),
    );
  });

  it('hides Invite people when the feature is off', async () => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openRowMenu(user);
    expect(await screen.findByRole('menuitem', { name: 'com_ui_rename' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'com_social_invite_people' })).toBeNull();
  });

  it('opens the member view for a member of a shared chat', async () => {
    mockUser.current = { id: 'u-2' };
    api.getConversationMembers.mockResolvedValue([
      { userId: 'u-owner', name: 'Owner', role: 'owner' },
      { userId: 'u-2', name: 'Anna', role: 'member' },
    ]);
    const user = userEvent.setup();
    renderRow();
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openRowMenu(user);
    await user.click(await screen.findByRole('menuitem', { name: 'com_social_invite_people' }));
    expect(await screen.findByRole('button', { name: 'com_social_leave' })).toBeInTheDocument();
  });
});
