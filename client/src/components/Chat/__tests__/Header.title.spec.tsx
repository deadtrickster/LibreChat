import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys } from 'librechat-data-provider';
import Header from '../Header';

const mockSmallScreen = { current: false };
const mockRouteConversationId = { current: 'convo-1' as string | undefined };
const mockConversation: { current: Record<string, unknown> | null } = {
  current: { conversationId: 'convo-1', title: 'My long conversation title' },
};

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
jest.mock('react-router-dom', () => ({
  useParams: () => ({ conversationId: mockRouteConversationId.current }),
}));
jest.mock('recoil', () => ({ useRecoilValue: () => false }));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: undefined }),
}));
jest.mock('~/data-provider/Social', () => ({ useSocialEnabled: () => false }));
jest.mock('~/hooks', () => ({ useHasAccess: () => false }));
jest.mock('~/Providers', () => ({
  useChatContext: () => ({ conversation: mockConversation.current }),
}));
jest.mock('../Handoff/action', () => ({ useHandoffAction: () => undefined }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: undefined }) }));
jest.mock('~/hooks/Nav/useDrawerViewport', () => () => mockSmallScreen.current);
jest.mock('~/store', () => ({
  __esModule: true,
  default: { sidebarExpanded: {}, effectiveEndpointByIndex: () => 'effectiveEndpoint' },
}));
jest.mock('~/utils', () => ({
  cn: (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' '),
}));
jest.mock('../Menus', () => ({
  OpenSidebar: () => null,
  PresetsMenu: () => null,
  NewChat: () => null,
  HeaderMenu: () => null,
}));
jest.mock('../TemporaryChat', () => ({
  TemporaryChat: () => null,
  TemporaryChatIndicator: () => null,
}));
jest.mock('../Trace', () => ({ useTraceControl: () => ({ show: false }) }));
jest.mock('../BackgroundTasks', () => ({ BackgroundTasksButton: () => null }));
jest.mock('../PullRequest', () => ({ PullRequestChip: () => null }));
jest.mock('../Menus/Endpoints/ModelSelector', () => () => <div data-testid="model-selector" />);
jest.mock('../ExportAndShareMenu', () => () => null);
jest.mock('../ToolVerbosity', () => () => null);
jest.mock('../SubagentThreadLink', () => () => null);
jest.mock('../Menus/BookmarkMenu', () => () => null);
jest.mock('../AddMultiConvo', () => () => null);
jest.mock('~/components/Social/MembersStrip', () => () => <div data-testid="members-strip" />);

const renderHeader = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Header />
    </QueryClientProvider>,
  );
  return { queryClient, ...view };
};

beforeEach(() => {
  mockSmallScreen.current = false;
  mockRouteConversationId.current = 'convo-1';
  mockConversation.current = { conversationId: 'convo-1', title: 'My long conversation title' };
});

describe('header conversation title', () => {
  it('shows the active conversation title beside the model selector, truncating with a title tooltip', () => {
    renderHeader();

    expect(screen.getByTestId('model-selector')).toBeInTheDocument();
    expect(screen.getByTestId('members-strip')).toBeInTheDocument();
    const title = screen.getByTestId('header-conversation-title');
    expect(title).toHaveTextContent('My long conversation title');
    expect(title).toHaveAttribute('title', 'My long conversation title');
    expect(title).toHaveClass('min-w-0', 'truncate');
  });

  it('updates when the conversation is renamed', async () => {
    const { queryClient } = renderHeader();
    expect(screen.getByTestId('header-conversation-title')).toHaveTextContent(
      'My long conversation title',
    );

    await act(async () => {
      queryClient.setQueryData([QueryKeys.conversation, 'convo-1'], {
        conversationId: 'convo-1',
        title: 'Renamed chat',
      });
    });

    const title = await screen.findByText('Renamed chat');
    expect(title).toHaveAttribute('title', 'Renamed chat');
  });

  it('shows the title on a phone-width header', () => {
    mockSmallScreen.current = true;
    renderHeader();

    expect(screen.getByTestId('header-conversation-title')).toHaveTextContent(
      'My long conversation title',
    );
  });

  it('shows nothing for a new chat', () => {
    mockRouteConversationId.current = 'new';
    renderHeader();

    expect(screen.queryByTestId('header-conversation-title')).toBeNull();
  });
});
