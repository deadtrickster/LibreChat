import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { dataService } from 'librechat-data-provider';
import type { MenuItemProps } from '~/common';
import { ChatSettingsContext, defaultChatSettings } from '~/Providers/ChatSettingsContext';

const mockConversation = {
  conversationId: 'convo-1',
  title: 'Current chat',
  pinned: false,
};
const mockUser = { current: { id: 'me' } };
const mockHasAccess = { current: true as boolean };

jest.mock('~/components/Letibot/Projects/Breadcrumb', () => ({
  __esModule: true,
  default: ({ children, className }: { children: React.ReactNode; className?: string }) => (
    <div data-testid="header-model-selector" className={className}>
      {children}
    </div>
  ),
}));
jest.mock('~/components/Letibot/StatusBar', () => ({
  __esModule: true,
  default: ({ title }: { title?: React.ReactNode }) => <>{title}</>,
}));
jest.mock('../../../../../packages/data-provider/src/data-service');
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join(',')}` : key,
  useAuthContext: () => ({ user: mockUser.current }),
  useHasAccess: () => mockHasAccess.current,
  useNewConvo: () => ({ newConversation: jest.fn() }),
  useNavigateToConvo: () => ({ navigateToConvo: jest.fn() }),
  useProjectsAccess: () => ({
    loaded: true,
    canUse: false,
    canCreate: false,
    canShareChats: false,
  }),
}));
jest.mock('~/Providers', () => ({
  useChatContext: () => ({ setConversation: jest.fn(), conversation: mockConversation }),
  useLiveAnnouncer: () => ({ announcePolite: jest.fn() }),
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    conversationByIndex: () => 'conversationByIndex',
    conversationIdByIndex: () => 'conversationIdByIndex',
  },
}));
jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useRecoilValue: () => mockConversation,
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: undefined }),
  useUpdateConversationSettingsMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useGetConvoIdQuery: () => ({ data: undefined }),
  useActiveJobs: () => ({ data: { activeJobIds: [] } }),
  usePinConversationMutation: () => ({ mutate: jest.fn() }),
  useArchiveConvoMutation: () => ({ mutate: jest.fn() }),
  useAssignConversationToProjectMutation: () => ({ mutate: jest.fn(), isLoading: false }),
  useDuplicateConversationMutation: () => ({ mutate: jest.fn() }),
  useProjectsInfiniteQuery: () => ({
    data: { pages: [{ projects: [] }] },
    isError: false,
    hasNextPage: false,
    fetchNextPage: jest.fn(),
    refetch: jest.fn(),
    isFetching: false,
    isFetchingNextPage: false,
  }),
}));
jest.mock('~/utils', () => ({
  cn: (...c: unknown[]) => c.filter(Boolean).join(' '),
  findConvoInAllQueries: () => undefined,
  isTemporaryConversation: () => false,
  hasRealTitle: (t: string) => !!t && t !== 'New Chat',
}));
jest.mock('~/hooks/Sharing/useExportShare', () => ({
  __esModule: true,
  default: () => ({
    show: true,
    hasSharedLink: false,
    items: [{ label: 'share' }, { label: 'export' }] as MenuItemProps[],
    dialogs: null,
  }),
}));
jest.mock('~/components/Conversations/ConvoOptions/DeleteButton', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('~/components/Chat/Rename', () => ({
  __esModule: true,
  default: () => <div data-testid="rename-dialog" />,
}));
jest.mock('~/components/Chat/PullRequest', () => ({
  usePullRequestMenu: () => ({ item: undefined, dialog: null }),
}));
jest.mock('~/hooks/Conversations/useMultiConvo', () => ({
  __esModule: true,
  default: () => ({ show: true, addConversation: jest.fn() }),
}));
jest.mock('~/hooks/Conversations/useTemporaryChat', () => ({
  __esModule: true,
  default: () => ({ show: false, isTemporary: false, toggle: jest.fn() }),
}));
jest.mock('~/hooks/Sharing/useBookmarkItems', () => ({
  __esModule: true,
  default: () => ({
    show: false,
    items: [],
    bookmarks: [],
    hasBookmarks: false,
    isLoading: false,
    triggerAriaLabel: 'bookmarks',
    dialog: null,
  }),
}));

const api = jest.mocked(
  jest.requireMock<typeof dataService>('../../../../../packages/data-provider/src/data-service'),
);

import ExportAndShareMenu from '../ExportAndShareMenu';
import HeaderMenu from '../Menus/HeaderMenu';

function renderMenu(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/c/convo-1']}>
        <ChatSettingsContext.Provider value={defaultChatSettings}>
          <div data-testid="menu-host">{ui}</div>
        </ChatSettingsContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockUser.current = { id: 'me' };
  mockHasAccess.current = true;
  api.getSocialEnabled.mockResolvedValue({ enabled: true });
  api.getConversationMembers.mockResolvedValue([
    { userId: 'me', name: 'Me', role: 'owner' },
    { userId: 'u-2', name: 'Anna', role: 'member' },
  ]);
  api.getContacts.mockResolvedValue([]);
  api.getSocialGroups.mockResolvedValue([]);
});

const openDesktop = async (user: ReturnType<typeof userEvent.setup>) => {
  const trigger = await screen.findByRole('button', { name: 'com_ui_chat_options' });
  await user.click(trigger);
};

const openMobile = async (user: ReturnType<typeof userEvent.setup>) => {
  const trigger = await screen.findByTestId('header-overflow-menu');
  await user.click(trigger);
};

describe('header options menu Invite people', () => {
  it('desktop: lists Invite people and opens the invite dialog for the open chat', async () => {
    const user = userEvent.setup();
    renderMenu(<ExportAndShareMenu isSharedButtonEnabled={false} />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openDesktop(user);
    const item = await screen.findByRole('menuitem', { name: 'com_social_invite_people' });
    await user.click(item);
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalledWith('convo-1'));
    expect(await screen.findByText('com_social_invite_title')).toBeInTheDocument();
  });

  it('desktop: hides Invite people when social is off', async () => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
    const user = userEvent.setup();
    renderMenu(<ExportAndShareMenu isSharedButtonEnabled={false} />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openDesktop(user);
    expect(await screen.findByRole('menuitem', { name: 'com_ui_rename' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'com_social_invite_people' })).toBeNull();
  });

  it('desktop: a member gets the member view with Leave', async () => {
    mockUser.current = { id: 'u-2' };
    api.getConversationMembers.mockResolvedValue([
      { userId: 'u-owner', name: 'Owner', role: 'owner' },
      { userId: 'u-2', name: 'Anna', role: 'member' },
    ]);
    const user = userEvent.setup();
    renderMenu(<ExportAndShareMenu isSharedButtonEnabled={false} />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openDesktop(user);
    await user.click(await screen.findByRole('menuitem', { name: 'com_social_invite_people' }));
    expect(await screen.findByRole('button', { name: 'com_social_leave' })).toBeInTheDocument();
  });

  it('mobile: lists Invite people and opens the invite dialog for the open chat', async () => {
    const user = userEvent.setup();
    renderMenu(<HeaderMenu />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openMobile(user);
    const item = await screen.findByRole('menuitem', { name: 'com_social_invite_people' });
    await user.click(item);
    await waitFor(() => expect(api.getConversationMembers).toHaveBeenCalledWith('convo-1'));
  });

  it('mobile: hides Invite people when social is off', async () => {
    api.getSocialEnabled.mockResolvedValue({ enabled: false });
    const user = userEvent.setup();
    renderMenu(<HeaderMenu />);
    await waitFor(() => expect(api.getSocialEnabled).toHaveBeenCalled());
    await openMobile(user);
    expect(await screen.findByRole('menuitem', { name: 'com_ui_rename' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'com_social_invite_people' })).toBeNull();
  });
});
