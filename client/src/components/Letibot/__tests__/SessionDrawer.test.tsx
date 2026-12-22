import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createStore, Provider } from 'jotai';

const mockGet = jest.fn();

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    request: {
      ...actual.request,
      get: (...args: unknown[]) => mockGet(...args),
      patch: (..._args: unknown[]) => Promise.resolve({ accepted: true }),
    },
  };
});

jest.mock('@librechat/chat/components', () => ({
  ToolCall: () => <div data-testid="native-tool" />,
}));

jest.mock('~/components/Chat/Messages/Content/Markdown', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => {
    const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
    return (key: string, options?: Record<string, unknown>) => {
      const template = english[key] ?? key;
      return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) =>
        String(options?.[name] ?? ''),
      );
    };
  },
}));

jest.mock('~/Providers/ToolLabelTitlesContext', () => ({
  useToolLabelTitles: () => ({}),
}));

jest.mock('~/components/Letibot/Board', () => ({
  __esModule: true,
  default: ({ enabled }: { enabled: boolean }) => (
    <div data-testid="board-stub" data-enabled={String(enabled)} />
  ),
}));

import { SessionDrawerPanel } from '../SessionDrawer';
import { letibotDrawerAtom } from '../state';
import { drawerChipLabel } from '../SessionChips';

const KEY = 'letibot/e2e-session@staging';
const CHILDREN = [
  {
    id: 's-1',
    title: 'fix the fence',
    state: 'running',
    model: 'glm',
    started_ms: 0,
    last_message_preview: '',
  },
  {
    id: 's-2',
    title: 'survey the tree',
    state: 'done',
    model: 'glm',
    started_ms: 0,
    last_message_preview: '',
  },
];

const localize = (key: string, options?: Record<string, unknown>) => {
  const english = jest.requireActual('~/locales/en/translation.json') as Record<string, string>;
  const template = english[key] ?? key;
  return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) => String(options?.[name] ?? ''));
};

function renderPanel(tab: 'subagents' | 'board' = 'subagents', onClose = jest.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  store.set(letibotDrawerAtom, { [KEY]: tab });
  const view = render(
    <Provider store={store}>
      <QueryClientProvider client={client}>
        <SessionDrawerPanel endpoint="letibot" model="e2e-session@staging" onClose={onClose} />
      </QueryClientProvider>
    </Provider>,
  );
  return { ...view, onClose };
}

beforeEach(() => {
  mockGet.mockReset();
  mockGet.mockResolvedValue({ children: CHILDREN });
});

test('the drawer is a landmark named Session, with the two tabs and the subagents first', async () => {
  renderPanel();
  const drawer = await screen.findByTestId('letibot-session-drawer');
  expect(drawer).toHaveAttribute('role', 'complementary');
  expect(drawer).toHaveAttribute('aria-label', 'Session');
  const tabs = screen.getByTestId('letibot-drawer-tabs');
  expect(within(tabs).getAllByRole('tab')).toHaveLength(2);
  expect(screen.getByTestId('letibot-drawer-tab-subagents')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(screen.getByTestId('letibot-drawer-tab-board')).toHaveAttribute('aria-selected', 'false');
  expect(screen.getByTestId('letibot-drawer-tab-board')).toHaveTextContent('Board');
  // The count is head-api's, read for the tab's label.
  await waitFor(() =>
    expect(screen.getByTestId('letibot-drawer-tab-subagents')).toHaveTextContent('Subagents (2)'),
  );
  expect(screen.getByRole('tabpanel')).toHaveAttribute(
    'id',
    expect.stringContaining('panel-subagents'),
  );
  expect(screen.getAllByTestId('letibot-child-row')).toHaveLength(2);
});

test('the Board tab is selected by a click and by the arrow keys, and only then reads the board', async () => {
  renderPanel();
  await screen.findByTestId('letibot-drawer-tab-board');
  fireEvent.click(screen.getByTestId('letibot-drawer-tab-board'));
  expect(screen.getByTestId('letibot-drawer-tab-board')).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByTestId('letibot-drawer-tab-subagents')).toHaveAttribute(
    'aria-selected',
    'false',
  );
  expect(screen.getByTestId('board-stub')).toHaveAttribute('data-enabled', 'true');

  fireEvent.keyDown(screen.getByTestId('letibot-drawer-tab-board'), { key: 'ArrowLeft' });
  expect(screen.getByTestId('letibot-drawer-tab-subagents')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  fireEvent.keyDown(screen.getByTestId('letibot-drawer-tab-subagents'), { key: 'ArrowRight' });
  expect(screen.getByTestId('letibot-drawer-tab-board')).toHaveAttribute('aria-selected', 'true');
});

test('the close control and Escape both close, and a child transcript goes back to the list', async () => {
  const { onClose } = renderPanel();
  await screen.findAllByTestId('letibot-child-row');
  fireEvent.click(screen.getAllByTestId('letibot-child-row')[0]);
  const transcript = await screen.findByTestId('letibot-child-transcript');
  expect(transcript).toHaveTextContent('fix the fence');
  // Back returns to the list without closing the drawer.
  fireEvent.click(screen.getByTestId('letibot-child-back'));
  await screen.findAllByTestId('letibot-child-row');
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.click(screen.getByTestId('letibot-drawer-close'));
  expect(onClose).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(onClose).toHaveBeenCalledTimes(2);
});

test('the entry chip reads "Subagents (N)" once head-api answered, else the bare word', () => {
  expect(drawerChipLabel(localize, 3)).toEqual({
    label: 'Subagents and board: Subagents (3)',
    value: 'Subagents (3)',
  });
  expect(drawerChipLabel(localize, 0).value).toBe('Subagents (0)');
  expect(drawerChipLabel(localize, null)).toEqual({
    label: 'Subagents and board',
    value: 'Subagents',
  });
});
