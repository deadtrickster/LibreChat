import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import ModelSelector from '../ModelSelector';

jest.mock('@librechat/client', () => ({
  TooltipAnchor: ({ render: element }: { render: React.ReactNode }) => element,
  Skeleton: (props: Record<string, unknown>) => <span {...props} />,
  useMediaQuery: () => false,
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
  /* Settled queries: the selector waits on neither. */
  useGetStartupConfig: () => ({ data: undefined, isLoading: mockStartupLoading, failureCount: 0 }),
  useGetEndpointsQuery: () => ({ data: undefined, isLoading: false, failureCount: 0 }),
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
};

jest.mock('../ModelSelectorContext', () => ({
  ModelSelectorProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useModelSelectorContext: () => ({
    ...mockSelector,
    selectedValues: mockSelectedValues,
  }),
}));

const mockSelectedValues = { endpoint: '', model: 'notes@host', modelSpec: '' };
let mockStartupLoading = false;

function renderSelector() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => {} },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ModelSelector startupConfig={undefined} />
    </QueryClientProvider>,
  );
}

describe('ModelSelector label', () => {
  beforeEach(() => {
    mockSelectedValues.endpoint = '';
    mockSelectedValues.model = 'notes@host';
    mockChat.endpoint = 'openAI';
    mockStartupLoading = false;
  });

  it('draws a placeholder bar, not "Select a model", while the startup config loads', () => {
    mockChat.endpoint = null;
    mockSelectedValues.model = '';
    mockStartupLoading = true;
    renderSelector();
    const button = screen.getByTestId('model-selector-button');
    expect(screen.getByTestId('model-selector-loading')).toBeInTheDocument();
    /* The skeleton keeps the label for screen readers only. */
    expect(button.querySelector('.sr-only')).toHaveTextContent('com_ui_select_model');
    expect(button.textContent).toBe('com_ui_select_model');
    expect(button).toHaveAttribute('aria-busy', 'true');
  });

  it('names the conversation model while the selector list has neither its endpoint nor its model', () => {
    mockSelectedValues.endpoint = 'openAI';
    renderSelector();
    expect(screen.getByTestId('model-selector-button')).toHaveTextContent('notes@host');
  });

  it('asks for a model only when the conversation has none', () => {
    mockSelectedValues.model = '';
    renderSelector();
    expect(screen.getByTestId('model-selector-button')).toHaveTextContent('com_ui_select_model');
  });

  it("names a letibot chat's picker Session, and the seat it picks", () => {
    mockChat.endpoint = 'letibot';
    mockSelectedValues.endpoint = 'letibot';
    mockSelectedValues.model = 'artifacts@box1';
    renderSelector();
    const button = screen.getByTestId('model-selector-button');
    expect(button).toHaveTextContent('artifacts@box1');
    /* The trigger's name carries its value before the picker's word. */
    expect(button).toHaveAttribute('aria-label', 'artifacts@box1, com_ui_letibot_session');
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
});
