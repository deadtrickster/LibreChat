import React from 'react';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EModelEndpoint } from 'librechat-data-provider';
import { SetKeyDialog } from '..';

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: undefined }),
}));

jest.mock('~/hooks', () => ({
  useUserKey: () => ({ getExpiry: () => undefined, saveUserKey: jest.fn() }),
  useLocalize: () => (key: string) => key,
  useClockFormat: () => false,
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: jest.fn() }),
  // The expiration select is unrelated to pairing and keeps ariakit updating outside act.
  Dropdown: () => null,
}));

function mount(props: { letibotPairing?: boolean | null } = {}) {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <SetKeyDialog
        open
        onOpenChange={() => undefined}
        endpoint="letibot"
        endpointType={EModelEndpoint.custom}
        userProvideURL={false}
        {...props}
      />
    </QueryClientProvider>,
  );
}

describe('API-key dialog letibot pairing', () => {
  test('offers "Link letibot" beside the key field when the endpoint is marked for pairing', () => {
    mount({ letibotPairing: true });
    expect(screen.getByRole('button', { name: 'Link letibot' })).toBeInTheDocument();
    expect(screen.getByLabelText('letibot API Key')).toBeInTheDocument();
  });

  test('leaves the manual key field alone for an endpoint without the flag', () => {
    mount();
    expect(screen.queryByRole('button', { name: 'Link letibot' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('letibot API Key')).toBeInTheDocument();
  });
});
