import React from 'react';
import { getDefaultStore } from 'jotai';
import '@testing-library/jest-dom/extend-expect';
import { MemoryRouter } from 'react-router-dom';
import { MessagesSquare, NotebookPen } from 'lucide-react';
import { act, render, fireEvent, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { NavLink } from '~/common';
import { leaveGuardAtom, useRegisterLeaveGuard } from '~/components/Workspace/Page/guard';
import { ActivePanelProvider, DEFAULT_PANEL, activePanelAtom } from '~/Providers';
import { createBalanceTestHarness } from 'test/balance';
import { AuthContext } from '~/hooks/AuthContext';

const mockNewConversation = jest.fn();
const mockClearMessagesCache = jest.fn();

jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  let counter = 0;
  const customShortcutsAtom = atom({
    key: 'mock-customShortcuts',
    default: {},
  });
  const shortcutsEnabledAtom = atom({
    key: 'mock-shortcutsEnabled',
    default: true,
  });
  const railLabelsAtom = atom({ key: 'mock-railLabels', default: false });
  return {
    __esModule: true,
    default: {
      railLabels: railLabelsAtom,
      conversationByIndex: () =>
        atom({ key: `mock-conversationByIndex-${counter++}`, default: null }),
      conversationIdByIndex: () =>
        atom({ key: `mock-conversationIdByIndex-${counter++}`, default: null }),
      customShortcuts: customShortcutsAtom,
      shortcutsEnabled: shortcutsEnabledAtom,
    },
  };
});

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useNewConvo: () => ({ newConversation: mockNewConversation }),
  useShowMarketplace: () => false,
}));

/**
 * Stands in for the real hook, which reaches `useNewConvo` by deep path and so
 * escapes the `~/hooks` mock above. Mirrors its contract closely enough that
 * the panel-switch assertions still exercise the `onNewChat` wiring.
 */
jest.mock('~/hooks/Conversations/useNewChat', () => ({
  __esModule: true,
  default: ({ onNewChat }: { onNewChat?: () => void } = {}) => ({
    newConversation: mockNewConversation,
    startNewChat: () => {
      mockNewConversation();
      onNewChat?.();
    },
    handleNewChatClick: (event: React.MouseEvent<HTMLElement>) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      event.preventDefault();
      mockClearMessagesCache();
      mockNewConversation();
      onNewChat?.();
    },
  }),
}));

jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({
  CLOSE_SIDEBAR_ID: 'close-sidebar',
}));

jest.mock('~/components/Workspace/Toggle', () => ({
  __esModule: true,
  default: function WorkspaceToggle() {
    return <button type="button" data-testid="workspace-navigation-toggle" />;
  },
}));

jest.mock('~/components/Nav/AccountSettings', () => ({
  __esModule: true,
  default: ({
    panels = [],
    onOpenPanel,
  }: {
    panels?: { id: string }[];
    onOpenPanel?: (id: string) => void;
  }) => (
    <div data-testid="account-settings">
      {panels.map((panel) => (
        <button
          key={panel.id}
          type="button"
          data-testid={`menu-${panel.id}`}
          onClick={() => onOpenPanel?.(panel.id)}
        />
      ))}
    </div>
  ),
}));

import ExpandedPanel from '../ExpandedPanel';
import { LONG_PRESS_MS } from '../RailLabel';

const createLinks = (): NavLink[] => [
  {
    title: 'com_ui_chats' as const,
    icon: MessagesSquare,
    id: DEFAULT_PANEL,
  },
  {
    title: 'com_ui_prompts' as const,
    icon: NotebookPen,
    id: 'prompts',
  },
];

let harness: ReturnType<typeof createBalanceTestHarness>;

