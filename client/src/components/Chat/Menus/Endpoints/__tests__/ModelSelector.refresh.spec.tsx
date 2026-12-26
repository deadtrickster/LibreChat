import React from 'react';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ModelSelector from '../ModelSelector';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return { ...actual, dataService: { ...actual.dataService } };
});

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
  useGetStartupConfig: () => ({ data: undefined, isLoading: false, failureCount: 0 }),
  useGetEndpointsQuery: () => ({ data: undefined, isLoading: false, failureCount: 0 }),
}));

jest.mock('../components', () => ({
  renderModelSpecs: () => null,
  renderEndpoints: () => null,
  renderSearchResults: () => null,
  renderCustomGroups: () => null,
}));

jest.mock('../CustomMenu', () => ({
  CustomMenu: ({
    trigger,
    children,
    onOpenChange,
  }: {
    trigger?: React.ReactNode;
    children?: React.ReactNode;
    onOpenChange?: (open: boolean) => void;
  }) => (
    <div>
      <div onClick={() => onOpenChange?.(true)}>{trigger}</div>
      {children}
    </div>
  ),
}));

jest.mock('../DialogManager', () => () => null);

jest.mock('../shown', () => ({
  isModelSelectorShown: () => true,
}));

jest.mock('../ModelSelectorChatContext', () => ({
  ModelSelectorChatProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useModelSelectorChatContext: () => ({ endpoint: 'openAI' }),
}));
jest.mock('../components/LetibotSessionItems', () => () => null);

jest.mock('../ModelSelectorContext', () => ({
  ModelSelectorProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useModelSelectorContext: () => ({
    agentsMap: undefined,
    modelSpecs: [],
    mappedEndpoints: [
      {
        value: 'Custom',
        label: 'Custom',
        hasModels: true,
        models: [{ name: 'session-old@box-a' }],
        icon: null,
      },
    ],
    endpointsConfig: {},
    searchValue: '',
    searchResults: null,
    selectedValues: { endpoint: 'Custom', model: 'session-new@box-a', modelSpec: '' },
    setSearchValue: jest.fn(),
    setSelectedValues: jest.fn(),
    keyDialogOpen: false,
    onOpenChange: jest.fn(),
    keyDialogEndpoint: undefined,
  }),
}));

describe('ModelSelector model-list refresh', () => {
  it('asks for the selected endpoint models when opened and when the window regains focus', async () => {
    const getModels = jest
      .spyOn(dataService, 'getModels')
      .mockResolvedValue({ Custom: ['session-old@box-a'] });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
      logger: { log: console.log, warn: console.warn, error: () => {} },
    });
    await queryClient.prefetchQuery([QueryKeys.models, 'Custom'], () =>
      dataService.getModels('Custom'),
    );
    expect(getModels).toHaveBeenCalledTimes(1);

    render(
      <QueryClientProvider client={queryClient}>
        <ModelSelector startupConfig={undefined} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId('model-selector-button'));
    await waitFor(() => expect(getModels).toHaveBeenCalledTimes(2));
    expect(getModels).toHaveBeenLastCalledWith('Custom');

    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(getModels).toHaveBeenCalledTimes(3));
    expect(getModels).toHaveBeenLastCalledWith('Custom');
  });
});
