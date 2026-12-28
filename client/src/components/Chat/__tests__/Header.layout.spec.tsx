import React from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Header, { isCompactHeader } from '../Header';

/** What the pane gives the header: a tablet with the sidebar open has less than a phone's. */
const mockHeaderWidth = { current: 0 };
const mockRemScale = { current: 1 };
const mockSmallScreen = { current: false };
const mockConversation: { current: Record<string, unknown> | null } = {
  current: {
    conversationId: 'convo-1',
    title: 'Review the artifact build for the quarterly release',
  },
};
const chipArgs: Array<Record<string, unknown>> = [];
const headerMenuArgs: Array<Record<string, unknown>> = [];

jest.mock('react-router-dom', () => ({
  useParams: () => ({ conversationId: 'convo-1' }),
}));
jest.mock('recoil', () => ({ useRecoilValue: () => false }));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useRemScale: () => mockRemScale.current,
}));
jest.mock('~/hooks/Generic/useElementWidth', () => () => mockHeaderWidth.current);
jest.mock('~/hooks/Nav/useDrawerViewport', () => () => mockSmallScreen.current);
jest.mock('~/hooks', () => ({ useHasAccess: () => true }));
jest.mock('../Verbosity', () => ({
  __esModule: true,
  default: () => null,
  useVerbosityMenu: () => ({ value: 'Normal', items: [], title: 'Verbosity' }),
}));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider'),
  useGetStartupConfig: () => ({ data: undefined }),
}));
jest.mock('~/data-provider/Social', () => ({ useSocialEnabled: () => false }));
jest.mock('~/Providers', () => ({
  useChatContext: () => ({ conversation: mockConversation.current }),
}));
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
  NewChat: () => <div data-testid="header-new-chat" />,
  HeaderMenu: (props: Record<string, unknown>) => {
    headerMenuArgs.push(props);
    return <div data-testid="header-menu" className={props.className as string | undefined} />;
  },
}));
jest.mock('../TemporaryChat', () => ({
  TemporaryChat: () => null,
  TemporaryChatIndicator: () => null,
}));
jest.mock('../Trace', () => ({ useTraceControl: () => ({ show: false }) }));
jest.mock('../BackgroundTasks', () => ({ BackgroundTasksButton: () => null }));
jest.mock('../PullRequest', () => ({ PullRequestChip: () => null }));
jest.mock('../Menus/Endpoints/ModelSelector', () => (props: { crumbIcon?: boolean }) => (
  <div data-testid="model-selector" data-crumb-icon={String(props.crumbIcon)} />
));
jest.mock('~/components/Letibot/StatusBar', () => (props: Record<string, unknown>) => (
  <div
    data-testid="status-facts"
    data-hide-model={String(props.hideModel)}
    className={String(props.className)}
  />
));
jest.mock('../ExportAndShareMenu', () => () => <div data-testid="export-menu" />);
jest.mock('../SubagentThreadLink', () => () => null);
jest.mock('../Menus/BookmarkMenu', () => () => <div data-testid="bookmark-menu" />);
jest.mock('../AddMultiConvo', () => () => <div data-testid="add-to-chat" />);
jest.mock('~/components/Social/MembersStrip', () => () => null);
jest.mock('~/components/Letibot/SessionChips', () => {
  return function SessionChips(props: Record<string, unknown>) {
    chipArgs.push(props);
    return <div data-testid="session-chips" data-compact={String(props.isSmallScreen)} />;
  };
});

function renderHeader() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <Header />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockHeaderWidth.current = 0;
  mockRemScale.current = 1;
  mockSmallScreen.current = false;
  chipArgs.length = 0;
  headerMenuArgs.length = 0;
  mockConversation.current = {
    conversationId: 'convo-1',
    title: 'Review the artifact build for the quarterly release',
  };
});