function renderPanel({
  expanded = true,
  links = createLinks(),
  onCollapse = jest.fn(),
  onExpand = jest.fn(),
  onNavigate,
  initialPanel = DEFAULT_PANEL,
  switchToHistory = true,
  showLabels = false,
  workspace = false,
  route = '/',
}: {
  expanded?: boolean;
  links?: NavLink[];
  onCollapse?: jest.Mock;
  onExpand?: jest.Mock;
  onNavigate?: jest.Mock;
  initialPanel?: string;
  switchToHistory?: boolean;
  showLabels?: boolean;
  workspace?: boolean;
  route?: string;
} = {}) {
  getDefaultStore().set(activePanelAtom, initialPanel);

  const result = render(
    <MemoryRouter initialEntries={[route]}>
      <harness.Wrapper>
        <ActivePanelProvider>
          <ExpandedPanel
            links={links}
            expanded={expanded}
            onCollapse={onCollapse}
            onExpand={onExpand}
            onNavigate={onNavigate}
            switchToHistory={switchToHistory}
            showLabels={showLabels}
            workspace={workspace}
          />
        </ActivePanelProvider>
      </harness.Wrapper>
    </MemoryRouter>,
  );

  return { ...result, onCollapse, onExpand };
}

describe('ExpandedPanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    harness = createBalanceTestHarness({ jotaiStore: getDefaultStore() });
  });
  afterEach(() => {
    cleanup();
    harness.client.clear();
    document.querySelector('base')?.remove();
  });

  it.each([true, false])('renders account usage when expanded=%s', async (expanded) => {
    renderPanel({ expanded });
    fireEvent.click(await screen.findByRole('button', { name: /^Usage/ }));
    const card = await screen.findByRole('dialog', { name: 'Account usage' });
    expect(await within(card).findByTestId('balance-value')).toHaveTextContent(
      '1,900,000 credits used',
    );
    expect(harness.getBalance).toHaveBeenCalledTimes(1);
  });

  describe('workspace navigation toggle', () => {
    it('puts the workspace toggle under the header ahead of new chat', () => {
      renderPanel({ workspace: true });
      const panel = screen.getByTestId('new-chat-button').closest('[data-sidebar-labels]');
      const buttons = panel?.querySelectorAll('button, a') ?? [];
      const order = Array.from(buttons).map((node) => node.getAttribute('data-testid'));
      expect(order.indexOf('workspace-navigation-toggle')).toBe(0);
      expect(order.indexOf('new-chat-button')).toBeGreaterThan(0);
      expect(screen.queryByTestId('close-sidebar-button')).not.toBeInTheDocument();
      expect(screen.queryByTestId('open-sidebar-button')).not.toBeInTheDocument();
    });

    it('disables rail transitions while animateLayout is false', () => {
      const { rerender } = render(
        <MemoryRouter>
          <harness.Wrapper>
            <ActivePanelProvider>
              <ExpandedPanel
                links={createLinks()}
                expanded={false}
                switchToHistory={true}
                showLabels={false}
                animateLayout={false}
              />
            </ActivePanelProvider>
          </harness.Wrapper>
        </MemoryRouter>,
      );

      const rail = screen.getByTestId('new-chat-button').closest('[data-sidebar-labels]');
      expect(rail).toHaveAttribute('data-sidebar-transition', 'none');

      rerender(
        <MemoryRouter>
          <harness.Wrapper>
            <ActivePanelProvider>
              <ExpandedPanel
                links={createLinks()}
                expanded={false}
                switchToHistory={true}
                showLabels={true}
                animateLayout={true}
              />
            </ActivePanelProvider>
          </harness.Wrapper>
        </MemoryRouter>,
      );
      expect(rail).not.toHaveAttribute('data-sidebar-transition');
    });
  });

  describe('the rail foot', () => {
    const size = (scroll: number, client: number) => [
      jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(scroll),
      jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(client),
    ];

    it('fades the entries under it while the rail holds more below', () => {
      const spies = size(900, 500);
      renderPanel();
      expect(screen.getByTestId('rail-foot')).toHaveAttribute('data-more', 'true');
      spies.forEach((spy) => spy.mockRestore());
    });

    it('draws no fade when every entry is in view', () => {
      const spies = size(500, 500);
      renderPanel();
      expect(screen.getByTestId('rail-foot')).not.toHaveAttribute('data-more');
      spies.forEach((spy) => spy.mockRestore());
    });
  });

  describe('sidebar toggle button', () => {
    it('keeps focus on the toggle when the labels flip and it changes place', () => {
      const props = {
        links: createLinks(),
        expanded: true,
        onCollapse: jest.fn(),
        onExpand: jest.fn(),
        switchToHistory: true,
      };
      const tree = (showLabels: boolean) => (
        <MemoryRouter>
          <harness.Wrapper>
            <ActivePanelProvider>
              <ExpandedPanel {...props} showLabels={showLabels} />
            </ActivePanelProvider>
          </harness.Wrapper>
        </MemoryRouter>
      );
      const { rerender } = render(tree(false));
      screen.getByTestId('close-sidebar-button').focus();
      rerender(tree(true));
      expect(screen.getByTestId('close-sidebar-button')).toHaveFocus();
    });

    it('collapses without forwarding the click event as an afterSlide callback', () => {
      const { onCollapse } = renderPanel({ expanded: true });
      fireEvent.click(screen.getByTestId('close-sidebar-button'));
      expect(onCollapse).toHaveBeenCalledTimes(1);
      expect(onCollapse).toHaveBeenCalledWith();
    });

    it('expands without forwarding the click event', () => {
      const { onExpand } = renderPanel({ expanded: false });
      fireEvent.click(screen.getByTestId('open-sidebar-button'));
      expect(onExpand).toHaveBeenCalledTimes(1);
      expect(onExpand).toHaveBeenCalledWith();
    });
  });

  describe.each([false, true])('navigation with showLabels=%s', (showLabels) => {
    it('keeps the same accessible actions and panel switching', () => {
      const { onCollapse } = renderPanel({ showLabels });
      const history = screen.getByRole('button', { name: 'com_ui_chats' });
      const prompts = screen.getByRole('button', { name: 'com_ui_prompts' });
      for (const button of [history, prompts, screen.getByTestId('new-chat-button')]) {
        expect(button.querySelector('[data-sidebar-navigation-label]')).toHaveAttribute(
          'aria-hidden',
          String(!showLabels),
        );
      }
      fireEvent.click(prompts);
      expect(prompts).toHaveAttribute('aria-pressed', 'true');
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
      fireEvent.click(prompts);
      expect(onCollapse).toHaveBeenCalledTimes(1);
    });

    it('keeps unavailable options disabled', () => {
      const links = createLinks();
      links[1].disabled = true;
      renderPanel({ showLabels, links });
      const prompts = screen.getByRole('button', { name: 'com_ui_prompts' });
      expect(prompts).toBeDisabled();
      fireEvent.click(prompts);
      expect(getDefaultStore().get(activePanelAtom)).toBe(DEFAULT_PANEL);
    });
  });

  describe('NavIconButton collapse toggle', () => {
    it('collapses sidebar when clicking the active icon while expanded', () => {
      const { onCollapse } = renderPanel({ expanded: true });
      const activeButton = screen.getByRole('button', { name: 'com_ui_chats' });
      fireEvent.click(activeButton);
      expect(onCollapse).toHaveBeenCalledTimes(1);
    });

    it('leaves a menu panel out of the rail and opens it from the account menu', () => {
      const links = [
        ...createLinks(),
        { title: 'com_ui_skills' as const, icon: NotebookPen, id: 'skills', inMenu: true },
      ];
      const { onExpand } = renderPanel({ expanded: false, links });
      expect(screen.queryByRole('button', { name: 'com_ui_skills' })).toBeNull();
      expect(screen.getByTestId('nav-panel-skills')).not.toBeVisible();
      fireEvent.click(screen.getByTestId('menu-skills'));
      expect(getDefaultStore().get(activePanelAtom)).toBe('skills');
      expect(onExpand).toHaveBeenCalledTimes(1);
    });

    it('switches panel when clicking an inactive icon while expanded', () => {
      const { onCollapse } = renderPanel({ expanded: true });
      const inactiveButton = screen.getByRole('button', { name: 'com_ui_prompts' });
      fireEvent.click(inactiveButton);
      expect(onCollapse).not.toHaveBeenCalled();
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
    });

    it('expands sidebar when clicking any icon while collapsed', () => {
      const { onExpand } = renderPanel({ expanded: false });
      const activeButton = screen.getByRole('button', { name: 'com_ui_chats' });
      fireEvent.click(activeButton);
      expect(onExpand).toHaveBeenCalledTimes(1);
    });

    it('sets active panel and expands when clicking an inactive icon while collapsed', () => {
      const { onExpand } = renderPanel({ expanded: false });
      const inactiveButton = screen.getByRole('button', { name: 'com_ui_prompts' });
      fireEvent.click(inactiveButton);
      expect(onExpand).toHaveBeenCalledTimes(1);
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
    });

    it('notifies mobile navigation after a route link is selected', () => {
      const onClick = jest.fn();
      const onNavigate = jest.fn();
      const links = [
        ...createLinks(),
        {
          title: 'com_insights_navigation' as const,
          icon: NotebookPen,
          id: 'insights',
          onClick,
        },
      ];

      renderPanel({ links, onNavigate });
      fireEvent.click(screen.getByRole('button', { name: 'com_insights_navigation' }));

      expect(onClick).toHaveBeenCalledTimes(1);
      expect(onNavigate).toHaveBeenCalledTimes(1);
    });

    it('marks only the current panel pressed and paints it with the navigation roles', () => {
      renderPanel({ expanded: true });
      const active = screen.getByRole('button', { name: 'com_ui_chats' });
      const idle = screen.getByRole('button', { name: 'com_ui_prompts' });

      expect(active).toHaveAttribute('aria-pressed', 'true');
      expect(idle).toHaveAttribute('aria-pressed', 'false');
      for (const button of [active, idle]) {
        expect(button).toHaveClass(
          'hover:bg-surface-nav-hover',
          'aria-pressed:bg-surface-nav-selected',
        );
        expect(button).not.toHaveClass('bg-surface-active-alt');
      }

      fireEvent.click(idle);
      expect(idle).toHaveAttribute('aria-pressed', 'true');
      expect(active).toHaveAttribute('aria-pressed', 'false');
    });

    describe('on the artifacts page', () => {
      const createArtifactLinks = (onClick = jest.fn()): NavLink[] => [
        ...createLinks(),
        {
          title: 'com_ui_exhibits' as const,
          icon: NotebookPen,
          id: 'artifacts',
          navigates: true,
          onClick,
        },
      ];

      it.each(['/workspace/artifacts', '/a/6931f0c2'])(
        'marks Artifacts instead of the panel left open beside it on %s',
        (route) => {
          renderPanel({ route, links: createArtifactLinks() });

          expect(screen.getByTestId('nav-panel-artifacts')).toHaveAttribute('aria-pressed', 'true');
          expect(screen.getByTestId(`nav-panel-${DEFAULT_PANEL}`)).toHaveAttribute(
            'aria-pressed',
            'false',
          );
        },
      );

      it('still folds the open panel away from its own entry', () => {
        const { onCollapse } = renderPanel({
          route: '/workspace/artifacts',
          links: createArtifactLinks(),
        });

        fireEvent.click(screen.getByTestId(`nav-panel-${DEFAULT_PANEL}`));

        expect(onCollapse).toHaveBeenCalledTimes(1);
      });

      it('keeps the open panel marked when the rail has no Artifacts entry', () => {
        renderPanel({ route: '/a/6931f0c2' });

        expect(screen.getByTestId(`nav-panel-${DEFAULT_PANEL}`)).toHaveAttribute(
          'aria-pressed',
          'true',
        );
      });
    });

    it('hovers the sidebar toggle and new chat link in the navigation role', () => {
      renderPanel({ expanded: true });

      expect(screen.getByTestId('close-sidebar-button')).toHaveClass('hover:bg-surface-nav-hover');
      expect(screen.getByTestId('new-chat-button')).toHaveClass('hover:bg-surface-nav-hover');
      expect(screen.getByTestId('new-chat-button')).not.toHaveClass('hover:bg-surface-hover');
    });
  });

  describe('section switch beside an unsaved editor', () => {
    const asked: Array<() => void> = [];
    const ask = (go: () => void) => {
      asked.push(go);
    };

    function Editor({ panel }: { panel: boolean }) {
      useRegisterLeaveGuard(true, ask, { panel });
      return null;
    }

    const openPrompts = (panel: boolean) => {
      asked.length = 0;
      render(<Editor panel={panel} />);
      const view = renderPanel({ expanded: false });
      fireEvent.click(screen.getByTestId('nav-panel-prompts'));
      return view;
    };

    it('asks an editor in the open section before the switch unmounts it', () => {
      const { onExpand } = openPrompts(true);
      expect(asked).toHaveLength(1);
      expect(getDefaultStore().get(activePanelAtom)).toBe(DEFAULT_PANEL);
      expect(onExpand).not.toHaveBeenCalled();

      act(() => asked[0]());
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
      expect(onExpand).toHaveBeenCalledTimes(1);
    });

    it('does not ask an editor on the page, which the switch leaves open', () => {
      openPrompts(false);
      expect(asked).toHaveLength(0);
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
    });
  });

  describe('NewChatButton panel switch', () => {
    it('switches to chat history panel on new chat click when setting is enabled', () => {
      renderPanel({ expanded: true, initialPanel: 'prompts' });

      const newChatLink = screen.getByTestId('new-chat-button');
      fireEvent.click(newChatLink);

      expect(mockNewConversation).toHaveBeenCalledTimes(1);
      expect(getDefaultStore().get(activePanelAtom)).toBe(DEFAULT_PANEL);
    });

    it('asks an editor with unsaved edits before a new chat leaves it', () => {
      const asked: Array<() => void> = [];
      getDefaultStore().set(leaveGuardAtom, () => (go: () => void) => asked.push(go));
      try {
        renderPanel({ expanded: true, initialPanel: 'prompts' });
        fireEvent.click(screen.getByTestId('new-chat-button'));
        expect(mockNewConversation).not.toHaveBeenCalled();
        expect(asked).toHaveLength(1);
        act(() => asked[0]());
        expect(mockNewConversation).toHaveBeenCalledTimes(1);
      } finally {
        getDefaultStore().set(leaveGuardAtom, null);
      }
    });

    /** A new tab follows the href, not the router, so a bare `/c/new` leaves a sub-path deployment. */
    it('keeps the deployment base path in the href', () => {
      const base = document.createElement('base');
      base.setAttribute('href', '/chat/');
      document.head.appendChild(base);

      renderPanel({ expanded: true });

      expect(screen.getByTestId('new-chat-button')).toHaveAttribute('href', '/chat/c/new');
    });

    it('does not switch panel on new chat click when setting is disabled', () => {
      renderPanel({
        expanded: true,
        initialPanel: 'prompts',
        switchToHistory: false,
      });

      const newChatLink = screen.getByTestId('new-chat-button');
      fireEvent.click(newChatLink);

      expect(mockNewConversation).toHaveBeenCalledTimes(1);
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
    });
  });

  describe('rail labels', () => {
    /** jsdom has no PointerEvent; this one carries the pointer type and the coordinates. */
    beforeAll(() => {
      if (typeof window.PointerEvent === 'undefined') {
        class TestPointerEvent extends MouseEvent {
          pointerType: string;
          constructor(type: string, init: PointerEventInit = {}) {
            super(type, init);
            this.pointerType = init.pointerType ?? '';
          }
        }
        Object.defineProperty(window, 'PointerEvent', {
          configurable: true,
          value: TestPointerEvent,
        });
      }
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('names every rail control for assistive tech, labels on or off', () => {
      renderPanel({ expanded: true });
      const rail = screen.getByTestId('nav-rail');
      const controls = within(rail).getAllByRole('button');
      expect(controls.length).toBeGreaterThan(2);
      for (const control of controls) {
        expect(control).toHaveAccessibleName();
      }
      expect(screen.getByTestId('new-chat-button')).toHaveAccessibleName('com_ui_new_chat');
    });

    it('shows a word under every icon once the labels toggle is on', () => {
      renderPanel({ expanded: true });
      expect(screen.queryAllByTestId('rail-label')).toHaveLength(0);

      const toggle = screen.getByTestId('rail-labels-toggle');
      expect(toggle).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(toggle);

      expect(screen.getByTestId('rail-labels-toggle')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('nav-rail')).toHaveAttribute('data-labelled');
      const words = screen.getAllByTestId('rail-label').map((el) => el.textContent);
      expect(words).toEqual(
        expect.arrayContaining([
          'com_nav_rail_sidebar',
          'com_ui_new_chat',
          'com_ui_chat_history',
          'com_ui_prompts',
          'com_nav_rail_labels',
        ]),
      );
      /* The panel buttons keep their names: the label row adds words, it does not rename. */
      expect(screen.getByRole('button', { name: 'com_ui_prompts' })).toBeInTheDocument();
    });

    it('gives a touch screen a 40px target in the icon-only rail', () => {
      renderPanel({ expanded: true });
      expect(screen.getByRole('button', { name: 'com_ui_prompts' })).toHaveClass(
        'pointer-coarse:size-10',
      );
    });

    it('shows the name on a long press and does not open the panel', () => {
      jest.useFakeTimers();
      renderPanel({ expanded: true });
      const prompts = screen.getByRole('button', { name: 'com_ui_prompts' });

      fireEvent.pointerDown(prompts, { pointerType: 'touch', clientX: 10, clientY: 10 });
      act(() => {
        jest.advanceTimersByTime(LONG_PRESS_MS + 10);
      });
      expect(screen.getByTestId('rail-label-peek')).toHaveTextContent('com_ui_prompts');

      fireEvent.pointerUp(prompts, { pointerType: 'touch' });
      fireEvent.click(prompts);
      expect(getDefaultStore().get(activePanelAtom)).toBe(DEFAULT_PANEL);

      /* The next touch anywhere puts the name away. */
      fireEvent.pointerDown(document.body, { pointerType: 'touch' });
      expect(screen.queryByTestId('rail-label-peek')).toBeNull();
    });

    it('treats a short tap as a tap', () => {
      jest.useFakeTimers();
      renderPanel({ expanded: true });
      const prompts = screen.getByRole('button', { name: 'com_ui_prompts' });

      fireEvent.pointerDown(prompts, { pointerType: 'touch', clientX: 10, clientY: 10 });
      act(() => {
        jest.advanceTimersByTime(100);
      });
      fireEvent.pointerUp(prompts, { pointerType: 'touch' });
      fireEvent.click(prompts);

      expect(screen.queryByTestId('rail-label-peek')).toBeNull();
      expect(getDefaultStore().get(activePanelAtom)).toBe('prompts');
    });

    it('cancels the long press when the finger scrolls the rail', () => {
      jest.useFakeTimers();
      renderPanel({ expanded: true });
      const prompts = screen.getByRole('button', { name: 'com_ui_prompts' });

      fireEvent.pointerDown(prompts, { pointerType: 'touch', clientX: 10, clientY: 10 });
      fireEvent.pointerMove(prompts, { pointerType: 'touch', clientX: 10, clientY: 40 });
      act(() => {
        jest.advanceTimersByTime(LONG_PRESS_MS + 10);
      });
      expect(screen.queryByTestId('rail-label-peek')).toBeNull();
    });
  });
});
