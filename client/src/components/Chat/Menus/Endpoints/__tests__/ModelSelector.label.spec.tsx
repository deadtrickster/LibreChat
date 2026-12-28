import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import ModelSelector from '../ModelSelector';

jest.mock('@librechat/client', () => ({
  TooltipAnchor: ({ render: element }: { render: React.ReactNode }) => element,
  Skeleton: (props: Record<string, unknown>) => <span {...props} />,
  useMediaQuery: () => false,
}));

jest.mock('~/components/Letibot/Projects/Crumb', () => ({
  __esModule: true,
  default: ({ name, iconOnly }: { name: string; iconOnly: boolean }) => (
    <a href="#project" data-testid="letibot-crumb-project" data-icon-only={iconOnly || undefined}>
      {name}
    </a>
  ),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/hooks/useKeyboardShortcuts', () => ({
  useShortcutAriaKey: () => undefined,
  useShortcutHint: (_name: string, hint: string) => hint,
}));

jest.mock('~/hooks/useCatalogWarmup', () => ({
  activateCatalog: jest.fn(),
}));

jest.mock('~/data-provider', () => ({
  refreshEndpointModels: jest.requireActual('~/data-provider/Endpoints/refreshModels')
    .refreshEndpointModels,
}));

jest.mock('../components', () => ({
  renderModelSpecs: () => null,
  renderEndpoints: () => null,
  renderSearchResults: () => null,
  renderCustomGroups: () => null,
}));

jest.mock('../CustomMenu', () => ({
  CustomMenu: ({ trigger }: { trigger?: React.ReactNode }) => <div>{trigger}</div>,
}));

jest.mock('../DialogManager', () => () => null);

jest.mock('../shown', () => ({
  isModelSelectorShown: () => true,
}));

const mockChat: { endpoint: string | null } = { endpoint: 'openAI' };
jest.mock('../ModelSelectorChatContext', () => ({
  ModelSelectorChatProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useModelSelectorChatContext: () => mockChat,
}));
jest.mock('../components/LetibotSessionItems', () => () => null);

const mockSelector = {
  agentsMap: undefined,
  modelSpecs: [],
  mappedEndpoints: [] as [],
  endpointsConfig: {},
  searchValue: '',
  searchResults: null,
  setSearchValue: jest.fn(),
  setSelectedValues: jest.fn(),
  keyDialogOpen: false,
  onOpenChange: jest.fn(),
  keyDialogEndpoint: undefined,
  letibotProjects: { endpoint: 'letibot', byModel: {} as Record<string, string> },
};

jest.mock('../ModelSelectorContext', () => ({
  ModelSelectorProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useModelSelectorContext: () => ({
    ...mockSelector,
    selectedValues: mockSelectedValues,
  }),
}));

const mockSelectedValues = { endpoint: '', model: 'notes@host', modelSpec: '' };

function renderSelector(crumbIcon?: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => {} },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ModelSelector startupConfig={undefined} crumbIcon={crumbIcon} />
    </QueryClientProvider>,
  );
}

describe('ModelSelector label', () => {
  beforeEach(() => {
    mockSelectedValues.endpoint = '';
    mockSelectedValues.model = 'notes@host';
    mockChat.endpoint = 'openAI';
    mockSelector.letibotProjects.byModel = {};
  });

  it('draws a placeholder bar, not "Select a model", before the chat has a conversation', () => {
    mockChat.endpoint = null;
    mockSelectedValues.model = '';
    renderSelector();
    const button = screen.getByTestId('model-selector-button');
    expect(screen.getByTestId('model-selector-loading')).toBeInTheDocument();
    expect(button).not.toHaveTextContent('com_ui_select_model');
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('names the conversation model while the selector list has neither its endpoint nor its model', () => {
    renderSelector();
    expect(screen.getByTestId('model-selector-button')).toHaveTextContent('notes@host');
  });

  it('asks for a model only when the conversation has none', () => {
    mockSelectedValues.model = '';
    renderSelector();
    expect(screen.getByTestId('model-selector-button')).toHaveTextContent('com_ui_select_model');
  });

  it("names a letibot chat's picker Session, and the seat it picks", () => {
    mockSelectedValues.endpoint = 'letibot';
    mockSelectedValues.model = 'artifacts@box1';
    renderSelector();
    const button = screen.getByTestId('model-selector-button');
    expect(button).toHaveTextContent('artifacts@box1');
    expect(button).toHaveAttribute('aria-label', 'com_ui_letibot_session');
  });

  it('says Session, not Select a model, while a letibot chat has no seat yet', () => {
    mockSelectedValues.endpoint = 'letibot';
    mockSelectedValues.model = '';
    renderSelector();
    expect(screen.getByTestId('model-selector-button')).toHaveTextContent('com_ui_letibot_session');
    expect(screen.getByTestId('model-selector-button')).not.toHaveTextContent(
      'com_ui_select_model',
    );
  });

  it('draws a session in a project as a breadcrumb, the handle as the current crumb', () => {
    mockSelectedValues.endpoint = 'letibot';
    mockSelectedValues.model = 'artifacts@box1';
    mockSelector.letibotProjects.byModel = { 'artifacts@box1': 'notes' };
    renderSelector();
    const nav = screen.getByRole('navigation', { name: 'com_ui_breadcrumb' });
    const crumbs = nav.querySelectorAll('li');
    expect(crumbs).toHaveLength(3);
    expect(crumbs[0]).toHaveTextContent('notes');
    expect(crumbs[1]).toHaveTextContent('›');
    expect(crumbs[1]).toHaveAttribute('aria-hidden', 'true');
    const button = screen.getByTestId('model-selector-button');
    /* The id is the session's, unchanged: no `notes/` prefix in the label. */
    expect(button).toHaveTextContent(/^artifacts@box1$/);
    expect(button).toHaveAttribute('aria-current', 'page');
    expect(crumbs[2]).toContainElement(button);
  });

  it('draws no crumb for a session without a project', () => {
    mockSelectedValues.endpoint = 'letibot';
    mockSelectedValues.model = 'artifacts@box1';
    renderSelector();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByTestId('letibot-crumb-project')).toBeNull();
    expect(screen.getByTestId('model-selector-button')).not.toHaveAttribute('aria-current');
  });

  it('draws the project crumb as an icon when the header asks for it', () => {
    mockSelectedValues.endpoint = 'letibot';
    mockSelectedValues.model = 'artifacts@box1';
    mockSelector.letibotProjects.byModel = { 'artifacts@box1': 'notes' };
    renderSelector(true);
    expect(screen.getByTestId('letibot-crumb-project')).toHaveAttribute('data-icon-only', 'true');
  });
});