describe('header at a narrow pane', () => {
  it.each([
    [540, 1, true],
    [662, 1, true],
    [767, 1, true],
    [780, 1, true],
    [899, 1, true],
    [900, 1, false],
    [540, 2, true],
    [1700, 2, true],
    [1800, 2, false],
    [0, 1, false],
  ])('a pane of %ipx at scale %f is compact: %s', (width, scale, compact) => {
    expect(isCompactHeader(width, scale)).toBe(compact);
  });

  it('draws the bar opaque so scrolled content cannot show through under its controls', () => {
    const { container } = renderHeader();
    const bar = container.firstElementChild as HTMLElement;
    expect(bar).toHaveClass('bg-surface-canvas');
    expect(bar.className).not.toContain('bg-gradient-to-b');
    expect(bar.className).not.toContain('from-surface-canvas/');
    expect(bar.className).not.toContain('via-surface-canvas/');
  });

  it('caps the model picker and lets the title take what is left', () => {
    renderHeader();
    const selector = screen.getByTestId('header-model-selector');
    expect(selector).toHaveClass('min-w-0', 'max-w-[11rem]');
    const title = screen.getByTestId('header-conversation-title');
    expect(title).toHaveClass('min-w-0', 'flex-1', 'truncate');
  });

  it('folds the chips into the session menu and the actions into one overflow menu', () => {
    mockHeaderWidth.current = 540;
    renderHeader();
    expect(screen.getByTestId('session-chips')).toHaveAttribute('data-compact', 'true');
    expect(screen.getByTestId('header-menu')).not.toHaveClass('hidden');
    expect(screen.getByTestId('bookmark-menu').parentElement).toHaveClass('hidden');
    expect(screen.getByTestId('add-to-chat').parentElement).toHaveClass('hidden');
    expect(screen.getByTestId('export-menu').parentElement).toHaveClass('hidden');
    expect(screen.getByTestId('header-new-chat')).toBeInTheDocument();
  });

  it('keeps the model picker readable on a phone and gives the title two lines', () => {
    mockHeaderWidth.current = 375;
    renderHeader();
    expect(screen.getByTestId('header-model-selector')).toHaveClass('shrink-0', 'max-w-[55%]');
    const title = screen.getByTestId('header-conversation-title');
    expect(title).toHaveClass('min-w-0', 'flex-1', 'line-clamp-2', 'min-w-[4.5rem]');
    expect(title).not.toHaveClass('truncate');
  });

  it('moves new chat into the overflow when the bar is narrower than a large phone', () => {
    mockHeaderWidth.current = 344;
    renderHeader();
    expect(headerMenuArgs[headerMenuArgs.length - 1].showNewChat).toBe(true);
    headerMenuArgs.length = 0;
    mockHeaderWidth.current = 540;
    renderHeader();
    expect(headerMenuArgs[headerMenuArgs.length - 1].showNewChat).toBe(false);
  });

  it('keeps the wide arrangement on a wide pane, where the chips and buttons stay in the bar', () => {
    mockHeaderWidth.current = 900;
    renderHeader();
    expect(screen.getByTestId('session-chips')).toHaveAttribute('data-compact', 'false');
    expect(screen.getByTestId('bookmark-menu').parentElement).toHaveClass('flex');
    expect(screen.getByTestId('add-to-chat').parentElement).toHaveClass('flex');
    expect(screen.getByTestId('export-menu').parentElement).toHaveClass('flex');
    expect(screen.queryByTestId('header-menu')).not.toBeInTheDocument();
    /* Not a letibot session: no chips to give room to, and the title keeps the spare width. */
    expect(screen.getByTestId('header-session-chips')).toHaveClass('shrink-0');
    expect(screen.getByTestId('header-conversation-title')).toHaveClass('flex-1');
  });

  it("gives a letibot session's chips their natural width on a wide pane and bounds the title", () => {
    mockHeaderWidth.current = 900;
    mockConversation.current = {
      ...mockConversation.current,
      endpoint: 'letibot',
      model: 'artifacts@box1',
    };
    try {
      renderHeader();
      /* The chips ask for their natural width and fold from there; the figures take the rest. */
      expect(screen.getByTestId('header-session-chips')).toHaveClass('contents');
      const title = screen.getByTestId('header-conversation-title');
      /* Bounded, and the first to give way: the TUI keeps the model ahead of the title. */
      expect(title).toHaveClass('max-w-[12rem]', 'min-w-0', 'flex-[0_1000_auto]');
      expect(title).not.toHaveClass('flex-1');
      expect(title).not.toHaveClass('min-w-[7.5rem]');
    } finally {
      delete mockConversation.current?.endpoint;
      delete mockConversation.current?.model;
    }
  });

  it("moves a letibot session's facts into the header row, beside the breadcrumb", () => {
    mockConversation.current = {
      ...mockConversation.current,
      endpoint: 'letibot',
      model: 'artifacts@box1',
    };
    try {
      mockHeaderWidth.current = 768;
      const tablet = renderHeader();
      /* Compact: no chips, so the row names the model itself and takes the spare width. */
      expect(screen.getByTestId('status-facts')).toHaveAttribute('data-hide-model', 'false');
      expect(screen.getByTestId('status-facts')).toHaveClass('flex-[1_1_0%]');
      expect(screen.getByTestId('header-model-selector')).toHaveClass('min-w-0', 'shrink');
      expect(screen.getByTestId('model-selector')).toHaveAttribute('data-crumb-icon', 'false');
      expect(screen.getByTestId('status-facts')).toHaveClass('min-w-[3.5rem]');
      /* The title gives way first, as the TUI's does: the figures keep the row. */
      const title = screen.getByTestId('header-conversation-title');
      expect(title).toHaveClass('min-w-0', 'truncate', 'flex-[0_1000_auto]');
      expect(title).not.toHaveClass('min-w-[4.5rem]');
      tablet.unmount();

      mockHeaderWidth.current = 375;
      const phone = renderHeader();
      expect(screen.getByTestId('model-selector')).toHaveAttribute('data-crumb-icon', 'true');
      phone.unmount();

      mockHeaderWidth.current = 1440;
      renderHeader();
      /* Wide: the model chip names the model. */
      expect(screen.getByTestId('status-facts')).toHaveAttribute('data-hide-model', 'true');
    } finally {
      delete mockConversation.current?.endpoint;
      delete mockConversation.current?.model;
    }
  });

  it('draws no session facts for a chat that is not a letibot session', () => {
    mockHeaderWidth.current = 768;
    renderHeader();
    expect(screen.queryByTestId('status-facts')).toBeNull();
  });

  it('keeps the wide arrangement before the pane has been measured', () => {
    mockHeaderWidth.current = 0;
    renderHeader();
    expect(screen.getByTestId('session-chips')).toHaveAttribute('data-compact', 'false');
    expect(screen.getByTestId('header-model-selector')).toHaveClass('max-w-[11rem]');
  });

  it('follows a scale change with the pane', () => {
    mockRemScale.current = 2;
    mockHeaderWidth.current = 1200;
    renderHeader();
    expect(screen.getByTestId('session-chips')).toHaveAttribute('data-compact', 'true');
  });
});
